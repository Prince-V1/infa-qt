import { NextRequest, NextResponse } from 'next/server';
import { prisma, type Prisma } from '@infa-qt/db';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const ResolveReportSchema = z.object({
  reportId: z.string().min(1),
  status: z.enum(['INVESTIGATING', 'RESOLVED', 'DISMISSED']),
  resolutionNote: z.string().trim().min(2).max(500),
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const status = req.nextUrl.searchParams.get('status') as
      | 'OPEN'
      | 'INVESTIGATING'
      | 'RESOLVED'
      | 'DISMISSED'
      | null;

    const reports = await prisma.report.findMany({
      where: {
        guildId,
        ...(status ? { status } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return NextResponse.json({ reports });
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const body = await req.json();
    const parsed = ResolveReportSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid report update payload.' }, { status: 400 });
    }

    const existing = await prisma.report.findUnique({ where: { id: parsed.data.reportId } });
    if (!existing || existing.guildId !== guildId) {
      return NextResponse.json({ error: 'Report not found.' }, { status: 404 });
    }

    const currentHistory = Array.isArray(existing.history) ? existing.history : [];
    const nextHistory = [
      ...currentHistory,
      {
        at: new Date().toISOString(),
        actorId: session.user.id,
        action: `STATUS_${parsed.data.status}`,
        note: parsed.data.resolutionNote,
      },
    ];

    const updated = await prisma.report.update({
      where: { id: existing.id },
      data: {
        status: parsed.data.status,
        assignedModId: session.user.id,
        resolutionNote: parsed.data.resolutionNote,
        history: nextHistory as unknown as Prisma.InputJsonValue,
      },
    });

    await prisma.auditLog.create({
      data: {
        guildId,
        actorId: session.user.id,
        action: `DASHBOARD_REPORT_${parsed.data.status}`,
        module: 'reports',
        targetId: existing.id,
        metadata: { reportCode: existing.reportCode },
      },
    });

    return NextResponse.json({ report: updated });
  });
}
