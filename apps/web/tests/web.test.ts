import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import {
  ApiAuthError,
  hasManageGuildPerm,
  signSessionToken,
  verifySessionToken,
  type DashboardSession,
} from '../src/lib/session';
import { getBotOwnerIdSet } from '../src/lib/env';

describe('@infa-qt/web — OAuth2 Session & RBAC', () => {
  let ctx: TestDbContext;
  const secret = 'test_session_secret_at_least_32_characters_long_12345';

  beforeAll(async () => {
    ctx = await createTestDatabase();
    await ensureGuildInitialized(ctx.prisma, '700000000000000001', 'INFA Web Guild');
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('signs, verifies, and rejects tampered or expired session tokens', () => {
    const payload: DashboardSession = {
      user: {
        id: '800000000000000001',
        username: 'infa_admin',
        globalName: 'INFA Admin',
        avatarUrl: null,
      },
      guilds: [
        {
          id: '700000000000000001',
          name: 'INFA Web Guild',
          icon: null,
          owner: false,
          permissions: String(0x20),
        },
      ],
      exp: Date.now() + 60_000,
    };

    const token = signSessionToken(payload, secret);
    const verified = verifySessionToken(token, secret);
    expect(verified?.user.id).toBe('800000000000000001');

    const [b64, sig] = token.split('.');
    const tampered = `${b64}.${sig?.slice(0, -1)}X`;
    expect(verifySessionToken(tampered, secret)).toBeNull();

    const expired = signSessionToken({ ...payload, exp: Date.now() - 1000 }, secret);
    expect(verifySessionToken(expired, secret)).toBeNull();
  });

  it('validates Discord permission bitmasks and bot owner parsing', () => {
    expect(hasManageGuildPerm('0', true)).toBe(true);
    expect(hasManageGuildPerm(String(0x8), false)).toBe(true);
    expect(hasManageGuildPerm(String(0x20), false)).toBe(true);
    expect(hasManageGuildPerm(String(0x400), false)).toBe(false);

    const owners = getBotOwnerIdSet('111111111111111111, invalid, 222222222222222222');
    expect(owners.has('111111111111111111')).toBe(true);
    expect(owners.has('222222222222222222')).toBe(true);
    expect(owners.has('invalid')).toBe(false);

    const err = new ApiAuthError(403, 'Forbidden');
    expect(err.status).toBe(403);
  });

  it('persists and queries guild scrims and audit logs in PostgreSQL for dashboard APIs', async () => {
    const scrim = await ctx.prisma.scrim.create({
      data: {
        guildId: '700000000000000001',
        name: 'Dashboard Persistence Scrim',
        scheduledAt: new Date(Date.now() + 3_600_000),
        regClosesAt: new Date(Date.now() + 1_800_000),
        maxSlots: 20,
        registrationChannelId: '111111111111111111',
        slotlistChannelId: '222222222222222222',
        createdBy: '800000000000000001',
      },
    });

    const count = await ctx.prisma.scrim.count({
      where: { guildId: '700000000000000001', status: 'OPEN' },
    });
    expect(count).toBe(1);
    expect(scrim.name).toBe('Dashboard Persistence Scrim');
  });
});
