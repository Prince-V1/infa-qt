import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '../src/index.js';
import { createTestDatabase, type TestDbContext } from '../src/test-harness.js';

describe('@infa-qt/db PostgreSQL integration', () => {
  let ctx: TestDbContext;

  beforeAll(async () => {
    ctx = await createTestDatabase();
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('initializes guild and settings atomically without subscription restrictions', async () => {
    const guildId = '111222333444555666';
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA Esports Test', '999888777666555444');

    const guild = await ctx.prisma.guild.findUnique({
      where: { id: guildId },
      include: { settings: true },
    });

    expect(guild).not.toBeNull();
    expect(guild?.name).toBe('INFA Esports Test');
    expect(guild?.timezone).toBe('Asia/Kolkata');
    expect(guild?.settings?.guildId).toBe(guildId);
  });

  it('enforces unique scrim slot numbers per scrim', async () => {
    const guildId = '111222333444555667';
    await ensureGuildInitialized(ctx.prisma, guildId, 'Slot Constraint Guild');

    const scrim = await ctx.prisma.scrim.create({
      data: {
        guildId,
        name: 'T1 Scrims',
        scheduledAt: new Date('2026-12-21T15:00:00Z'),
        regClosesAt: new Date('2026-12-21T14:30:00Z'),
        maxSlots: 2,
        registrationChannelId: '222333444555666777',
        slotlistChannelId: '222333444555666778',
        createdBy: '999888777666555444',
      },
    });

    await ctx.prisma.scrimSlot.create({
      data: { scrimId: scrim.id, slotNumber: 1, status: 'AVAILABLE' },
    });

    await expect(
      ctx.prisma.scrimSlot.create({
        data: { scrimId: scrim.id, slotNumber: 1, status: 'AVAILABLE' },
      })
    ).rejects.toThrow();
  });
});
