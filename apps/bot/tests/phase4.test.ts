import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import { AuditService } from '../src/services/AuditService.js';
import { ReportService } from '../src/services/ReportService.js';
import { EsportsProfileService } from '../src/services/EsportsProfileService.js';
import {
  TesseractOcrProvider,
  parseBgmiScoreboardText,
} from '../src/providers/ocr/TesseractOcrProvider.js';

describe('Phase 4 — Reports, Esports Profiles & Free Local OCR', () => {
  let ctx: TestDbContext;
  let audit: AuditService;
  let reports: ReportService;
  let profiles: EsportsProfileService;
  const guildId = '400000000000000001';

  beforeAll(async () => {
    ctx = await createTestDatabase();
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA Phase 4 Guild');
    audit = new AuditService(ctx.prisma);
    reports = new ReportService(ctx.prisma, audit);
    profiles = new EsportsProfileService(ctx.prisma, audit);
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('creates, investigates, resolves, and tracks history & stats for reports', async () => {
    const r = await reports.createReport({
      guildId,
      reporterId: '500000000000000001',
      targetType: 'TEAM',
      targetRef: 'Suspect Squad',
      reason: 'Teaming in Match 2 Erangel final circle',
      evidenceUrls: ['https://cdn.example.com/clip.mp4'],
    });

    expect(r.reportCode).toMatch(/^RPT-\d{6}$/);
    expect(r.status).toBe('OPEN');

    const resolved = await reports.resolveReport({
      guildId,
      idOrCode: r.reportCode,
      moderatorId: '600000000000000001',
      status: 'RESOLVED',
      resolutionNote: 'Confirmed teaming; issued 14-day scrim ban',
    });

    expect(resolved.status).toBe('RESOLVED');
    expect(Array.isArray(resolved.history)).toBe(true);
    expect((resolved.history as unknown[]).length).toBe(2);

    const stats = await reports.getStats(guildId);
    expect(stats.total).toBe(1);
    expect(stats.resolved).toBe(1);
  });

  it('manages team & player profiles, verification, and leaderboards', async () => {
    const team = await profiles.upsertTeam({
      guildId,
      name: 'Team INFA',
      tag: 'INFA',
      iglUserId: '500000000000000010',
      contactInfo: 'manager@infaqt.gg',
      rosterIgns: ['INFAxIGL', 'INFAxAssaulter', 'INFAxSupport', 'INFAxSniper', 'INFAxSub'],
    });
    expect(team.roster).toHaveLength(5);
    expect(team.roster.some((m) => m.role === 'SUBSTITUTE')).toBe(true);

    const verifiedTeam = await profiles.verifyTeam(guildId, team.id, '600000000000000001', true);
    expect(verifiedTeam.verified).toBe(true);

    const player = await profiles.upsertPlayerProfile({
      guildId,
      userId: '500000000000000010',
      username: 'igl_user',
      ign: 'INFAxIGL',
      inGameId: '5123456789',
    });
    expect(player.ign).toBe('INFAxIGL');

    const verifiedPlayer = await profiles.verifyPlayer(
      guildId,
      '500000000000000010',
      '600000000000000001',
      true
    );
    expect(verifiedPlayer.verified).toBe(true);

    const teamLb = await profiles.getTeamLeaderboard(guildId, 5);
    expect(teamLb[0]?.name).toBe('Team INFA');
  });

  it('parses BGMI scoreboard lines and executes free local Sharp + Tesseract OCR', async () => {
    const parsed = parseBgmiScoreboardText('#1 Team Soul 12\n2. GodLike Esports 9\n03 Team XSpark 4');
    expect(parsed).toEqual([
      { rawTeamName: 'Team Soul', placement: 1, finishes: 12, rowConfidence: 82 },
      { rawTeamName: 'GodLike Esports', placement: 2, finishes: 9, rowConfidence: 82 },
      { rawTeamName: 'Team XSpark', placement: 3, finishes: 4, rowConfidence: 82 },
    ]);

    const svg = `
      <svg width="800" height="220" xmlns="http://www.w3.org/2000/svg">
        <rect width="800" height="220" fill="#ffffff"/>
        <text x="40" y="75" font-family="Arial, sans-serif" font-size="36" fill="#000000">#1 Team Soul 12</text>
        <text x="40" y="145" font-family="Arial, sans-serif" font-size="36" fill="#000000">#2 Team Nova 7</text>
      </svg>
    `;
    const pngBuffer = await sharp(Buffer.from(svg)).png().toBuffer();
    const provider = new TesseractOcrProvider();
    const result = await provider.extractMatchResults({
      imageUrl: 'https://local.test/scoreboard.png',
      imageBuffer: pngBuffer,
    });

    expect(result.provider).toBe('tesseract');
    expect(result.rawText).toBeDefined();
    expect(result.overallConfidence).toBeGreaterThan(0);
    expect(result.warnings.length).toBeGreaterThan(0);
  }, 30_000);
});
