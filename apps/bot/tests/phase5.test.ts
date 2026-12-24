import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import { AuditService } from '../src/services/AuditService.js';
import { AutomodService, evaluateMessageAgainstAutomod } from '../src/services/AutomodService.js';
import { ReminderService } from '../src/services/ReminderService.js';
import { JobScheduler } from '../src/schedulers/JobScheduler.js';
import { InfaClient } from '../src/client/InfaClient.js';
import { renderWelcomeMessage } from '../src/commands/utility/serverSettings.js';
import { buildAllCommands } from '../src/commands/registry.js';

describe('Phase 5 — Server Management, AutoMod, Reminders & Full Registry', () => {
  let ctx: TestDbContext;
  let audit: AuditService;
  let automod: AutomodService;
  let reminders: ReminderService;
  const guildId = '500000000000000001';

  beforeAll(async () => {
    ctx = await createTestDatabase();
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA Phase 5 Guild');
    audit = new AuditService(ctx.prisma);
    automod = new AutomodService(ctx.prisma, audit);
    reminders = new ReminderService(ctx.prisma, audit);
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('evaluates automod rules (anti-invite, max mentions, blocked words, exempt roles)', async () => {
    await automod.setEnabled(guildId, true, '400000000000000001');
    await automod.updateConfig(
      guildId,
      {
        antiInvite: true,
        maxMentions: 3,
        blockedWords: ['hack', 'cheat'],
        exemptRoleIds: ['999000000000000001'],
      },
      '400000000000000001'
    );

    const inviteRes = await automod.checkMessage({
      guildId,
      userId: '123',
      content: 'Join discord.gg/scamlink now',
      mentionCount: 0,
      memberRoleIds: [],
    });
    expect(inviteRes.violated).toBe(true);

    const exemptRes = await automod.checkMessage({
      guildId,
      userId: '123',
      content: 'Join discord.gg/official now',
      mentionCount: 10,
      memberRoleIds: ['999000000000000001'],
    });
    expect(exemptRes.violated).toBe(false);

    const pureEval = evaluateMessageAgainstAutomod('free cheat link', 1, [], {
      antiInvite: false,
      maxMentions: 5,
      blockedWords: ['cheat'],
      exemptRoleIds: [],
    });
    expect(pureEval.violated).toBe(true);
  });

  it('persists recurring reminders and executes REMINDER_FIRE via JobScheduler', async () => {
    const rem = await reminders.createReminder({
      guildId,
      channelId: '700000000000000001',
      createdBy: '400000000000000001',
      message: 'Check in for Scrims Lobby B!',
      delayMinutes: 10,
      intervalMinutes: 60,
    });

    await ctx.prisma.scheduledJob.updateMany({
      where: { targetId: rem.id, jobType: 'REMINDER_FIRE' },
      data: { runAt: new Date(Date.now() - 1000) },
    });

    const fakeClient = new InfaClient(
      {
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
        DATABASE_URL: ctx.databaseUrl,
        DISCORD_TOKEN: 'test-token',
        DISCORD_CLIENT_ID: '123456789012345678',
        OWNER_ID: '',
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

    const refreshed = await ctx.prisma.reminder.findUnique({ where: { id: rem.id } });
    expect(refreshed?.active).toBe(true);
    expect(refreshed?.lastTriggeredAt).not.toBeNull();

    // Next recurring job should be queued
    const nextJob = await ctx.prisma.scheduledJob.findFirst({
      where: { targetId: rem.id, jobType: 'REMINDER_FIRE', status: 'PENDING' },
    });
    expect(nextJob).not.toBeNull();

    await reminders.cancelReminder(guildId, rem.id, '400000000000000001');
    const afterCancel = await ctx.prisma.reminder.findUnique({ where: { id: rem.id } });
    expect(afterCancel?.active).toBe(false);
    fakeClient.destroy();
  });

  it('renders welcome message templates and registers all 24 slash commands cleanly', () => {
    const welcome = renderWelcomeMessage('Welcome {user} ({username}) to {server}! Member #{memberCount}', {
      userId: '111',
      username: 'InfaPlayer',
      serverName: 'INFA Esports',
      memberCount: 250,
    });
    expect(welcome).toBe('Welcome <@111> (InfaPlayer) to INFA Esports! Member #250');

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
        'scrims',
        'uscrims',
        'tournament',
        'ssverify',
        'ptmaker',
        'idp',
        'regpanel',
        'report',
        'team',
        'player',
        'manageperms',
        'automod',
        'embed',
        'reminder',
        'prefix',
        'logs',
        'server-settings',
      ])
    );

    // Ensure unique command names and valid Discord slash schemas
    expect(new Set(names).size).toBe(names.length);
    for (const cmd of commands) {
      const json = cmd.data.toJSON();
      expect(json.name).toMatch(/^[a-z0-9_-]{1,32}$/);
    }
  });
});
