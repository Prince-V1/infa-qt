import { NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { getBotOwnerIdSet } from '@/lib/env';
import { getSessionFromCookies, hasManageGuildPerm } from '@/lib/session';

export async function GET() {
  const session = await getSessionFromCookies();
  if (!session) {
    return NextResponse.json({ authenticated: false, user: null, guilds: [] });
  }

  const botOwners = getBotOwnerIdSet();
  const isOwner = botOwners.has(session.user.id);

  const manageableIds = isOwner
    ? undefined
    : session.guilds
        .filter((g) => hasManageGuildPerm(g.permissions, g.owner))
        .map((g) => g.id);

  const dbGuilds = await prisma.guild.findMany({
    where: {
      active: true,
      ...(manageableIds ? { id: { in: manageableIds } } : {}),
    },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, iconUrl: true, timezone: true, prefix: true },
  });

  return NextResponse.json({
    authenticated: true,
    user: session.user,
    guilds: dbGuilds,
  });
}
