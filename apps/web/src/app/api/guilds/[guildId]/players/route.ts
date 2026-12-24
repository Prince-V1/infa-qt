import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const VerifyPlayerSchema = z.object({
  profileId: z.string().min(1),
  verified: z.boolean(),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const players = await prisma.playerProfile.findMany({
      where: { guildId },
      orderBy: [{ totalPoints: 'desc' }, { totalFinishes: 'desc' }],
      include: { user: { select: { username: true, globalName: true, avatarUrl: true } } },
    });
    return NextResponse.json({ players });
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const body = await req.json();
    const parsed = VerifyPlayerSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid player verification payload.' }, { status: 400 });
    }

    const existing = await prisma.playerProfile.findUnique({ where: { id: parsed.data.profileId } });
    if (!existing || existing.guildId !== guildId) {
      return NextResponse.json({ error: 'Player profile not found.' }, { status: 404 });
    }

    const updated = await prisma.playerProfile.update({
      where: { id: existing.id },
      data: {
        verified: parsed.data.verified,
        verifiedBy: parsed.data.verified ? session.user.id : null,
        verifiedAt: parsed.data.verified ? new Date() : null,
      },
    });

    await prisma.auditLog.create({
      data: {
        guildId,
        actorId: session.user.id,
        action: parsed.data.verified ? 'DASHBOARD_PLAYER_VERIFIED' : 'DASHBOARD_PLAYER_UNVERIFIED',
        module: 'players',
        targetId: existing.id,
      },
    });

    return NextResponse.json({ player: updated });
  });
}
