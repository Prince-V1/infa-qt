import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import {
  formatDuration,
  sanitizeLogText,
  SecurityBurstDetector,
  VoiceSessionTracker,
} from '../src/services/ServerLogService.js';
import { AutoReactionService } from '../src/services/AutoReactionService.js';
import { parseTCommand } from '../src/services/ModerationActions.js';
import { buildAllCommands } from '../src/commands/registry.js';
import { SsChannelVerifyService, matchTargetFromOcrText, parseTargetInput } from '../src/services/SsChannelVerifyService.js';
import { parseAMusicCommand } from '../src/services/musicParser.js';
import sharp from 'sharp';

describe('Phase 7 — Auto-React, Private Server Logs, Voice Stay Time & Security', () => {
  let ctx: TestDbContext;
  const guildId = '710000000000000001';
  const ownerId = '710000000000000099';
  const userId = '710000000000000002';

  beforeAll(async () => {
    ctx = await createTestDatabase();
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA Logs Guild');
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('tracks voice join/switch/leave stay durations and formats them cleanly', () => {
    const tracker = new VoiceSessionTracker();
    tracker.join(guildId, userId, 'vc1', 'Lobby 1', 0);

    const sw = tracker.switch(guildId, userId, 'vc2', 'Squad A', 125_000);
    expect(sw?.previousChannelName).toBe('Lobby 1');
    expect(sw?.previousDurationMs).toBe(125_000);
    expect(formatDuration(sw!.previousDurationMs)).toBe('2m 5s');

    const lv = tracker.leave(guildId, userId, 125_000 + 3_725_000);
    expect(lv?.channelName).toBe('Squad A');
    expect(formatDuration(lv!.durationMs)).toBe('1h 2m 5s');

    // Leaving again returns null
    expect(tracker.leave(guildId, userId)).toBeNull();
  });

  it('neutralizes mass-mention pings in logs and detects rapid destructive bursts', () => {
    const safe = sanitizeLogText('Raid @everyone and @here right now!');
    expect(safe).not.toContain('@everyone');
    expect(safe).not.toContain('@here');

    const detector = new SecurityBurstDetector();
    expect(detector.record(guildId, userId, 'CHANNEL_DELETE', 3, 30_000, 1000).triggered).toBe(false);
    expect(detector.record(guildId, userId, 'CHANNEL_DELETE', 3, 30_000, 5000).triggered).toBe(false);
    expect(detector.record(guildId, userId, 'CHANNEL_DELETE', 3, 30_000, 9000).triggered).toBe(true);
    // Spread far outside window does not trigger
    expect(detector.record(guildId, 'other', 'ROLE_DELETE', 3, 30_000, 1000).triggered).toBe(false);
    expect(detector.record(guildId, 'other', 'ROLE_DELETE', 3, 30_000, 50_000).triggered).toBe(false);
  });

  it('auto-reacts with crown for OWNER_ID by default, supports custom emojis and owner toggle', async () => {
    const svc = new AutoReactionService(ctx.prisma, new Set([ownerId]));

    // Default crown on owner mention
    expect(await svc.getMatchingEmojis(guildId, [ownerId])).toEqual(['👑']);
    expect(await svc.getMatchingEmojis(guildId, [userId])).toEqual([]);

    // Custom user reaction
    await svc.setReaction(guildId, userId, '🔥', ownerId);
    expect(await svc.getMatchingEmojis(guildId, [ownerId, userId])).toEqual(['👑', '🔥']);

    // Disable owner default crown
    await svc.setOwnerDefaultEnabled(guildId, false);
    expect(await svc.getMatchingEmojis(guildId, [ownerId])).toEqual([]);

    // Remove custom reaction
    expect(await svc.removeReaction(guildId, userId)).toBe(true);
    expect(await svc.getMatchingEmojis(guildId, [userId])).toEqual([]);
  });

  it('parses T-prefix moderation commands safely (Tlock, Tunlock, Tclear <1-500>, Tclearall)', () => {
    expect(parseTCommand('Tlock')).toEqual({ command: 'tlock' });
    expect(parseTCommand('tlock')).toEqual({ command: 'tlock' });
    expect(parseTCommand('Tunlock')).toEqual({ command: 'tunlock' });
    expect(parseTCommand('Tclearall')).toEqual({ command: 'tclearall' });
    expect(parseTCommand('Tclear 10')).toEqual({ command: 'tclear', amount: 10 });
    expect(parseTCommand('tclear 250')).toEqual({ command: 'tclear', amount: 250 });
    expect(parseTCommand('Tclear 0')).toBeNull();
    expect(parseTCommand('Tclear 501')).toBeNull();
    expect(parseTCommand('hello Tlock')).toBeNull();
  });

  it('includes /serverlogs, /autoreact, /ticket, /vc, /tallow, /tesports, /ss-setup, /reportsetup, and /t* commands in the 46-command registry', () => {
    const commands = buildAllCommands();
    const names = commands.map((c) => c.data.name);
    expect(names.length).toBe(46);
    expect(new Set(names).size).toBe(46);
    expect(names).toEqual(
      expect.arrayContaining([
        'serverlogs',
        'autoreact',
        'ticket',
        'vc',
        'tallow',
        'tesports',
        'ss-setup',
        'reportsetup',
        'tlock',
        'tunlock',
        'tclear',
        'tclearall',
      ])
    );

    const helpJson = commands.find((c) => c.data.name === 'help')!.data.toJSON();
    expect(helpJson.default_member_permissions).toBe('32');

    const inviteJson = commands.find((c) => c.data.name === 'invite')!.data.toJSON();
    expect(inviteJson.default_member_permissions).toBeUndefined();

    const teamJson = commands.find((c) => c.data.name === 'team')!.data.toJSON();
    const teamSubs = (teamJson.options ?? []).map((o) => o.name);
    expect(teamSubs).not.toContain('leaderboard');
  });

  it('rejects random, wrong-account, unfollowed, and duplicate screenshots in #verify・here OCR flow', async () => {
    let fakeText = '';
    let fakeConf = 90;
    const svc = new SsChannelVerifyService(ctx.prisma, {
      extractor: {
        extractText: async () => ({ text: fakeText, confidence: fakeConf }),
      },
    });

    const targets = [
      parseTargetInput('@infaw_esports')!,
      parseTargetInput('yt:INFA Gaming')!,
    ];
    expect(targets[0]).toEqual({ platform: 'INSTAGRAM', target: 'infaw_esports' });
    expect(targets[1]).toEqual({ platform: 'YOUTUBE', target: 'INFA Gaming' });

    const makeImg = async (r: number, g: number, b: number) =>
      sharp({ create: { width: 40, height: 40, channels: 3, background: { r, g, b } } })
        .png()
        .toBuffer();

    const u = '710000000000000077';

    // 1. No targets configured -> blocks random images
    const img1 = await makeImg(10, 20, 30);
    const noTargetRes = await svc.evaluateUpload({
      guildId,
      userId: u,
      imageBuffer: img1,
      targets: [],
      messageId: 'm1',
    });
    expect(noTargetRes.result.status).toBe('NO_TARGETS');

    // 2. Random image / wrong account -> REJECTED
    fakeText = 'instagram random_other_page followers 120 following';
    const wrongAcct = await svc.evaluateUpload({
      guildId,
      userId: u,
      imageBuffer: img1,
      targets,
      messageId: 'm2',
    });
    expect(wrongAcct.result.status).toBe('REJECTED');

    // 3. Target account, but NOT following ("Follow" instead of "Following") -> REJECTED
    fakeText = 'instagram infaw_esports followers 500 posts 20 Follow Message';
    const unfollowed = await svc.evaluateUpload({
      guildId,
      userId: u,
      imageBuffer: img1,
      targets,
      messageId: 'm3',
    });
    expect(unfollowed.result.status).toBe('REJECTED');
    expect(unfollowed.result.reason).toContain('Following');

    // 4. Valid Instagram Following screenshot -> MATCHED (1/2)
    fakeText = 'instagram infaw_esports followers 500 posts 20 Following Message';
    const validIg = await svc.evaluateUpload({
      guildId,
      userId: u,
      imageBuffer: img1,
      targets,
      messageId: 'm4',
    });
    expect(validIg.result.status).toBe('MATCHED');
    expect(validIg.complete).toBe(false);
    expect(validIg.remaining.length).toBe(1);

    // 5. Same exact image uploaded again -> DUPLICATE
    const dup = await svc.evaluateUpload({
      guildId,
      userId: u,
      imageBuffer: img1,
      targets,
      messageId: 'm5',
    });
    expect(dup.result.status).toBe('DUPLICATE');

    // 6. Different image showing the SAME already-verified Insta account -> ALREADY_VERIFIED_TARGET
    const makeDistinctImg = async (mode: 'left' | 'right' | 'diag') => {
      const buf = Buffer.alloc(64 * 64 * 3);
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          let v = 0;
          if (mode === 'left') v = x < 32 ? 255 - x * 4 : x * 3;
          else if (mode === 'right') v = (x + y) % 32 < 16 ? 250 : 10;
          else v = (x ^ y) % 24 < 12 ? 245 : 15;
          const idx = (y * 64 + x) * 3;
          buf[idx] = v;
          buf[idx + 1] = mode === 'left' ? 255 - v : v;
          buf[idx + 2] = mode === 'right' ? (x * 4) % 255 : (y * 4) % 255;
        }
      }
      return sharp(buf, { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
    };
    const imgPat = await makeDistinctImg('left');
    const alreadyRes = await svc.evaluateUpload({
      guildId,
      userId: u,
      imageBuffer: imgPat,
      targets,
      messageId: 'm6',
    });
    expect(alreadyRes.result.status).toBe('ALREADY_VERIFIED_TARGET');

    // 7. Distinct valid YouTube Subscribed screenshot -> MATCHED (2/2, COMPLETE!)
    const imgYt = await makeDistinctImg('right');
    fakeText = 'youtube INFA Gaming 10k subscribers Subscribed videos';
    const validYt = await svc.evaluateUpload({
      guildId,
      userId: u,
      imageBuffer: imgYt,
      targets,
      messageId: 'm7',
    });
    expect(validYt.result.status).toBe('MATCHED');
    expect(validYt.complete).toBe(true);
    expect(validYt.remaining.length).toBe(0);
  });

  it('supports 1 Instagram account x 4 screenshots from different accounts (multiSameTarget mode)', async () => {
    let fakeText = 'instagram squad_org followers 12k posts 40 Following Message';
    const svc = new SsChannelVerifyService(ctx.prisma, {
      extractor: { extractText: async () => ({ text: fakeText, confidence: 90 }) },
    });

    const singleTarget = [parseTargetInput('@squad_org')!];
    const u2 = '710000000000000088';

    const makeUnique = async (seed: number) => {
      const buf = Buffer.alloc(64 * 64 * 3);
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const idx = (y * 64 + x) * 3;
          const stripe = ((x >> (seed + 1)) ^ (y >> ((seed % 3) + 1))) & 1;
          buf[idx] = stripe ? 245 : 15 + seed * 10;
          buf[idx + 1] = ((x * (seed + 2)) ^ (y * 3)) & 255;
          buf[idx + 2] = seed % 2 === 0 ? y * 3 : 255 - x * 3;
        }
      }
      return sharp(buf, { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
    };

    const s1 = await makeUnique(0);
    const s2 = await makeUnique(1);
    const s3 = await makeUnique(2);
    const s4 = await makeUnique(3);

    // 1/4
    const r1 = await svc.evaluateUpload({ guildId, userId: u2, imageBuffer: s1, targets: singleTarget, messageId: 's1' });
    expect(r1.result.status).toBe('MATCHED');
    expect(r1.verifiedCount).toBe(1);
    expect(r1.requiredCount).toBe(4);
    expect(r1.complete).toBe(false);

    // Exact duplicate rejected
    const dup = await svc.evaluateUpload({ guildId, userId: u2, imageBuffer: s1, targets: singleTarget, messageId: 's1b' });
    expect(dup.result.status).toBe('DUPLICATE');

    // Unfollowed rejected
    fakeText = 'instagram squad_org followers 12k posts 40 Follow Message';
    const unfol = await svc.evaluateUpload({ guildId, userId: u2, imageBuffer: s2, targets: singleTarget, messageId: 's2bad' });
    expect(unfol.result.status).toBe('REJECTED');

    // 2/4, 3/4, 4/4 -> COMPLETE!
    fakeText = 'instagram squad_org followers 12k posts 40 Following Message';
    const r2 = await svc.evaluateUpload({ guildId, userId: u2, imageBuffer: s2, targets: singleTarget, messageId: 's2' });
    expect(r2.verifiedCount).toBe(2);
    expect(r2.complete).toBe(false);

    const r3 = await svc.evaluateUpload({ guildId, userId: u2, imageBuffer: s3, targets: singleTarget, messageId: 's3' });
    expect(r3.verifiedCount).toBe(3);
    expect(r3.complete).toBe(false);

    const r4 = await svc.evaluateUpload({ guildId, userId: u2, imageBuffer: s4, targets: singleTarget, messageId: 's4' });
    expect(r4.verifiedCount).toBe(4);
    expect(r4.complete).toBe(true);
  });

  it('fuzzy-matches noisy dark-mode Instagram text while rejecting unfollowed pages, and numbers Confirmed Teams sequentially', async () => {
    const igTarget = parseTargetInput('@infaw_esports')!;

    // Real dark-mode OCR misreads ("1nfaw esports", "Foliowing", "Messaqe")
    expect(matchTargetFromOcrText(igTarget, '1nfaw esports 1.2K followers Foliowing Messaqe', 30).passes).toBe(true);
    expect(matchTargetFromOcrText(igTarget, 'infaw.esports Followlng posts 20', 40).passes).toBe(true);

    // Strictly rejects "Follow" / "Followers" without "Following"
    expect(matchTargetFromOcrText(igTarget, 'infaw_esports 500 followers Follow Message', 95).passes).toBe(false);
    // Rejects wrong account
    expect(matchTargetFromOcrText(igTarget, 'someone_else 500 followers Following Message', 95).passes).toBe(false);

    // Sequential Confirmed Team numbering + duplicate-owner & duplicate-name protection
    const svc = new SsChannelVerifyService(ctx.prisma);
    const t1 = await svc.confirmTeam({ guildId, ownerId: 'owner_a', teamName: 'TEAM ALPHA', messageId: 'cm1' });
    expect(t1).toEqual({ alreadyConfirmed: false, duplicateTeamName: false, teamNumber: 1, teamName: 'TEAM ALPHA' });

    const t1Dup = await svc.confirmTeam({ guildId, ownerId: 'owner_a', teamName: 'TEAM ALPHA 2', messageId: 'cm1b' });
    expect(t1Dup).toEqual({ alreadyConfirmed: true, duplicateTeamName: false, teamNumber: 1, teamName: 'TEAM ALPHA' });

    const dupName = await svc.confirmTeam({ guildId, ownerId: 'owner_c', teamName: '  team   alpha  ', messageId: 'cm1c' });
    expect(dupName).toEqual({ alreadyConfirmed: false, duplicateTeamName: true, teamNumber: 1, teamName: 'TEAM ALPHA' });

    const t2 = await svc.confirmTeam({ guildId, ownerId: 'owner_b', teamName: 'TEAM BRAVO', messageId: 'cm2' });
    expect(t2).toEqual({ alreadyConfirmed: false, duplicateTeamName: false, teamNumber: 2, teamName: 'TEAM BRAVO' });
  });

  it('parses A-prefix music commands accurately without triggering on normal chat', () => {
    expect(parseAMusicCommand('Aplay kesariya lofi')).toEqual({ name: 'play', query: 'kesariya lofi' });
    expect(parseAMusicCommand('aplay https://youtu.be/abc123')).toEqual({ name: 'play', query: 'https://youtu.be/abc123' });
    expect(parseAMusicCommand('A3d')).toEqual({ name: '3d' });
    expect(parseAMusicCommand('Alofi')).toEqual({ name: 'lofi' });
    expect(parseAMusicCommand('A8d')).toEqual({ name: '8d' });
    expect(parseAMusicCommand('Abassboost')).toEqual({ name: 'bassboost' });
    expect(parseAMusicCommand('Anightcore')).toEqual({ name: 'nightcore' });
    expect(parseAMusicCommand('Anormal')).toEqual({ name: 'normal' });
    expect(parseAMusicCommand('Avolume 80')).toEqual({ name: 'volume', level: 80 });
    expect(parseAMusicCommand('Avolume 999')).toEqual({ name: 'volume', level: -1 });
    expect(parseAMusicCommand('Aundeafen')).toEqual({ name: 'undeafen' });
    expect(parseAMusicCommand('Adeafen')).toEqual({ name: 'deafen' });
    expect(parseAMusicCommand('A friend asked me about scrims')).toBeNull();
    expect(parseAMusicCommand('Always play fair')).toBeNull();
  });
});
