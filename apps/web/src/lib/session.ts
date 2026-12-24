import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { prisma } from '@infa-qt/db';
import { getBotOwnerIdSet } from './env';

export const SESSION_COOKIE_NAME = 'infa_qt_session';
export const OAUTH_STATE_COOKIE_NAME = 'infa_qt_oauth_state';

export interface SessionGuild {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  permissions: string;
}

export interface DashboardSession {
  user: {
    id: string;
    username: string;
    globalName: string | null;
    avatarUrl: string | null;
  };
  guilds: SessionGuild[];
  exp: number;
}

const ADMIN_BIT = 0x8n;
const MANAGE_GUILD_BIT = 0x20n;

export function hasManageGuildPerm(permissionsStr: string, isOwner: boolean): boolean {
  if (isOwner) return true;
  try {
    const bits = BigInt(permissionsStr);
    return (bits & ADMIN_BIT) === ADMIN_BIT || (bits & MANAGE_GUILD_BIT) === MANAGE_GUILD_BIT;
  } catch {
    return false;
  }
}

export function signSessionToken(payload: DashboardSession, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string, secret: string): DashboardSession | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac('sha256', secret).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as DashboardSession;
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function getSessionFromCookies(): Promise<DashboardSession | null> {
  const secret = process.env.SESSION_SECRET?.replace(/[\r\n\t]+/g, '').trim();
  if (!secret || secret.length < 32) return null;

  const store = await cookies();
  const token = store.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  return verifySessionToken(token, secret);
}

export class ApiAuthError extends Error {
  constructor(
    public readonly status: 401 | 403 | 404,
    message: string
  ) {
    super(message);
  }
}

export async function authorizeGuildAccess(
  session: DashboardSession | null,
  guildId: string
): Promise<{ session: DashboardSession; role: 'BOT_OWNER' | 'GUILD_OWNER' | 'ADMIN' }> {
  if (!session) {
    throw new ApiAuthError(401, 'Authentication required. Please sign in with Discord.');
  }

  const guildExists = await prisma.guild.findUnique({ where: { id: guildId } });
  if (!guildExists) {
    throw new ApiAuthError(404, 'Discord server not registered with INFA QT.');
  }

  const botOwners = getBotOwnerIdSet();
  if (botOwners.has(session.user.id)) {
    return { session, role: 'BOT_OWNER' };
  }

  const membership = session.guilds.find((g) => g.id === guildId);
  if (!membership || !hasManageGuildPerm(membership.permissions, membership.owner)) {
    throw new ApiAuthError(
      403,
      'You must have Discord Administrator or Manage Server permissions for this server.'
    );
  }

  return { session, role: membership.owner ? 'GUILD_OWNER' : 'ADMIN' };
}
