import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { withGuildAuth } from '@/lib/apiHandler';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const [
      guild,
      openScrims,
      totalScrims,
      totalRegistrations,
      totalTournaments,
      totalTeams,
      verifiedTeams,
      totalPlayers,
      openReports,
      resolvedReports,
      pendingVerifications,
      recentScrims,
      recentLogs,
      scrimCapacityRows,
    ] = await Promise.all([
      prisma.guild.findUnique({ where: { id: guildId }, include: { settings: true } }),
      prisma.scrim.count({ where: { guildId, status: 'OPEN' } }),
      prisma.scrim.count({ where: { guildId } }),
      prisma.scrimRegistration.count({ where: { guildId, status: 'CONFIRMED' } }),
      prisma.tournament.count({ where: { guildId } }),
      prisma.team.count({ where: { guildId } }),
      prisma.team.count({ where: { guildId, verified: true } }),
      prisma.playerProfile.count({ where: { guildId } }),
      prisma.report.count({ where: { guildId, status: { in: ['OPEN', 'INVESTIGATING'] } } }),
      prisma.report.count({ where: { guildId, status: 'RESOLVED' } }),
      prisma.screenshotVerification.count({ where: { guildId, status: 'PENDING_REVIEW' } }),
      prisma.scrim.findMany({
        where: { guildId },
        orderBy: { scheduledAt: 'desc' },
        take: 5,
        include: {
          _count: { select: { registrations: { where: { status: 'CONFIRMED' } } } },
        },
      }),
      prisma.auditLog.findMany({
        where: { guildId },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      prisma.scrim.findMany({
        where: { guildId },
        select: {
          maxSlots: true,
          _count: { select: { registrations: { where: { status: 'CONFIRMED' } } } },
        },
      }),
    ]);

    const totalCapacity = scrimCapacityRows.reduce((acc, s) => acc + s.maxSlots, 0);
    const totalFilled = scrimCapacityRows.reduce((acc, s) => acc + s._count.registrations, 0);
    const avgFillRate = totalCapacity > 0 ? Math.round((totalFilled / totalCapacity) * 100) : 0;

    return NextResponse.json({
      guild,
      metrics: {
        openScrims,
        totalScrims,
        totalRegistrations,
        totalTournaments,
        totalTeams,
        verifiedTeams,
        totalPlayers,
        openReports,
        resolvedReports,
        pendingVerifications,
        avgFillRate,
      },
      recentScrims,
      recentLogs,
    });
  });
}
