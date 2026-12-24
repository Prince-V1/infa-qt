import { NextRequest, NextResponse } from 'next/server';
import { prisma, type Prisma } from '@infa-qt/db';
import { BGMI_OFFICIAL_10PT_PRESET, BUILTIN_SCORING_PRESETS } from '@infa-qt/shared';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const CreateTournamentBodySchema = z.object({
  name: z.string().trim().min(3).max(100),
  maxTeams: z.coerce.number().int().min(2).max(512),
  groupCount: z.coerce.number().int().min(1).max(32).default(1),
  presetKey: z.enum(['bgmi_10pt', 'bgmi_15pt']).default('bgmi_10pt'),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const tournaments = await prisma.tournament.findMany({
      where: { guildId },
      orderBy: { createdAt: 'desc' },
      include: {
        groups: { orderBy: { groupNumber: 'asc' } },
        _count: { select: { teams: true, matches: true } },
      },
    });
    return NextResponse.json({ tournaments });
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const body = await req.json();
    const parsed = CreateTournamentBodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues.map((i) => i.message).join('; ') },
        { status: 400 }
      );
    }

    const input = parsed.data;
    const rules = BUILTIN_SCORING_PRESETS[input.presetKey] ?? BGMI_OFFICIAL_10PT_PRESET;
    const perGroupMax = Math.ceil(input.maxTeams / input.groupCount);

    const tournament = await prisma.$transaction(async (tx) => {
      const created = await tx.tournament.create({
        data: {
          guildId,
          name: input.name,
          maxTeams: input.maxTeams,
          groupCount: input.groupCount,
          customScoringRules: rules as unknown as Prisma.InputJsonValue,
          status: 'OPEN',
          createdBy: session.user.id,
        },
      });

      const groups: Prisma.TournamentGroupCreateManyInput[] = [];
      for (let g = 1; g <= input.groupCount; g++) {
        groups.push({
          tournamentId: created.id,
          name: `Group ${String.fromCharCode(64 + ((g - 1) % 26) + 1)}${g > 26 ? g : ''}`,
          groupNumber: g,
          maxTeams: perGroupMax,
        });
      }
      await tx.tournamentGroup.createMany({ data: groups });

      await tx.auditLog.create({
        data: {
          guildId,
          actorId: session.user.id,
          action: 'DASHBOARD_TOURNAMENT_CREATED',
          module: 'tournaments',
          targetId: created.id,
          metadata: { name: created.name, maxTeams: created.maxTeams },
        },
      });

      return created;
    });

    return NextResponse.json({ tournament }, { status: 201 });
  });
}
