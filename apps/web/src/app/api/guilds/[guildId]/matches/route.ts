import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const CreateMatchSchema = z.object({
  tournamentId: z.string().min(1),
  matchNumber: z.number().int().min(1).max(100),
  mapName: z.string().trim().max(60).optional(),
  scheduledAt: z.coerce.date().optional(),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const [matches, tournaments] = await Promise.all([
      prisma.tournamentMatch.findMany({
        where: { tournament: { guildId } },
        include: {
          tournament: { select: { id: true, name: true } },
          group: { select: { id: true, name: true } },
          results: {
            include: { team: { select: { teamName: true } } },
            orderBy: { placement: 'asc' },
          },
        },
        orderBy: [{ scheduledAt: 'desc' }, { matchNumber: 'asc' }],
        take: 100,
      }),
      prisma.tournament.findMany({
        where: { guildId },
        select: { id: true, name: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return NextResponse.json({ matches, tournaments });
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const parsed = CreateMatchSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid match input' }, { status: 400 });
    }
    const tournament = await prisma.tournament.findFirst({
      where: { id: parsed.data.tournamentId, guildId },
    });
    if (!tournament) return NextResponse.json({ error: 'Tournament not found.' }, { status: 404 });

    const match = await prisma.tournamentMatch.create({
      data: {
        tournamentId: tournament.id,
        matchNumber: parsed.data.matchNumber,
        mapName: parsed.data.mapName,
        scheduledAt: parsed.data.scheduledAt,
      },
    });
    return NextResponse.json({ match }, { status: 201 });
  });
}
