import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import { ConflictError, PermissionDeniedError } from '@infa-qt/shared';
import { AuditService } from '../src/services/AuditService.js';
import { ScrimService } from '../src/services/ScrimService.js';
import { UScrimService } from '../src/services/UScrimService.js';
import { TournamentService, computeMatchScore } from '../src/services/TournamentService.js';
import { buildSlotlistEmbed } from '../src/embeds/SlotlistEmbedBuilder.js';
import { buildUScrimsPanel } from '../src/commands/scrims/uscrims.js';
import { InfaClient } from '../src/client/InfaClient.js';
import { JobScheduler } from '../src/schedulers/JobScheduler.js';

describe('Phase 2 — Core Esports System (Scrims & Tournaments)', () => {
  let ctx: TestDbContext;
  let audit: AuditService;
  let scrimService: ScrimService;
  let uscrimService: UScrimService;
  let tournamentService: TournamentService;
  const guildId = '200000000000000001';

  beforeAll(async () => {
    ctx = await createTestDatabase();
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA Pro Scrims');
    audit = new AuditService(ctx.prisma);
    scrimService = new ScrimService(ctx.prisma, audit);
    uscrimService = new UScrimService(ctx.prisma, scrimService, audit);
    tournamentService = new TournamentService(ctx.prisma, audit);
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('creates a scrim with reserved slots and allocates concurrent registrations without double-booking', async () => {
    const now = Date.now();
    const scrim = await scrimService.createScrim({
      guildId,
      name: 'Nightly T1 Lobby',
      scheduledAt: new Date(now + 3_600_000),
      regClosesAt: new Date(now + 1_800_000),
      maxSlots: 5,
      reservedSlotsCount: 2, // Slots 1 & 2 reserved -> only slots 3, 4, 5 open!
      minPlayersPerTeam: 4,
      maxPlayersPerTeam: 5,
      registrationChannelId: '300000000000000001',
      slotlistChannelId: '300000000000000002',
      createdBy: '400000000000000001',
    });

    // Race 5 teams simultaneously for 3 open slots
    const attempts = [1, 2, 3, 4, 5].map((n) =>
      scrimService
        .registerTeam({
          scrimId: scrim.id,
          guildId,
          teamName: `Team Alpha ${n}`,
          iglDiscordId: `50000000000000000${n}`,
          roster: [{ ign: 'P1' }, { ign: 'P2' }, { ign: 'P3' }, { ign: 'P4' }],
          registeredBy: `50000000000000000${n}`,
        })
        .then((res) => ({ ok: true as const, res }))
        .catch((err) => ({ ok: false as const, err }))
    );

    const results = await Promise.all(attempts);
    const successes = results.filter((r) => r.ok);
    const failures = results.filter((r) => !r.ok);

    expect(successes).toHaveLength(3);
    expect(failures).toHaveLength(2);

    const assignedSlots = successes.map((s) => s.res.slotNumber).sort((a, b) => a - b);
    expect(assignedSlots).toEqual([3, 4, 5]);

    const view = await scrimService.getSlotlistView(guildId, scrim.id);
    expect(view.counts).toMatchObject({ total: 5, confirmed: 3, reserved: 2, available: 0 });

    const { embed } = buildSlotlistEmbed(view);
    expect(embed.toJSON().title).toContain('Nightly T1 Lobby');
  });

  it('prevents duplicate registrations, enforces bans, and frees slots on cancel-claim', async () => {
    const now = Date.now();
    const scrim = await scrimService.createScrim({
      guildId,
      name: 'T2 Afternoon Scrims',
      scheduledAt: new Date(now + 3_600_000),
      regClosesAt: new Date(now + 1_800_000),
      maxSlots: 4,
      reservedSlotsCount: 0,
      minPlayersPerTeam: 4,
      maxPlayersPerTeam: 5,
      requiredRoleId: '600000000000000001',
      registrationChannelId: '300000000000000001',
      slotlistChannelId: '300000000000000002',
      createdBy: '400000000000000001',
    });

    // Missing required role fails
    await expect(
      scrimService.registerTeam({
        scrimId: scrim.id,
        guildId,
        teamName: 'Team NoRole',
        iglDiscordId: '510000000000000001',
        roster: [{ ign: 'Player1' }, { ign: 'Player2' }, { ign: 'Player3' }, { ign: 'Player4' }],
        registeredBy: '510000000000000001',
        memberRoleIds: [],
      })
    ).rejects.toThrow(PermissionDeniedError);

    // Valid registration gets slot #1
    const first = await scrimService.registerTeam({
      scrimId: scrim.id,
      guildId,
      teamName: 'Team Hydra',
      iglDiscordId: '510000000000000001',
      roster: [{ ign: 'Player1' }, { ign: 'Player2' }, { ign: 'Player3' }, { ign: 'Player4' }],
      registeredBy: '510000000000000001',
      memberRoleIds: ['600000000000000001'],
    });
    expect(first.slotNumber).toBe(1);

    // Duplicate team name (different casing/spaces) rejected
    await expect(
      scrimService.registerTeam({
        scrimId: scrim.id,
        guildId,
        teamName: '  team   hydra ',
        iglDiscordId: '510000000000000002',
        roster: [{ ign: 'Player1' }, { ign: 'Player2' }, { ign: 'Player3' }, { ign: 'Player4' }],
        registeredBy: '510000000000000002',
        memberRoleIds: ['600000000000000001'],
      })
    ).rejects.toThrow(ConflictError);

    // Ban & block check
    await scrimService.ban({
      guildId,
      actorId: '400000000000000001',
      discordId: '510000000000000003',
      reason: 'Teaming violation',
    });
    await expect(
      scrimService.registerTeam({
        scrimId: scrim.id,
        guildId,
        teamName: 'Banned Squad',
        iglDiscordId: '510000000000000003',
        roster: [{ ign: 'Player1' }, { ign: 'Player2' }, { ign: 'Player3' }, { ign: 'Player4' }],
        registeredBy: '510000000000000003',
        memberRoleIds: ['600000000000000001'],
      })
    ).rejects.toThrow(PermissionDeniedError);

    // Cancel claim frees slot #1 so next team gets #1
    const cancelled = await scrimService.cancelClaim({
      guildId,
      scrimId: scrim.id,
      actorId: '510000000000000001',
    });
    expect(cancelled.slotNumber).toBe(1);

    const replacement = await scrimService.registerTeam({
      scrimId: scrim.id,
      guildId,
      teamName: 'Team Phoenix',
      iglDiscordId: '510000000000000004',
      roster: [{ ign: 'Player1' }, { ign: 'Player2' }, { ign: 'Player3' }, { ign: 'Player4' }],
      registeredBy: '510000000000000004',
      memberRoleIds: ['600000000000000001'],
    });
    expect(replacement.slotNumber).toBe(1);
  });

  it('creates multi-group tournaments, computes custom BGMI scoring, and applies tie-breakers', async () => {
    const tournament = await tournamentService.createTournament(
      {
        guildId,
        name: 'INFA Winter Cup',
        maxTeams: 16,
        groupCount: 2,
        createdBy: '400000000000000001',
      },
      'bgmi_10pt'
    );

    await tournamentService.registerTeam({
      guildId,
      tournamentId: tournament.id,
      teamName: 'Team Apex',
      iglDiscordId: '520000000000000001',
      roster: [{ ign: 'A1' }, { ign: 'A2' }, { ign: 'A3' }, { ign: 'A4' }],
      registeredBy: '520000000000000001',
      groupNumber: 1,
    });

    await tournamentService.registerTeam({
      guildId,
      tournamentId: tournament.id,
      teamName: 'Team Nova',
      iglDiscordId: '520000000000000002',
      roster: [{ ign: 'N1' }, { ign: 'N2' }, { ign: 'N3' }, { ign: 'N4' }],
      registeredBy: '520000000000000002',
      groupNumber: 1,
    });

    // Both teams finish with 16 total points, but Team Apex has 1 WWCD (1st place) vs Team Nova (0 WWCD)
    // Team Apex: Rank 1 (10 pts) + 6 finishes = 16 pts
    await tournamentService.submitMatchResult({
      guildId,
      tournamentId: tournament.id,
      groupNumber: 1,
      matchNumber: 1,
      teamNameOrId: 'Team Apex',
      placement: 1,
      finishes: 6,
      actorId: '400000000000000001',
    });

    // Team Nova: Rank 2 (6 pts) + 10 finishes = 16 pts
    await tournamentService.submitMatchResult({
      guildId,
      tournamentId: tournament.id,
      groupNumber: 1,
      matchNumber: 1,
      teamNameOrId: 'Team Nova',
      placement: 2,
      finishes: 10,
      actorId: '400000000000000001',
    });

    const { standings } = await tournamentService.getStandings(guildId, tournament.id, 1);
    expect(standings).toHaveLength(2);
    expect(standings[0]?.teamName).toBe('Team Apex');
    expect(standings[0]?.totalPoints).toBe(16);
    expect(standings[0]?.wwcd).toBe(1);
    expect(standings[1]?.teamName).toBe('Team Nova');
    expect(standings[1]?.totalPoints).toBe(16);

    // Custom scoring rule calculation check
    const customScore = computeMatchScore(
      1,
      8,
      {
        name: 'Custom 2pt Finish',
        finishPointValue: 2,
        placementPoints: { 1: 15 },
        tieBreakers: ['TOTAL_POINTS'],
      },
      -2
    );
    expect(customScore).toEqual({ placementPoints: 15, finishPoints: 16, totalPoints: 29 });
  });

  it('recovers and executes due persisted ScheduledJobs after restart', async () => {
    const scrim = await scrimService.createScrim({
      guildId,
      name: 'Auto-Close Recovery Scrim',
      scheduledAt: new Date(Date.now() + 3_600_000),
      regClosesAt: new Date(Date.now() + 1_800_000),
      maxSlots: 4,
      registrationChannelId: '300000000000000001',
      slotlistChannelId: '300000000000000002',
      createdBy: '400000000000000001',
    });

    // Simulate past due close time as if bot restarted after deadline
    await ctx.prisma.scheduledJob.updateMany({
      where: { targetId: scrim.id, jobType: 'SCRIM_CLOSE' },
      data: { runAt: new Date(Date.now() - 1000) },
    });

    const fakeClient = new InfaClient(
      {
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
        DATABASE_URL: ctx.databaseUrl,
        DISCORD_TOKEN: 'test-token',
        DISCORD_CLIENT_ID: '123456789012345678',
        BOT_OWNER_IDS: '',
        OCR_PROVIDER: 'mock',
        OCR_CONFIDENCE_THRESHOLD: 80,
        DEFAULT_TIMEZONE: 'Asia/Kolkata',
      },
      ctx.prisma,
      new Set()
    );

    const scheduler = new JobScheduler(fakeClient);
    const processed = await scheduler.tick();
    expect(processed).toBeGreaterThanOrEqual(1);

    const refreshed = await ctx.prisma.scrim.findUnique({ where: { id: scrim.id } });
    expect(refreshed?.status).toBe('CLOSED');
    fakeClient.destroy();
  });

  it('supports waitlist auto-promotion, contact info, and Ultimate Scrims multi-config panels', async () => {
    const now = Date.now();
    const scrim = await scrimService.createScrim({
      guildId,
      name: 'Waitlist Promotion Lobby',
      timezone: 'Asia/Kolkata',
      scheduledAt: new Date(now + 3_600_000),
      regClosesAt: new Date(now + 1_800_000),
      maxSlots: 2,
      reservedSlotsCount: 0,
      minPlayersPerTeam: 4,
      maxPlayersPerTeam: 5,
      registrationChannelId: '300000000000000001',
      slotlistChannelId: '300000000000000002',
      createdBy: '400000000000000001',
    });

    const t1 = await scrimService.registerTeam({
      scrimId: scrim.id,
      guildId,
      teamName: 'Squad One',
      iglDiscordId: '530000000000000001',
      contactInfo: 'igl1@infaqt.gg',
      roster: [{ ign: 'P1' }, { ign: 'P2' }, { ign: 'P3' }, { ign: 'P4' }, { ign: 'Sub1', isSub: true }],
      registeredBy: '530000000000000001',
      allowWaitlist: true,
    });
    expect(t1.status).toBe('CONFIRMED');
    expect(t1.slotNumber).toBe(1);

    const t2 = await scrimService.registerTeam({
      scrimId: scrim.id,
      guildId,
      teamName: 'Squad Two',
      iglDiscordId: '530000000000000002',
      roster: [{ ign: 'P1' }, { ign: 'P2' }, { ign: 'P3' }, { ign: 'P4' }],
      registeredBy: '530000000000000002',
      allowWaitlist: true,
    });
    expect(t2.status).toBe('CONFIRMED');

    const t3 = await scrimService.registerTeam({
      scrimId: scrim.id,
      guildId,
      teamName: 'Squad Three',
      iglDiscordId: '530000000000000003',
      roster: [{ ign: 'P1' }, { ign: 'P2' }, { ign: 'P3' }, { ign: 'P4' }],
      registeredBy: '530000000000000003',
      allowWaitlist: true,
    });
    expect(t3.status).toBe('WAITLISTED');
    expect(t3.slotNumber).toBeNull();

    // Cancel Squad One -> Squad Three automatically promotes to Slot #1
    const cancelRes = await scrimService.cancelClaim({
      guildId,
      scrimId: scrim.id,
      actorId: '530000000000000001',
    });
    expect(cancelRes.promotedTeam?.teamName).toBe('Squad Three');
    expect(cancelRes.promotedTeam?.slotNumber).toBe(1);

    const status = await scrimService.getRegistrationStatus(guildId, scrim.id, '530000000000000003');
    expect(status.registered).toBe(true);
    if (status.registered) {
      expect(status.status).toBe('CONFIRMED');
      expect(status.slotNumber).toBe(1);
    }

    // Ultimate Scrims multi-config workflow
    const cfg = await uscrimService.createConfig({
      guildId,
      name: 'T1 Prime Nightly',
      registrationChannelIds: ['300000000000000001', '300000000000000009'],
      slotlistChannelId: '300000000000000002',
      defaultMaxSlots: 18,
      reservedSlotsCount: 2,
      customRegMessage: 'Drop your rosters below!',
      createdBy: '400000000000000001',
    });

    const panel = buildUScrimsPanel([cfg], cfg.id);
    expect(panel.embed.toJSON().title).toContain('Ultimate Scrims');
    expect(panel.components.length).toBe(2);

    const launched = await uscrimService.launchScrimFromConfig({
      guildId,
      configId: cfg.id,
      actorId: '400000000000000001',
      scheduledAt: new Date(now + 7_200_000),
    });
    expect(launched.scrim.configId).toBe(cfg.id);
    expect(launched.scrim.maxSlots).toBe(18);
  });
});
