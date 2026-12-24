import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import { ConflictError, PermissionDeniedError } from '@infa-qt/shared';
import { AuditService } from '../src/services/AuditService.js';
import { TournamentService } from '../src/services/TournamentService.js';
import { ScreenshotVerificationService } from '../src/services/ScreenshotVerificationService.js';
import { PointTableService } from '../src/services/PointTableService.js';
import { IdpService } from '../src/services/IdpService.js';
import { RegistrationPanelService } from '../src/services/RegistrationPanelService.js';
import { MockOcrProvider } from '../src/providers/ocr/MockOcrProvider.js';
import { InfaClient } from '../src/client/InfaClient.js';
import { JobScheduler } from '../src/schedulers/JobScheduler.js';

describe('Phase 3 — Advanced Automation (SSVerify, PTMaker, IDP, RegPanels)', () => {
  let ctx: TestDbContext;
  let audit: AuditService;
  let tournaments: TournamentService;
  let ssverify: ScreenshotVerificationService;
  let ptmaker: PointTableService;
  let idp: IdpService;
  let regPanels: RegistrationPanelService;
  const guildId = '300000000000000001';

  beforeAll(async () => {
    ctx = await createTestDatabase();
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA Automation Guild');
    audit = new AuditService(ctx.prisma);
    tournaments = new TournamentService(ctx.prisma, audit);
    ssverify = new ScreenshotVerificationService(ctx.prisma, audit, new MockOcrProvider(), 80);
    ptmaker = new PointTableService(ctx.prisma, audit);
    idp = new IdpService(ctx.prisma, audit);
    regPanels = new RegistrationPanelService(ctx.prisma, audit);
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('extracts screenshot rows, flags anomalies (duplicate placement, unregistered team, duplicate image hash), and enforces manual review', async () => {
    const t = await tournaments.createTournament({
      guildId,
      name: 'OCR Verification Cup',
      maxTeams: 16,
      groupCount: 1,
      createdBy: '400000000000000001',
    });

    await tournaments.registerTeam({
      guildId,
      tournamentId: t.id,
      teamName: 'Team Soul',
      iglDiscordId: '500000000000000001',
      roster: [{ ign: 'Soul1' }, { ign: 'Soul2' }, { ign: 'Soul3' }, { ign: 'Soul4' }],
      registeredBy: '500000000000000001',
    });

    const mockPayload = encodeURIComponent(
      JSON.stringify({
        overallConfidence: 92,
        rows: [
          { rawTeamName: 'Team Soul', placement: 1, finishes: 8, rowConfidence: 95 },
          { rawTeamName: 'Unknown Squad', placement: 1, finishes: 5, rowConfidence: 60 },
        ],
      })
    );

    const imgBuf = Buffer.from('fake-png-bytes-123');
    const report = await ssverify.submitVerification({
      guildId,
      contextType: 'TOURNAMENT',
      contextId: t.id,
      submittedBy: '500000000000000001',
      imageUrl: `https://cdn.example.com/ss.png#mock=${mockPayload}`,
      imageBuffer: imgBuf,
    });

    expect(report.verification.status).toBe('PENDING_REVIEW');
    expect(report.requiresManualReview).toBe(true);
    expect(report.anomalies.some((a) => a.code === 'DUPLICATE_PLACEMENT')).toBe(true);
    expect(report.anomalies.some((a) => a.code === 'UNREGISTERED_TEAM')).toBe(true);

    // Duplicate screenshot hash detection on re-submission
    const dupReport = await ssverify.submitVerification({
      guildId,
      contextType: 'TOURNAMENT',
      contextId: t.id,
      submittedBy: '500000000000000002',
      imageUrl: `https://cdn.example.com/ss2.png#mock=${mockPayload}`,
      imageBuffer: imgBuf,
    });
    expect(dupReport.anomalies.some((a) => a.code === 'DUPLICATE_SCREENSHOT')).toBe(true);

    // Moderator approves first verification
    const approved = await ssverify.reviewVerification({
      guildId,
      verificationId: report.verification.id,
      decision: 'APPROVED',
      reviewerId: '400000000000000001',
      notes: 'Verified manually',
    });
    expect(approved.status).toBe('APPROVED');
  });

  it('computes BGMI points tables, handles tie-breakers, manual adjustments, and CSV export', async () => {
    const table = await ptmaker.createTable({
      guildId,
      title: 'Grand Finals Leaderboard',
      createdBy: '400000000000000001',
      presetKey: 'bgmi_10pt',
    });

    await ptmaker.recordTeamMatchScore({
      guildId,
      pointsTableId: table.id,
      teamName: 'Team GodLike',
      matchNumber: 1,
      placement: 1,
      finishes: 7,
      actorId: '400000000000000001',
    });

    await ptmaker.recordTeamMatchScore({
      guildId,
      pointsTableId: table.id,
      teamName: 'Team Entity',
      matchNumber: 1,
      placement: 2,
      finishes: 11,
      actorId: '400000000000000001',
    });

    // Both have 17 points; GodLike wins tie-breaker via WWCD=1
    let current = await ptmaker.getTable(guildId, table.id);
    expect(current.table.entries[0]?.teamName).toBe('Team GodLike');
    expect(current.table.entries[0]?.rank).toBe(1);
    expect(current.table.entries[1]?.teamName).toBe('Team Entity');

    // Manual penalty flips leaderboard
    current = await ptmaker.adjustTeamPoints({
      guildId,
      pointsTableId: table.id,
      teamName: 'Team GodLike',
      deltaPoints: -3,
      reason: 'Late slot check-in',
      actorId: '400000000000000001',
    });
    expect(current.table.entries[0]?.teamName).toBe('Team Entity');
    expect(current.table.entries[1]?.totalPoints).toBe(14);

    const csv = await ptmaker.exportCsv(guildId, table.id);
    expect(csv).toContain('Rank,Team,Matches,WWCD,PlacementPts,FinishPts,AdjustmentPts,TotalPts');
    expect(csv).toContain('"Team Entity"');
  });

  it('tracks IDP dispatch without leaking credentials in audit logs and recovers cleanup jobs', async () => {
    const dispatch = await idp.recordDispatch({
      guildId,
      contextType: 'SCRIM',
      channelId: '700000000000000001',
      messageId: '800000000000000001',
      dispatchedBy: '400000000000000001',
      ttlMinutes: 15,
    });

    const auditRow = await ctx.prisma.auditLog.findFirst({
      where: { guildId, targetId: dispatch.id, action: 'IDP_DISPATCHED' },
    });
    expect(auditRow).not.toBeNull();
    expect(JSON.stringify(auditRow?.metadata)).not.toContain('password');

    // Fast-forward IDP_CLEANUP job
    await ctx.prisma.scheduledJob.updateMany({
      where: { targetId: dispatch.id, jobType: 'IDP_CLEANUP' },
      data: { runAt: new Date(Date.now() - 1000) },
    });

    const client = new InfaClient(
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
    const scheduler = new JobScheduler(client);
    await scheduler.tick();

    const updated = await ctx.prisma.idpDispatch.findUnique({ where: { id: dispatch.id } });
    expect(updated?.status).toBe('DELETED');
    expect(updated?.deletedAt).not.toBeNull();
    client.destroy();
  });

  it('enforces RegistrationPanel limits, role checks, duplicate prevention, and leave flow', async () => {
    const panel = await regPanels.createPanel({
      guildId,
      title: 'T1 Practice Check-In',
      description: 'Click Join to lock your spot',
      mode: 'BUTTON',
      maxEntries: 1,
      allowedRoleIds: ['900000000000000001'],
      channelId: '700000000000000002',
      createdBy: '400000000000000001',
    });

    // Missing role rejected
    await expect(
      regPanels.joinPanel({ panelId: panel.id, userId: '501', memberRoleIds: [] })
    ).rejects.toThrow(PermissionDeniedError);

    // Valid join succeeds
    const joined = await regPanels.joinPanel({
      panelId: panel.id,
      userId: '501',
      memberRoleIds: ['900000000000000001'],
    });
    expect(joined.count).toBe(1);

    // Duplicate join rejected
    await expect(
      regPanels.joinPanel({
        panelId: panel.id,
        userId: '501',
        memberRoleIds: ['900000000000000001'],
      })
    ).rejects.toThrow(ConflictError);

    // Over capacity rejected
    await expect(
      regPanels.joinPanel({
        panelId: panel.id,
        userId: '502',
        memberRoleIds: ['900000000000000001'],
      })
    ).rejects.toThrow(ConflictError);

    // Leave opens the spot back up
    const left = await regPanels.leavePanel(panel.id, '501');
    expect(left.remaining).toBe(0);

    const joined2 = await regPanels.joinPanel({
      panelId: panel.id,
      userId: '502',
      memberRoleIds: ['900000000000000001'],
    });
    expect(joined2.count).toBe(1);
  });
});
