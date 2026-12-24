import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const PatchScrimSchema = z.object({
  status: z.enum(['DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED']),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ guildId: string; scrimId: string }> }
) {
  const { guildId, scrimId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const body = await req.json();
    const parsed = PatchScrimSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid status value.' }, { status: 400 });
    }

    const existing = await prisma.scrim.findUnique({ where: { id: scrimId } });
    if (!existing || existing.guildId !== guildId) {
      return NextResponse.json({ error: 'Scrim not found.' }, { status: 404 });
    }

    const updated = await prisma.scrim.update({
      where: { id: scrimId },
      data: { status: parsed.data.status },
    });

    await prisma.auditLog.create({
      data: {
        guildId,
        actorId: session.user.id,
        action: `DASHBOARD_SCRIM_STATUS_${parsed.data.status}`,
        module: 'scrims',
        targetId: scrimId,
      },
    });

    return NextResponse.json({ scrim: updated });
  });
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string; scrimId: string }> }
) {
  const { guildId, scrimId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const existing = await prisma.scrim.findUnique({ where: { id: scrimId } });
    if (!existing || existing.guildId !== guildId) {
      return NextResponse.json({ error: 'Scrim not found.' }, { status: 404 });
    }

    await prisma.scrim.delete({ where: { id: scrimId } });
    await prisma.auditLog.create({
      data: {
        guildId,
        actorId: session.user.id,
        action: 'DASHBOARD_SCRIM_DELETED',
        module: 'scrims',
        targetId: scrimId,
        metadata: { name: existing.name },
      },
    });

    return NextResponse.json({ ok: true });
  });
}
