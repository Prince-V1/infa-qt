import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { withGuildAuth } from '@/lib/apiHandler';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string; scrimId: string }> }
) {
  const { guildId, scrimId } = await context.params;
  return withGuildAuth(guildId, async () => {
    // Release any expired reservations for this scrim
    const now = new Date();
    const expired = await prisma.slotReservation.findMany({
      where: { scrimId, expiresAt: { not: null, lte: now } },
    });
    for (const res of expired) {
      await prisma.$transaction(async (tx) => {
        const slot = await tx.scrimSlot.findUnique({
          where: { scrimId_slotNumber: { scrimId, slotNumber: res.slotNumber } },
        });
        await tx.slotReservation.delete({ where: { id: res.id } }).catch(() => undefined);
        if (slot && slot.status === 'RESERVED' && !slot.registrationId) {
          await tx.scrimSlot.update({
            where: { id: slot.id },
            data: { status: slot.isLocked ? 'LOCKED' : 'AVAILABLE', isReserved: false, reservedLabel: null },
          });
          await tx.slotAuditLog.create({
            data: {
              guildId,
              scrimId,
              slotNumber: res.slotNumber,
              action: 'RESERVATION_RELEASED',
              actorId: 'SYSTEM',
              teamName: res.teamName,
            },
          });
        }
      });
    }

    const scrim = await prisma.scrim.findFirst({
      where: { id: scrimId, guildId },
      include: {
        slots: { orderBy: { slotNumber: 'asc' }, include: { registration: true } },
        reservations: { orderBy: { slotNumber: 'asc' } },
        waitlist: { orderBy: [{ priority: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }] },
        auditLogs: { orderBy: { createdAt: 'desc' }, take: 50 },
      },
    });

    if (!scrim) {
      return NextResponse.json({ error: 'Event slot list not found.' }, { status: 404 });
    }

    const counts = {
      total: scrim.slots.length,
      confirmed: scrim.slots.filter((s) => s.status === 'CONFIRMED').length,
      reserved: scrim.slots.filter((s) => s.status === 'RESERVED').length,
      locked: scrim.slots.filter((s) => s.isLocked || s.status === 'LOCKED').length,
      available: scrim.slots.filter((s) => s.status === 'AVAILABLE' && !s.isLocked).length,
      waitlisted: scrim.waitlist.length,
    };

    return NextResponse.json({
      scrim,
      slots: scrim.slots,
      reservations: scrim.reservations,
      waitlist: scrim.waitlist,
      auditLogs: scrim.auditLogs,
      counts,
    });
  });
}
