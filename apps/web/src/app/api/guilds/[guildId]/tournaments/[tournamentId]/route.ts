import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const PatchTournamentSchema = z.object({
  status: z.enum(['DRAFT', 'OPEN', 'CLOSED', 'ONGOING', 'COMPLETED', 'CANCELLED']),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ guildId: string; tournamentId: string }> }
) {
  const { guildId, tournamentId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const body = await req.json();
    const parsed = PatchTournamentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid tournament status.' }, { status: 400 });
    }

    const existing = await prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!existing || existing.guildId !== guildId) {
      return NextResponse.json({ error: 'Tournament not found.' }, { status: 404 });
    }

    const updated = await prisma.tournament.update({
      where: { id: tournamentId },
      data: { status: parsed.data.status },
    });

    await prisma.auditLog.create({
      data: {
        guildId,
        actorId: session.user.id,
        action: `DASHBOARD_TOURNAMENT_STATUS_${parsed.data.status}`,
        module: 'tournaments',
        targetId: tournamentId,
      },
    });

    return NextResponse.json({ tournament: updated });
  });
}
