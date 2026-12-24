import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import { createApiApp } from '../src/app.js';
import type { ApiEnv } from '../src/config/env.js';
import { SESSION_COOKIE_NAME, signSessionToken } from '../src/lib/session.js';

describe('Express Backend API (Render Cloud Service)', () => {
  let ctx: TestDbContext;
  let apiServer: Server;
  let apiBaseUrl: string;
  let mockBotServer: Server;
  let mockBotUrl: string;
  let botRefreshCalls = 0;

  const secret = 'test_session_secret_at_least_32_characters_long_abc123';
  const internalSecret = 'internal_bot_secret_1234567890';
  const guildId = '800000000000000001';
  const ownerId = '800000000000000099';
  const memberId = '800000000000000002';

  beforeAll(async () => {
    ctx = await createTestDatabase();
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA Render Guild');

    // Mock independent Discord bot health & internal bridge server
    mockBotServer = createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', ready: true, pingMs: 42, guilds: 3, commands: 34, uptimeSec: 120 }));
        return;
      }
      if (req.url === '/internal/refresh-slotlist' && req.method === 'POST') {
        if (req.headers['x-infa-internal-secret'] !== internalSecret) {
          res.writeHead(401).end();
          return;
        }
        botRefreshCalls++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => mockBotServer.listen(0, '127.0.0.1', r));
    const botAddr = mockBotServer.address() as { port: number };
    mockBotUrl = `http://127.0.0.1:${botAddr.port}`;

    const env: ApiEnv = {
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      PORT: 0,
      DATABASE_URL: ctx.databaseUrl,
      DISCORD_CLIENT_ID: '123456789012345678',
      DISCORD_CLIENT_SECRET: 'test-client-secret',
      DISCORD_REDIRECT_URI: 'https://infa-qt.vercel.app/api/auth/callback',
      DASHBOARD_URL: 'https://infa-qt.vercel.app',
      ALLOWED_ORIGINS: 'https://infa-qt.vercel.app',
      SESSION_SECRET: secret,
      OWNER_ID: ownerId,
      BOT_OWNER_IDS: '',
      BOT_INTERNAL_URL: mockBotUrl,
      INTERNAL_API_SECRET: internalSecret,
    };

    const { app } = createApiApp(env, ctx.prisma);
    apiServer = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => apiServer.once('listening', r));
    const apiAddr = apiServer.address() as { port: number };
    apiBaseUrl = `http://127.0.0.1:${apiAddr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => apiServer.close(() => r()));
    await new Promise<void>((r) => mockBotServer.close(() => r()));
    await ctx?.cleanup();
  });

  it('exposes /health with live PostgreSQL and Discord bot bridge status', async () => {
    const res = await fetch(`${apiBaseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      database: { status: string };
      bot: { status: string; pingMs: number; guilds: number };
    };
    expect(body.status).toBe('ok');
    expect(body.database.status).toBe('connected');
    expect(body.bot.status).toBe('connected');
    expect(body.bot.pingMs).toBe(42);
    expect(body.bot.guilds).toBe(3);
  });

  it('enforces production CORS allowlist and rejects unauthorized guild requests', async () => {
    const badCors = await fetch(`${apiBaseUrl}/api/health`, {
      headers: { Origin: 'https://evil-attacker.example' },
    });
    expect(badCors.status).toBe(403);

    const unauth = await fetch(`${apiBaseUrl}/api/guilds/${guildId}/overview`);
    expect(unauth.status).toBe(401);
  });

  it('authorizes OWNER_ID session, blocks ordinary member, and notifies bot on slot mutations', async () => {
    const memberToken = signSessionToken(
      {
        user: { id: memberId, username: 'Member', globalName: null, avatarUrl: null },
        guilds: [{ id: guildId, name: 'INFA', icon: null, owner: false, permissions: '0' }],
        exp: Date.now() + 60_000,
      },
      secret
    );
    const denied = await fetch(`${apiBaseUrl}/api/guilds/${guildId}/overview`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${memberToken}` },
    });
    expect(denied.status).toBe(403);

    const ownerToken = signSessionToken(
      {
        user: { id: ownerId, username: 'Owner', globalName: 'Owner', avatarUrl: null },
        guilds: [],
        exp: Date.now() + 60_000,
      },
      secret
    );
    const overviewRes = await fetch(`${apiBaseUrl}/api/guilds/${guildId}/overview`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as { botStatus: { status: string } };
    expect(overview.botStatus.status).toBe('connected');

    // Create a scrim with 2 slots and trigger a slot action -> verifies API -> Bot bridge notification
    const scrim = await ctx.prisma.scrim.create({
      data: {
        guildId,
        name: 'Render Sync Scrim',
        scheduledAt: new Date(Date.now() + 3600_000),
        regClosesAt: new Date(Date.now() + 1800_000),
        maxSlots: 2,
        registrationChannelId: '111111111111111111',
        slotlistChannelId: '222222222222222222',
        createdBy: ownerId,
        slots: { create: [{ slotNumber: 1 }, { slotNumber: 2 }] },
      },
    });

    const assignRes = await fetch(`${apiBaseUrl}/api/guilds/${guildId}/slots/${scrim.id}/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        type: 'ASSIGN',
        slotNumber: 1,
        teamName: 'Cloud Alpha',
        iglDiscordId: '999999999999999991',
      }),
    });
    expect(assignRes.status).toBe(200);
    // Allow async fire-and-forget bridge request to land
    await new Promise((r) => setTimeout(r, 150));
    expect(botRefreshCalls).toBe(1);
  });
});
