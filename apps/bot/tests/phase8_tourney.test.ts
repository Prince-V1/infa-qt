import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import {
  buildGroupComponents,
  buildGroupEmbedContent,
  buildSlotManagerComponents,
  buildSlotManagerEmbed,
  parseRegistrationMessage,
  sanitizePrefix,
  TourneySetupService,
} from '../src/services/TourneySetupService.js';

describe('Phase 8 — TTournament Setup, 20-Team Groups, Unique Tags & Slot Manager', () => {
  let ctx: TestDbContext;
  const guildId = '810000000000000001';
  let tourneyId = '';

  beforeAll(async () => {
    ctx = await createTestDatabase();
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA Tourney Guild');

    const created = await ctx.prisma.managedTournament.create({
      data: {
        guildId,
        shortCode: '30K-001',
        name: 'INFERNO ARC 30K Cup',
        prefix: '30k',
        gameName: 'BGMI',
        mode: 'SQUAD',
        perspective: 'TPP',
        totalSlots: 40,
        displaySlots: '40',
        prizePool: '₹30,000 Cash',
        instaHandle: 'infernoarc.in',
        ssVerifyRoleId: '900000000000000001',
        confirmedTeamRoleId: '900000000000000002',
        publicCategoryId: '900000000000000010',
        privateCategoryId: '900000000000000011',
        infoChannelId: '900000000000000020',
        updateChannelId: '900000000000000021',
        scheduleChannelId: '900000000000000022',
        roadmapChannelId: '900000000000000023',
        howToRegisterChannelId: '900000000000000024',
        ssVerifyChannelId: '900000000000000025',
        registerHereChannelId: '900000000000000026',
        slotManagerChannelId: '900000000000000027',
        queriesChannelId: '900000000000000028',
        confirmedTeamsChannelId: '900000000000000029',
        createdBy: '900000000000000099',
      },
    });
    tourneyId = created.id;
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('sanitizes prefixes and parses Team Name + 4 unique Discord tags strictly', () => {
    expect(sanitizePrefix('30K | Cup!')).toBe('30kcup');

    const ok = parseRegistrationMessage(
      'Team Name: INFERNO ARC\n<@100000000000000001> <@100000000000000002> <@100000000000000003> <@100000000000000004>',
      4
    );
    expect(ok).toEqual({
      ok: true,
      teamName: 'INFERNO ARC',
      playerIds: [
        '100000000000000001',
        '100000000000000002',
        '100000000000000003',
        '100000000000000004',
      ],
    });

    // Rejects duplicate tag
    const dupTag = parseRegistrationMessage(
      'Alpha <@100000000000000001> <@100000000000000001> <@100000000000000003> <@100000000000000004>',
      4
    );
    expect(dupTag.ok).toBe(false);

    // Rejects fewer than 4 tags
    const missing = parseRegistrationMessage('Alpha <@100000000000000001> <@100000000000000002>', 4);
    expect(missing.ok).toBe(false);
  });

  it('builds exact Group embed (Slot 01..20 with ❌ for empty slots), Group buttons, and Slot Manager panel buttons', () => {
    const gEmbed = buildGroupEmbedContent(
      'INFERNO ARC 30K Cup',
      1,
      [
        { slotNumber: 1, teamName: 'Team INFERNO ARC', ownerId: '100000000000000001' },
        { slotNumber: 2, teamName: 'Team Havoc 4 Esports', ownerId: '100000000000000002' },
      ],
      20,
      new Date('2026-12-25T12:00:00Z')
    ).toJSON();

    expect(gEmbed.title).toBe('Slotlist Of Group 1 — INFERNO ARC 30K Cup');
    expect(gEmbed.color).toBe(0xeab308);
    expect(gEmbed.description).toContain('↳ Slots: `2/20` • Run date: `');
    expect(gEmbed.description).toContain('Slot 01. → **Team INFERNO ARC** — <@100000000000000001>');
    expect(gEmbed.description).toContain('Slot 02. → **Team Havoc 4 Esports** — <@100000000000000002>');
    expect(gEmbed.description).toContain('Slot 03. → ❌');
    expect(gEmbed.description).toContain('Slot 20. → ❌');

    const groupRows = buildGroupComponents(tourneyId, 1).map((r) => r.toJSON());
    const groupButtons = groupRows.flatMap((r) => r.components);
    expect(groupButtons.map((c) => ('label' in c ? c.label : ''))).toEqual([
      'Refresh Slot List',
      'Sync Roles',
      'Edit Slotlist',
      'Remove Team',
    ]);
    for (const b of groupButtons) {
      expect('emoji' in b ? b.emoji : undefined).toBeUndefined();
    }

    const smEmbed = buildSlotManagerEmbed({
      prefix: '30k',
      shortCode: '30K-001',
      registerHereChannelId: '900000000000000026',
    }).toJSON();
    expect(smEmbed.title).toBe('Tourney Slot Manager — #30k | Register-Here [ID: 30K-001]');
    expect(smEmbed.color).toBe(0xef4444);
    expect(smEmbed.description).toContain('<#900000000000000026>');

    const rows = buildSlotManagerComponents(tourneyId).map((r) => r.toJSON());
    const buttons = rows.flatMap((r) => r.components);
    const labels = buttons.map((c) => ('label' in c ? c.label : ''));
    expect(labels).toEqual(['Cancel My Slot', 'My Groups', 'Change Team Name', '⇄ Swap Groups']);
    // Ensure no invalid Unicode math glyph is passed into Discord button .emoji field
    for (const b of buttons) {
      expect('emoji' in b ? b.emoji : undefined).toBeUndefined();
    }
  });

  it('assigns sequential groups (20/group), rejects duplicate names/tags/owners, renames, swaps, and frees cancelled slots', async () => {
    const svc = new TourneySetupService(ctx.prisma, {
      extractText: async () => ({ text: '', confidence: 0 }),
    });

    // Register 21 teams -> #20 in Group 1 Slot 20, #21 rolls over to Group 2 Slot 1!
    for (let i = 1; i <= 21; i++) {
      const base = 100000000000000000n + BigInt(i * 10);
      const res = await svc.registerTeam({
        tourneyId,
        ownerId: String(base),
        teamName: `Team ${i}`,
        playerIds: [String(base + 1n), String(base + 2n), String(base + 3n), String(base + 4n)],
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        if (i <= 20) {
          expect(res.team.groupNumber).toBe(1);
          expect(res.team.slotNumber).toBe(i);
        } else {
          expect(res.team.groupNumber).toBe(2);
          expect(res.team.slotNumber).toBe(1);
        }
      }
    }

    // Reject duplicate owner
    const dupOwner = await svc.registerTeam({
      tourneyId,
      ownerId: '100000000000000010',
      teamName: 'Fresh Name',
      playerIds: ['200000000000000001', '200000000000000002', '200000000000000003', '200000000000000004'],
    });
    expect(dupOwner.ok).toBe(false);

    // Reject duplicate team name (case-insensitive)
    const dupName = await svc.registerTeam({
      tourneyId,
      ownerId: '300000000000000001',
      teamName: '  team 1  ',
      playerIds: ['200000000000000001', '200000000000000002', '200000000000000003', '200000000000000004'],
    });
    expect(dupName.ok).toBe(false);

    // Reject reusing ANY already-registered player tag
    const dupPlayerTag = await svc.registerTeam({
      tourneyId,
      ownerId: '300000000000000002',
      teamName: 'Brand New Squad',
      playerIds: ['100000000000000011', '200000000000000002', '200000000000000003', '200000000000000004'],
    });
    expect(dupPlayerTag.ok).toBe(false);

    // Rename Team #1 (rejects taken name, accepts unique name)
    const badRename = await svc.renameTeam(tourneyId, '100000000000000010', 'team 2');
    expect(badRename.ok).toBe(false);
    const goodRename = await svc.renameTeam(tourneyId, '100000000000000010', 'INFERNO ARC');
    expect(goodRename.ok).toBe(true);
    if (goodRename.ok) expect(goodRename.team.teamName).toBe('INFERNO ARC');

    // Atomic Owner Swap: Team #1 (G1 S1) <-> Team #21 (G2 S1)
    const swap = await svc.swapTeams(tourneyId, 1, 21);
    expect(swap.ok).toBe(true);
    if (swap.ok) {
      expect(swap.teamA.groupNumber).toBe(2);
      expect(swap.teamA.slotNumber).toBe(1);
      expect(swap.teamB.groupNumber).toBe(1);
      expect(swap.teamB.slotNumber).toBe(1);
    }

    // Cancel Team #21 (currently holding G1 S1) -> frees G1 S1 AND releases its player tags!
    const cancelled = await svc.cancelTeamSlot(tourneyId, String(100000000000000000n + 210n));
    expect(cancelled.ok).toBe(true);

    const replacement = await svc.registerTeam({
      tourneyId,
      ownerId: '400000000000000001',
      teamName: 'Reborn Squad',
      playerIds: [
        String(100000000000000000n + 211n),
        String(100000000000000000n + 212n),
        String(100000000000000000n + 213n),
        String(100000000000000000n + 214n),
      ],
    });
    expect(replacement.ok).toBe(true);
    if (replacement.ok) {
      expect(replacement.team.groupNumber).toBe(1);
      expect(replacement.team.slotNumber).toBe(1);
      expect(replacement.team.teamNumber).toBe(22);
    }

    // Admin slot-level edit & remove (Group 1, Slot 1 -> Reborn Squad)
    const emptyEdit = await svc.editSlotTeamName(tourneyId, 2, 19, 'Ghost Squad');
    expect(emptyEdit.ok).toBe(false);
    const dupSlotEdit = await svc.editSlotTeamName(tourneyId, 1, 1, 'team 2');
    expect(dupSlotEdit.ok).toBe(false);
    const okSlotEdit = await svc.editSlotTeamName(tourneyId, 1, 1, 'Reborn Legends');
    expect(okSlotEdit.ok).toBe(true);
    if (okSlotEdit.ok) expect(okSlotEdit.team.teamName).toBe('Reborn Legends');

    const removed = await svc.removeTeamBySlot(tourneyId, 1, 1);
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.team.teamName).toBe('Reborn Legends');

    const removeAgain = await svc.removeTeamBySlot(tourneyId, 1, 1);
    expect(removeAgain.ok).toBe(false);
  });
});
