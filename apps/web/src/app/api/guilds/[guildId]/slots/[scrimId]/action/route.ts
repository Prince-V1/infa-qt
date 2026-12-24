import { NextRequest, NextResponse } from 'next/server';
import { prisma, type Prisma, type ScrimStatus } from '@infa-qt/db';
import { SlotActionSchema } from '@infa-qt/shared';
import { withGuildAuth } from '@/lib/apiHandler';
import { checkApiRateLimit } from '@/lib/rateLimit';

function normTeam(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ guildId: string; scrimId: string }> }
) {
  const { guildId, scrimId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    if (!checkApiRateLimit(`slots:${session.user.id}`, 60, 60_000)) {
      return NextResponse.json({ error: 'Too many slot operations. Slow down slightly.' }, { status: 429 });
    }

    const parsed = SlotActionSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') },
        { status: 400 }
      );
    }
    const action = parsed.data;
    const actorId = session.user.id;

    try {
      const message = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${scrimId} FOR UPDATE`;
        const scrim = await tx.scrim.findFirst({ where: { id: scrimId, guildId } });
        if (!scrim) throw new Error('NOT_FOUND:Event not found.');

        switch (action.type) {
          case 'ASSIGN': {
            const slot = await tx.scrimSlot.findUnique({
              where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } },
            });
            if (!slot) throw new Error(`NOT_FOUND:Slot #${action.slotNumber} does not exist.`);
            if (slot.isLocked) throw new Error(`CONFLICT:Slot #${action.slotNumber} is locked.`);
            const normalized = normTeam(action.teamName);
            const dup = await tx.scrimRegistration.findFirst({
              where: { scrimId, normalizedTeamName: normalized, status: 'CONFIRMED' },
            });
            if (dup) throw new Error(`CONFLICT:"${action.teamName}" is already registered.`);
            if (slot.registrationId) {
              await tx.scrimRegistration.update({
                where: { id: slot.registrationId },
                data: { status: 'CANCELLED', cancelledAt: new Date() },
              });
            }
            const reg = await tx.scrimRegistration.create({
              data: {
                scrimId,
                guildId,
                teamName: action.teamName.trim(),
                normalizedTeamName: normalized,
                iglDiscordId: action.iglDiscordId,
                roster: (action.roster ?? [{ ign: 'Player1' }]) as Prisma.InputJsonValue,
                status: 'CONFIRMED',
                registeredBy: actorId,
              },
            });
            await tx.scrimSlot.update({
              where: { id: slot.id },
              data: { status: 'CONFIRMED', isReserved: false, reservedLabel: null, registrationId: reg.id },
            });
            await tx.slotReservation.deleteMany({ where: { scrimId, slotNumber: action.slotNumber } });
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, slotNumber: action.slotNumber, action: 'ASSIGNED', actorId, teamName: reg.teamName },
            });
            return `Assigned ${reg.teamName} to Slot #${String(action.slotNumber).padStart(2, '0')}.`;
          }

          case 'REMOVE': {
            const slot = await tx.scrimSlot.findUnique({
              where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } },
              include: { registration: true },
            });
            if (!slot) throw new Error('NOT_FOUND:Slot not found.');
            if (slot.isLocked) throw new Error(`CONFLICT:Slot #${action.slotNumber} is locked.`);
            const removed = slot.registration?.teamName ?? slot.reservedLabel ?? 'Team';
            if (slot.registrationId) {
              await tx.scrimRegistration.update({
                where: { id: slot.registrationId },
                data: { status: 'CANCELLED', cancelledAt: new Date() },
              });
            }
            await tx.scrimSlot.update({
              where: { id: slot.id },
              data: { status: 'AVAILABLE', isReserved: false, reservedLabel: null, registrationId: null },
            });
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, slotNumber: action.slotNumber, action: 'REMOVED', actorId, teamName: removed },
            });
            if (action.autoPromote) {
              const next = await tx.slotWaitlist.findFirst({
                where: { scrimId },
                orderBy: [{ priority: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }],
              });
              if (next) {
                const reg = await tx.scrimRegistration.create({
                  data: {
                    scrimId,
                    guildId,
                    teamName: next.teamName,
                    normalizedTeamName: next.normalizedTeamName,
                    iglDiscordId: next.iglDiscordId,
                    roster: next.roster as Prisma.InputJsonValue,
                    status: 'CONFIRMED',
                    registeredBy: actorId,
                  },
                });
                await tx.scrimSlot.update({ where: { id: slot.id }, data: { status: 'CONFIRMED', registrationId: reg.id } });
                await tx.slotWaitlist.delete({ where: { id: next.id } });
                await tx.slotAuditLog.create({
                  data: {
                    guildId,
                    scrimId,
                    slotNumber: action.slotNumber,
                    action: 'WAITLIST_PROMOTED',
                    actorId,
                    teamName: next.teamName,
                    details: { automatic: true },
                  },
                });
                return `Removed ${removed} and auto-promoted ${next.teamName}.`;
              }
            }
            return `Removed ${removed} from Slot #${String(action.slotNumber).padStart(2, '0')}.`;
          }

          case 'MOVE':
          case 'SWAP': {
            const slotA = action.type === 'MOVE' ? action.fromSlot : action.slotA;
            const slotB = action.type === 'MOVE' ? action.toSlot : action.slotB;
            if (slotA === slotB) return 'Slots unchanged.';
            const [a, b] = await Promise.all([
              tx.scrimSlot.findUnique({ where: { scrimId_slotNumber: { scrimId, slotNumber: slotA } }, include: { registration: true } }),
              tx.scrimSlot.findUnique({ where: { scrimId_slotNumber: { scrimId, slotNumber: slotB } }, include: { registration: true } }),
            ]);
            if (!a || !b) throw new Error('NOT_FOUND:One or both slots not found.');
            if (a.isLocked || b.isLocked) throw new Error('CONFLICT:Unlock locked slots before moving or swapping.');

            await tx.scrimSlot.update({ where: { id: a.id }, data: { registrationId: null } });
            await tx.scrimSlot.update({
              where: { id: b.id },
              data: { status: a.status, isReserved: a.isReserved, reservedLabel: a.reservedLabel, registrationId: a.registrationId },
            });
            await tx.scrimSlot.update({
              where: { id: a.id },
              data: { status: b.status, isReserved: b.isReserved, reservedLabel: b.reservedLabel, registrationId: b.registrationId },
            });
            await tx.slotAuditLog.create({
              data: {
                guildId,
                scrimId,
                slotNumber: slotA,
                action: action.type === 'MOVE' ? 'MOVED' : 'SWAPPED',
                actorId,
                teamName: a.registration?.teamName ?? b.registration?.teamName ?? null,
                details: { fromSlot: slotA, toSlot: slotB },
              },
            });
            return `Swapped Slot #${String(slotA).padStart(2, '0')} ↔ Slot #${String(slotB).padStart(2, '0')}.`;
          }

          case 'LOCK':
          case 'UNLOCK': {
            const locked = action.type === 'LOCK';
            const slot = await tx.scrimSlot.findUnique({
              where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } },
            });
            if (!slot) throw new Error('NOT_FOUND:Slot not found.');
            const nextStatus = locked
              ? slot.registrationId
                ? slot.status
                : 'LOCKED'
              : slot.registrationId
                ? 'CONFIRMED'
                : slot.isReserved
                  ? 'RESERVED'
                  : 'AVAILABLE';
            await tx.scrimSlot.update({
              where: { id: slot.id },
              data: { isLocked: locked, lockedBy: locked ? actorId : null, lockedAt: locked ? new Date() : null, status: nextStatus },
            });
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, slotNumber: action.slotNumber, action: locked ? 'LOCKED' : 'UNLOCKED', actorId },
            });
            return `Slot #${String(action.slotNumber).padStart(2, '0')} ${locked ? 'locked' : 'unlocked'}.`;
          }

          case 'RESERVE': {
            const slot = await tx.scrimSlot.findUnique({
              where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } },
            });
            if (!slot) throw new Error('NOT_FOUND:Slot not found.');
            if (slot.isLocked) throw new Error('CONFLICT:Slot is locked.');
            if (slot.registrationId) throw new Error('CONFLICT:Slot is currently occupied.');
            const expiresAt = action.expiresInMinutes
              ? new Date(Date.now() + action.expiresInMinutes * 60_000)
              : null;
            await tx.scrimSlot.update({
              where: { id: slot.id },
              data: { status: 'RESERVED', isReserved: true, reservedLabel: action.label.trim() },
            });
            await tx.slotReservation.upsert({
              where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } },
              update: {
                teamName: action.label.trim(),
                reservedForDiscordId: action.reservedForDiscordId ?? null,
                reservedBy: actorId,
                expiresAt,
              },
              create: {
                scrimId,
                slotNumber: action.slotNumber,
                teamName: action.label.trim(),
                reservedForDiscordId: action.reservedForDiscordId ?? null,
                reservedBy: actorId,
                expiresAt,
              },
            });
            await tx.slotAuditLog.create({
              data: {
                guildId,
                scrimId,
                slotNumber: action.slotNumber,
                action: 'RESERVED',
                actorId,
                teamName: action.label.trim(),
                details: { expiresAt: expiresAt?.toISOString() ?? null },
              },
            });
            return `Reserved Slot #${String(action.slotNumber).padStart(2, '0')} for ${action.label}.`;
          }

          case 'RELEASE': {
            const slot = await tx.scrimSlot.findUnique({
              where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } },
            });
            if (!slot) throw new Error('NOT_FOUND:Slot not found.');
            await tx.slotReservation.deleteMany({ where: { scrimId, slotNumber: action.slotNumber } });
            if (!slot.registrationId) {
              await tx.scrimSlot.update({
                where: { id: slot.id },
                data: { status: slot.isLocked ? 'LOCKED' : 'AVAILABLE', isReserved: false, reservedLabel: null },
              });
            }
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, slotNumber: action.slotNumber, action: 'RESERVATION_RELEASED', actorId },
            });
            return `Released reservation on Slot #${String(action.slotNumber).padStart(2, '0')}.`;
          }

          case 'STATUS': {
            await tx.scrim.update({ where: { id: scrimId }, data: { status: action.status as ScrimStatus } });
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, action: 'STATUS_CHANGED', actorId, details: { from: scrim.status, to: action.status } },
            });
            return `Registration status set to ${action.status}.`;
          }

          case 'WAITLIST_ADD': {
            const normalized = normTeam(action.teamName);
            const exists = await tx.slotWaitlist.findUnique({
              where: { scrimId_normalizedTeamName: { scrimId, normalizedTeamName: normalized } },
            });
            if (exists) throw new Error(`CONFLICT:"${action.teamName}" is already waitlisted.`);
            const count = await tx.slotWaitlist.count({ where: { scrimId } });
            await tx.slotWaitlist.create({
              data: {
                scrimId,
                guildId,
                teamName: action.teamName.trim(),
                normalizedTeamName: normalized,
                iglDiscordId: action.iglDiscordId,
                priority: action.priority,
                position: count + 1,
                roster: (action.roster ?? [{ ign: 'Player1' }]) as Prisma.InputJsonValue,
              },
            });
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, action: 'WAITLIST_ADDED', actorId, teamName: action.teamName.trim() },
            });
            return `Added ${action.teamName} to waitlist (#${count + 1}).`;
          }

          case 'WAITLIST_PROMOTE': {
            const entry = await tx.slotWaitlist.findFirst({ where: { id: action.waitlistId, scrimId } });
            if (!entry) throw new Error('NOT_FOUND:Waitlist entry not found.');
            const target = action.slotNumber
              ? await tx.scrimSlot.findUnique({ where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } } })
              : await tx.scrimSlot.findFirst({ where: { scrimId, status: 'AVAILABLE', isLocked: false }, orderBy: { slotNumber: 'asc' } });
            if (!target || target.isLocked || target.registrationId) {
              throw new Error('CONFLICT:No available unlocked slot for promotion.');
            }
            const reg = await tx.scrimRegistration.create({
              data: {
                scrimId,
                guildId,
                teamName: entry.teamName,
                normalizedTeamName: entry.normalizedTeamName,
                iglDiscordId: entry.iglDiscordId,
                roster: entry.roster as Prisma.InputJsonValue,
                status: 'CONFIRMED',
                registeredBy: actorId,
              },
            });
            await tx.scrimSlot.update({
              where: { id: target.id },
              data: { status: 'CONFIRMED', isReserved: false, reservedLabel: null, registrationId: reg.id },
            });
            await tx.slotWaitlist.delete({ where: { id: entry.id } });
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, slotNumber: target.slotNumber, action: 'WAITLIST_PROMOTED', actorId, teamName: entry.teamName },
            });
            return `Promoted ${entry.teamName} to Slot #${String(target.slotNumber).padStart(2, '0')}.`;
          }

          case 'WAITLIST_REMOVE': {
            const entry = await tx.slotWaitlist.findFirst({ where: { id: action.waitlistId, scrimId } });
            if (!entry) throw new Error('NOT_FOUND:Waitlist entry not found.');
            await tx.slotWaitlist.delete({ where: { id: entry.id } });
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, action: 'WAITLIST_REMOVED', actorId, teamName: entry.teamName },
            });
            return `Removed ${entry.teamName} from waitlist.`;
          }

          case 'UPDATE_TEAM': {
            const slot = await tx.scrimSlot.findUnique({
              where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } },
              include: { registration: true },
            });
            if (!slot?.registrationId) throw new Error('NOT_FOUND:No team assigned to that slot.');
            await tx.scrimRegistration.update({
              where: { id: slot.registrationId },
              data: {
                teamName: action.teamName.trim(),
                normalizedTeamName: normTeam(action.teamName),
                ...(action.iglDiscordId ? { iglDiscordId: action.iglDiscordId } : {}),
              },
            });
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, slotNumber: action.slotNumber, action: 'ASSIGNED', actorId, teamName: action.teamName.trim(), details: { updated: true } },
            });
            return `Updated team info in Slot #${String(action.slotNumber).padStart(2, '0')}.`;
          }
        }
      });

      return NextResponse.json({ message });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Slot update failed.';
      if (msg.startsWith('NOT_FOUND:')) {
        return NextResponse.json({ error: msg.slice(10) }, { status: 404 });
      }
      if (msg.startsWith('CONFLICT:')) {
        return NextResponse.json({ error: msg.slice(9) }, { status: 409 });
      }
      return NextResponse.json({ error: msg }, { status: 400 });
    }
  });
}
