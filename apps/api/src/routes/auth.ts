import { randomBytes } from 'node:crypto';
import { Router, type Response } from 'express';
import type { PrismaClient } from '@infa-qt/db';
import type { ApiEnv } from '../config/env.js';
import { getOwnerIdSet } from '../config/env.js';
import {
  extractSession,
  hasManageGuildPerm,
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  signSessionToken,
  type SessionGuild,
} from '../lib/session.js';

function getCookieOptions(env: ApiEnv, maxAgeMs: number) {
  const isProd = env.NODE_ENV === 'production';
  const sameSite = env.COOKIE_SAME_SITE ?? (isProd ? 'none' : 'lax');
  return {
    httpOnly: true,
    secure: isProd || sameSite === 'none',
    sameSite,
    path: '/',
    maxAge: maxAgeMs,
  };
}

function redirectToDashboard(res: Response, env: ApiEnv, path: string): void {
  const target = `${env.DASHBOARD_URL.replace(/\/$/, '')}${path}`;
  res.redirect(302, target);
}

export function createAuthRouter(env: ApiEnv, db: PrismaClient): Router {
  const router = Router();
  const ownerIds = getOwnerIdSet(env);

  router.get('/login', (_req, res) => {
    const state = randomBytes(16).toString('hex');
    res.cookie(OAUTH_STATE_COOKIE_NAME, state, getCookieOptions(env, 10 * 60_000));

    const params = new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      redirect_uri: env.DISCORD_REDIRECT_URI,
      response_type: 'code',
      scope: 'identify guilds',
      state,
    });
    res.redirect(302, `https://discord.com/api/oauth2/authorize?${params.toString()}`);
  });

  router.get('/callback', async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const storedState = (req.cookies as Record<string, string | undefined> | undefined)?.[
      OAUTH_STATE_COOKIE_NAME
    ];

    res.clearCookie(OAUTH_STATE_COOKIE_NAME, { ...getCookieOptions(env, 0), maxAge: undefined });

    if (!code || !state || !storedState || state !== storedState) {
      redirectToDashboard(res, env, '/?error=oauth_state_invalid');
      return;
    }

    try {
      const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: env.DISCORD_CLIENT_ID,
          client_secret: env.DISCORD_CLIENT_SECRET,
          grant_type: 'authorization_code',
          code,
          redirect_uri: env.DISCORD_REDIRECT_URI,
        }),
      });
      if (!tokenRes.ok) {
        redirectToDashboard(res, env, '/?error=oauth_token_failed');
        return;
      }

      const tokenData = (await tokenRes.json()) as { access_token: string };
      const [userRes, guildsRes] = await Promise.all([
        fetch('https://discord.com/api/users/@me', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        }),
        fetch('https://discord.com/api/users/@me/guilds', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        }),
      ]);
      if (!userRes.ok || !guildsRes.ok) {
        redirectToDashboard(res, env, '/?error=oauth_profile_failed');
        return;
      }

      const user = (await userRes.json()) as {
        id: string;
        username: string;
        global_name: string | null;
        avatar: string | null;
      };
      const guilds = (await guildsRes.json()) as SessionGuild[];
      const avatarUrl = user.avatar
        ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png`
        : null;

      await db.user
        .upsert({
          where: { id: user.id },
          update: { username: user.username, globalName: user.global_name, avatarUrl },
          create: { id: user.id, username: user.username, globalName: user.global_name, avatarUrl },
        })
        .catch(() => undefined);

      const sessionToken = signSessionToken(
        {
          user: { id: user.id, username: user.username, globalName: user.global_name, avatarUrl },
          guilds: guilds.map((g) => ({
            id: g.id,
            name: g.name,
            icon: g.icon,
            owner: g.owner,
            permissions: g.permissions,
          })),
          exp: Date.now() + 7 * 24 * 60 * 60_000,
        },
        env.SESSION_SECRET
      );

      res.cookie(SESSION_COOKIE_NAME, sessionToken, getCookieOptions(env, 7 * 24 * 60 * 60_000));
      redirectToDashboard(res, env, '/dashboard');
    } catch {
      redirectToDashboard(res, env, '/?error=oauth_exchange_error');
    }
  });

  router.get('/session', async (req, res) => {
    const session = extractSession(req, env.SESSION_SECRET);
    if (!session) {
      res.json({ authenticated: false, user: null, guilds: [] });
      return;
    }

    const isOwner = ownerIds.has(session.user.id);
    const allowedGuildIds = isOwner
      ? undefined
      : session.guilds
          .filter((g) => hasManageGuildPerm(g.permissions, g.owner))
          .map((g) => g.id);

    const guilds = await db.guild.findMany({
      where: {
        active: true,
        ...(allowedGuildIds ? { id: { in: allowedGuildIds } } : {}),
      },
      select: { id: true, name: true, iconUrl: true, timezone: true, prefix: true },
      orderBy: { name: 'asc' },
    });

    res.json({
      authenticated: true,
      user: session.user,
      isBotOwner: isOwner,
      guilds,
    });
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE_NAME, { ...getCookieOptions(env, 0), maxAge: undefined });
    res.json({ ok: true });
  });

  return router;
}
