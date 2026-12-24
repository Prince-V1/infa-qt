import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const VerifyTeamSchema = z.object({
  teamId: z.string().min(1),
  verified: z.boolean(),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const teams = await prisma.team.findMany({
      where: { guildId },
      orderBy: [{ totalPoints: 'desc' }, { createdAt: 'desc' }],
      include: { roster: true },
    });
    return NextResponse.json({ teams });
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const body = await req.json();
    const parsed = VerifyTeamSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid team verification payload.' }, { status: 400 });
    }

    const existing = await prisma.team.findUnique({ where: { id: parsed.data.teamId } });
    if (!existing || existing.guildId !== guildId) {
      return NextResponse.json({ error: 'Team not found.' }, { status: 404 });
    }

    const updated = await prisma.team.update({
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
        action: parsed.data.verified ? 'DASHBOARD_TEAM_VERIFIED' : 'DASHBOARD_TEAM_UNVERIFIED',
        module: 'teams',
        targetId: existing.id,
      },
    });

    return NextResponse.json({ team: updated });
  });
}
