import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { withGuildAuth } from '@/lib/apiHandler';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const moduleFilter = req.nextUrl.searchParams.get('module');
    const logs = await prisma.auditLog.findMany({
      where: {
        guildId,
        ...(moduleFilter ? { module: moduleFilter } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return NextResponse.json({ logs });
  });
}
