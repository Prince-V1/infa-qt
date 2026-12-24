import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import { BRAND, PermissionDeniedError } from '@infa-qt/shared';
import { PermissionService } from '../src/permissions/PermissionService.js';
import { EmbedFactory } from '../src/embeds/EmbedFactory.js';
import { SlidingWindowRateLimiter } from '../src/utils/rateLimiter.js';
import { IdempotencyGuard } from '../src/utils/idempotency.js';
import { sanitizeAuditMetadata } from '../src/services/AuditService.js';
import { buildAllCommands } from '../src/commands/registry.js';
import { applyGuildSetup } from '../src/commands/utility/setup.js';
import { fetchGuildEsportsStats } from '../src/commands/utility/stats.js';
import { buildBotInviteUrl } from '../src/commands/utility/invite.js';

describe('Phase 1 — Bot Foundation', () => {
  let ctx: TestDbContext;

  beforeAll(async () => {
    ctx = await createTestDatabase();
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('builds EmbedFactory embeds with INFA QT brand colors and footer', () => {
    const embed = EmbedFactory.info('Test Title', 'Test Desc').toJSON();
    expect(embed.color).toBe(BRAND.COLORS.ORANGE);
    expect(embed.author?.name).toBe(BRAND.NAME);
    expect(embed.footer?.text).toBe(BRAND.FOOTER_TEXT);
  });

  it('validates RBAC permissions with role overrides, deny precedence, and non-admin blocking', async () => {
    const guildId = '100000000000000001';
    await ensureGuildInitialized(ctx.prisma, guildId, 'RBAC Guild');

    await ctx.prisma.guildSettings.update({
      where: { guildId },
      data: {
        managerRoleIds: ['500000000000000001'],
        moderatorRoleIds: ['500000000000000004'],
      },
    });

    await ctx.prisma.commandPermission.create({
      data: {
        guildId,
        action: 'SCRIM_MANAGE',
        allowedRoleIds: ['500000000000000002'],
        deniedRoleIds: ['500000000000000003'],
        requireDiscordPerms: false,
      },
    });

    const perms = new PermissionService(ctx.prisma, new Set(['900000000000000001']));

    // Denied role overrides allowed role
    await expect(
      perms.assertCanPerform(
        {
          guildId,
          userId: '200000000000000001',
          roleIds: ['500000000000000002', '500000000000000003'],
        },
        'SCRIM_MANAGE'
      )
    ).rejects.toThrow(PermissionDeniedError);

    // Allowed role passes
    await expect(
      perms.canPerform(
        {
          guildId,
          userId: '200000000000000002',
          roleIds: ['500000000000000002'],
        },
        'SCRIM_MANAGE'
      )
    ).resolves.toBe(true);

    // Manager role grants SERVER_SETUP and SCRIM_MANAGE
    await expect(
      perms.canPerform(
        {
          guildId,
          userId: '200000000000000003',
          roleIds: ['500000000000000001'],
        },
        'SERVER_SETUP'
      )
    ).resolves.toBe(true);

    // Ordinary member without admin or manager role cannot run SERVER_SETUP
    await expect(
      perms.canPerform(
        {
          guildId,
          userId: '200000000000000004',
          roleIds: [],
          discordPermissionsBitfield: 0n,
        },
        'SERVER_SETUP'
      )
    ).resolves.toBe(false);

    // Moderator role can moderate reports
    await expect(
      perms.canPerform(
        {
          guildId,
          userId: '200000000000000005',
          roleIds: ['500000000000000004'],
        },
        'REPORT_MODERATE'
      )
    ).resolves.toBe(true);
  });

  it('persists guild setup and queries live guild esports stats', async () => {
    const guildId = '100000000000000002';
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA Test Guild', '900000000000000001');

    const settings = await applyGuildSetup(ctx.prisma, {
      guildId,
      actorId: '900000000000000001',
      timezone: 'Asia/Kolkata',
      managerRoleId: '600000000000000001',
      modLogChannelId: '700000000000000001',
      scrimLogChannelId: '700000000000000002',
      defaultScoringPresetId: 'preset_bgmi_10pt',
    });

    expect(settings.managerRoleIds).toContain('600000000000000001');
    expect(settings.modLogChannelId).toBe('700000000000000001');

    const stats = await fetchGuildEsportsStats(ctx.prisma, guildId);
    expect(stats.totalScrims).toBe(0);
    expect(stats.globalGuilds).toBeGreaterThanOrEqual(1);
  });

  it('enforces sliding window rate limits and duplicate idempotency guards', () => {
    const limiter = new SlidingWindowRateLimiter(2, 10_000);
    limiter.consume('u1', 1000);
    limiter.consume('u1', 2000);
    expect(() => limiter.consume('u1', 3000)).toThrow();

    const guard = new IdempotencyGuard(5000);
    const release = guard.acquire('op:1', 1000);
    expect(() => guard.acquire('op:1', 2000)).toThrow();
    release();
    expect(() => guard.acquire('op:1', 2500)).not.toThrow();
  });

  it('sanitizes sensitive keys in audit metadata', () => {
    const clean = sanitizeAuditMetadata({
      channelId: '123',
      roomPassword: 'secret-password',
      roomId: '998877',
      nested: { token: 'abc' },
    });
    expect(clean).toEqual({
      channelId: '123',
      roomPassword: '[REDACTED]',
      roomId: '[REDACTED]',
      nested: { token: '[REDACTED]' },
    });
  });

  it('registers all 7 Phase 1 foundation slash commands and generates valid invite URL', () => {
    const commands = buildAllCommands();
    const names = commands.map((c) => c.data.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'setup',
        'help',
        'ping',
        'stats',
        'invite',
        'serverinfo',
        'botinfo',
      ])
    );

    for (const cmd of commands) {
      const json = cmd.data.toJSON();
      expect(json.name).toMatch(/^[a-z0-9_-]{1,32}$/);
      expect(json.description.length).toBeGreaterThan(0);
    }

    const url = buildBotInviteUrl('123456789012345678');
    expect(url).toContain('client_id=123456789012345678');
    expect(url).toContain('applications.commands');
  });
});
