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
});
