import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { withGuildAuth } from '@/lib/apiHandler';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const tables = await prisma.pointsTable.findMany({
      where: { guildId },
      orderBy: { createdAt: 'desc' },
      include: {
        entries: {
          orderBy: { rank: 'asc' },
        },
      },
    });
    return NextResponse.json({ tables });
  });
}
