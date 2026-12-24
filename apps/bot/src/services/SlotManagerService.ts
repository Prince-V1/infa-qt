import type { Prisma, PrismaClient, ScrimStatus, SlotAuditAction } from '@infa-qt/db';
import {
  buildSlotListSvg,
  ConflictError,
  formatSlotCsv,
  NotFoundError,
  ValidationError,
  type SlotExportRow,
} from '@infa-qt/shared';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { normalizeTeamName } from './ScrimService.js';

export interface SlotActionResult {
  message: string;
  promotedTeam?: string;
  slotNumber?: number;
}

export class SlotManagerService {
  constructor(private readonly db: PrismaClient) {}

  private async logAction(
    tx: Prisma.TransactionClient,
    params: {
      guildId: string;
      scrimId: string;
      slotNumber?: number | null;
      action: SlotAuditAction;
      actorId: string;
      teamName?: string | null;
      details?: Prisma.InputJsonValue;
    }
  ): Promise<void> {
    await tx.slotAuditLog.create({
      data: {
        guildId: params.guildId,
        scrimId: params.scrimId,
        slotNumber: params.slotNumber ?? null,
        action: params.action,
        actorId: params.actorId,
        teamName: params.teamName ?? null,
        details: params.details,
      },
    });
  }

  public async getSlotView(guildId: string, scrimId: string) {
    // Opportunistically release expired reservations before reading view
    await this.releaseExpiredReservations(scrimId);

    const scrim = await this.db.scrim.findFirst({
      where: { id: scrimId, guildId },
      include: {
        slots: {
          orderBy: { slotNumber: 'asc' },
          include: { registration: true },
        },
        reservations: { orderBy: { slotNumber: 'asc' } },
        waitlist: { orderBy: [{ priority: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }] },
        auditLogs: { orderBy: { createdAt: 'desc' }, take: 50 },
      },
    });

    if (!scrim) {
      throw new NotFoundError('Event slot list not found in this server.');
    }

    const total = scrim.slots.length;
    const confirmed = scrim.slots.filter((s) => s.status === 'CONFIRMED').length;
    const reserved = scrim.slots.filter((s) => s.status === 'RESERVED').length;
    const locked = scrim.slots.filter((s) => s.isLocked || s.status === 'LOCKED').length;
    const available = scrim.slots.filter((s) => s.status === 'AVAILABLE' && !s.isLocked).length;

    return {
      scrim,
      slots: scrim.slots,
      reservations: scrim.reservations,
      waitlist: scrim.waitlist,
      auditLogs: scrim.auditLogs,
      counts: {
        total,
        confirmed,
        reserved,
        locked,
        available,
        waitlisted: scrim.waitlist.length,
      },
    };
  }

  public async releaseExpiredReservations(scrimId?: string): Promise<number> {
    const now = new Date();
    const expired = await this.db.slotReservation.findMany({
      where: {
        ...(scrimId ? { scrimId } : {}),
        expiresAt: { not: null, lte: now },
      },
    });
    if (expired.length === 0) return 0;

    let released = 0;
    for (const res of expired) {
      await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${res.scrimId} FOR UPDATE`;
        const scrim = await tx.scrim.findUnique({ where: { id: res.scrimId } });
        if (!scrim) return;

        const slot = await tx.scrimSlot.findUnique({
          where: { scrimId_slotNumber: { scrimId: res.scrimId, slotNumber: res.slotNumber } },
        });
        await tx.slotReservation.delete({ where: { id: res.id } }).catch(() => undefined);

        if (slot && slot.status === 'RESERVED' && !slot.registrationId) {
          await tx.scrimSlot.update({
            where: { id: slot.id },
            data: { status: slot.isLocked ? 'LOCKED' : 'AVAILABLE', isReserved: false, reservedLabel: null },
          });
          await this.logAction(tx, {
            guildId: scrim.guildId,
            scrimId: scrim.id,
            slotNumber: res.slotNumber,
            action: 'RESERVATION_RELEASED',
            actorId: 'SYSTEM',
            teamName: res.teamName,
            details: { reason: 'Reservation expired automatically' },
          });
          released++;
        }
      });
    }
    return released;
  }

  public async assignTeam(params: {
    guildId: string;
    scrimId: string;
    slotNumber: number;
    teamName: string;
    iglDiscordId: string;
    roster?: Array<{ ign: string }>;
    actorId: string;
  }): Promise<SlotActionResult> {
    const normalized = normalizeTeamName(params.teamName);
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${params.scrimId} FOR UPDATE`;
      const scrim = await tx.scrim.findFirst({ where: { id: params.scrimId, guildId: params.guildId } });
      if (!scrim) throw new NotFoundError('Event not found.');

      const slot = await tx.scrimSlot.findUnique({
        where: { scrimId_slotNumber: { scrimId: scrim.id, slotNumber: params.slotNumber } },
      });
      if (!slot) throw new NotFoundError(`Slot #${params.slotNumber} does not exist.`);
      if (slot.isLocked) throw new ConflictError(`Slot #${params.slotNumber} is locked. Unlock it first.`);

      const duplicate = await tx.scrimRegistration.findFirst({
        where: { scrimId: scrim.id, normalizedTeamName: normalized, status: 'CONFIRMED' },
      });
      if (duplicate) {
        throw new ConflictError(`Team "${params.teamName}" is already registered in this event.`);
      }

      if (slot.registrationId) {
        await tx.scrimRegistration.update({
          where: { id: slot.registrationId },
          data: { status: 'CANCELLED', cancelledAt: new Date() },
        });
      }

      const reg = await tx.scrimRegistration.create({
        data: {
          scrimId: scrim.id,
          guildId: scrim.guildId,
          teamName: params.teamName.trim(),
          normalizedTeamName: normalized,
          iglDiscordId: params.iglDiscordId,
          roster: (params.roster ?? [{ ign: 'Player1' }]) as Prisma.InputJsonValue,
          status: 'CONFIRMED',
          registeredBy: params.actorId,
        },
      });

      await tx.scrimSlot.update({
        where: { id: slot.id },
        data: {
          status: 'CONFIRMED',
          isReserved: false,
          reservedLabel: null,
          registrationId: reg.id,
        },
      });

      await tx.slotReservation
        .deleteMany({ where: { scrimId: scrim.id, slotNumber: params.slotNumber } })
        .catch(() => undefined);

      await this.logAction(tx, {
        guildId: scrim.guildId,
        scrimId: scrim.id,
        slotNumber: params.slotNumber,
        action: 'ASSIGNED',
        actorId: params.actorId,
        teamName: reg.teamName,
      });

      return { message: `Assigned ${reg.teamName} to Slot #${String(params.slotNumber).padStart(2, '0')}.`, slotNumber: params.slotNumber };
    });
  }

  public async removeTeam(params: {
    guildId: string;
    scrimId: string;
    slotNumber: number;
    actorId: string;
    autoPromote?: boolean;
  }): Promise<SlotActionResult> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${params.scrimId} FOR UPDATE`;
      const scrim = await tx.scrim.findFirst({ where: { id: params.scrimId, guildId: params.guildId } });
      if (!scrim) throw new NotFoundError('Event not found.');

      const slot = await tx.scrimSlot.findUnique({
        where: { scrimId_slotNumber: { scrimId: scrim.id, slotNumber: params.slotNumber } },
        include: { registration: true },
      });
      if (!slot) throw new NotFoundError(`Slot #${params.slotNumber} does not exist.`);
      if (slot.isLocked) throw new ConflictError(`Slot #${params.slotNumber} is locked.`);

      const removedName = slot.registration?.teamName ?? slot.reservedLabel ?? 'Team';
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

      await this.logAction(tx, {
        guildId: scrim.guildId,
        scrimId: scrim.id,
        slotNumber: params.slotNumber,
        action: 'REMOVED',
        actorId: params.actorId,
        teamName: removedName,
      });

      let promotedTeam: string | undefined;
      if (params.autoPromote !== false) {
        const nextWait = await tx.slotWaitlist.findFirst({
          where: { scrimId: scrim.id },
          orderBy: [{ priority: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }],
        });
        if (nextWait) {
          const reg = await tx.scrimRegistration.create({
            data: {
              scrimId: scrim.id,
              guildId: scrim.guildId,
              teamName: nextWait.teamName,
              normalizedTeamName: nextWait.normalizedTeamName,
              iglDiscordId: nextWait.iglDiscordId,
              roster: nextWait.roster as Prisma.InputJsonValue,
              status: 'CONFIRMED',
              registeredBy: params.actorId,
            },
          });
          await tx.scrimSlot.update({
            where: { id: slot.id },
            data: { status: 'CONFIRMED', registrationId: reg.id },
          });
          await tx.slotWaitlist.delete({ where: { id: nextWait.id } });
          promotedTeam = nextWait.teamName;

          await this.logAction(tx, {
            guildId: scrim.guildId,
            scrimId: scrim.id,
            slotNumber: params.slotNumber,
            action: 'WAITLIST_PROMOTED',
            actorId: params.actorId,
            teamName: nextWait.teamName,
            details: { automatic: true },
          });
        }
      }

      return {
        message: promotedTeam
          ? `Removed ${removedName} from Slot #${params.slotNumber} and auto-promoted ${promotedTeam}.`
          : `Removed ${removedName} from Slot #${params.slotNumber}.`,
        promotedTeam,
        slotNumber: params.slotNumber,
      };
    });
  }

  public async swapSlots(params: {
    guildId: string;
    scrimId: string;
    slotA: number;
    slotB: number;
    actorId: string;
  }): Promise<SlotActionResult> {
    if (params.slotA === params.slotB) {
      throw new ValidationError('Cannot swap a slot with itself.');
    }

    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${params.scrimId} FOR UPDATE`;
      const scrim = await tx.scrim.findFirst({ where: { id: params.scrimId, guildId: params.guildId } });
      if (!scrim) throw new NotFoundError('Event not found.');

      const [a, b] = await Promise.all([
        tx.scrimSlot.findUnique({
          where: { scrimId_slotNumber: { scrimId: scrim.id, slotNumber: params.slotA } },
          include: { registration: true },
        }),
        tx.scrimSlot.findUnique({
          where: { scrimId_slotNumber: { scrimId: scrim.id, slotNumber: params.slotB } },
          include: { registration: true },
        }),
      ]);

      if (!a || !b) throw new NotFoundError('One or both slots do not exist.');
      if (a.isLocked || b.isLocked) {
        throw new ConflictError('Cannot swap locked slots. Unlock both slots first.');
      }

      // Clear unique registrationId on A first to satisfy PostgreSQL unique constraint safely
      await tx.scrimSlot.update({
        where: { id: a.id },
        data: { registrationId: null },
      });
      await tx.scrimSlot.update({
        where: { id: b.id },
        data: {
          status: a.status,
          isReserved: a.isReserved,
          reservedLabel: a.reservedLabel,
          registrationId: a.registrationId,
        },
      });
      await tx.scrimSlot.update({
        where: { id: a.id },
        data: {
          status: b.status,
          isReserved: b.isReserved,
          reservedLabel: b.reservedLabel,
          registrationId: b.registrationId,
        },
      });

      await this.logAction(tx, {
        guildId: scrim.guildId,
        scrimId: scrim.id,
        slotNumber: params.slotA,
        action: 'SWAPPED',
        actorId: params.actorId,
        teamName: a.registration?.teamName ?? b.registration?.teamName ?? null,
        details: { slotA: params.slotA, slotB: params.slotB },
      });

      return { message: `Swapped Slot #${String(params.slotA).padStart(2, '0')} and Slot #${String(params.slotB).padStart(2, '0')}.` };
    });
  }

  public async lockSlot(params: {
    guildId: string;
    scrimId: string;
    slotNumber: number;
    locked: boolean;
    actorId: string;
  }): Promise<SlotActionResult> {
    return this.db.$transaction(async (tx) => {
      const scrim = await tx.scrim.findFirst({ where: { id: params.scrimId, guildId: params.guildId } });
      if (!scrim) throw new NotFoundError('Event not found.');

      const slot = await tx.scrimSlot.findUnique({
        where: { scrimId_slotNumber: { scrimId: scrim.id, slotNumber: params.slotNumber } },
      });
      if (!slot) throw new NotFoundError(`Slot #${params.slotNumber} does not exist.`);

      const nextStatus = params.locked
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
        data: {
          isLocked: params.locked,
          lockedBy: params.locked ? params.actorId : null,
          lockedAt: params.locked ? new Date() : null,
          status: nextStatus,
        },
      });

      await this.logAction(tx, {
        guildId: scrim.guildId,
        scrimId: scrim.id,
        slotNumber: params.slotNumber,
        action: params.locked ? 'LOCKED' : 'UNLOCKED',
        actorId: params.actorId,
      });

      return {
        message: `Slot #${String(params.slotNumber).padStart(2, '0')} ${params.locked ? 'locked' : 'unlocked'}.`,
        slotNumber: params.slotNumber,
      };
    });
  }

  public async reserveSlot(params: {
    guildId: string;
    scrimId: string;
    slotNumber: number;
    label: string;
    reservedForDiscordId?: string;
    expiresInMinutes?: number;
    actorId: string;
  }): Promise<SlotActionResult> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${params.scrimId} FOR UPDATE`;
      const scrim = await tx.scrim.findFirst({ where: { id: params.scrimId, guildId: params.guildId } });
      if (!scrim) throw new NotFoundError('Event not found.');

      const slot = await tx.scrimSlot.findUnique({
        where: { scrimId_slotNumber: { scrimId: scrim.id, slotNumber: params.slotNumber } },
      });
      if (!slot) throw new NotFoundError(`Slot #${params.slotNumber} does not exist.`);
      if (slot.isLocked) throw new ConflictError(`Slot #${params.slotNumber} is locked.`);
      if (slot.registrationId) throw new ConflictError(`Slot #${params.slotNumber} is currently occupied.`);

      const expiresAt = params.expiresInMinutes
        ? new Date(Date.now() + params.expiresInMinutes * 60_000)
        : null;

      await tx.scrimSlot.update({
        where: { id: slot.id },
        data: { status: 'RESERVED', isReserved: true, reservedLabel: params.label.trim() },
      });

      await tx.slotReservation.upsert({
        where: { scrimId_slotNumber: { scrimId: scrim.id, slotNumber: params.slotNumber } },
        update: {
          teamName: params.label.trim(),
          reservedForDiscordId: params.reservedForDiscordId ?? null,
          reservedBy: params.actorId,
          expiresAt,
        },
        create: {
          scrimId: scrim.id,
          slotNumber: params.slotNumber,
          teamName: params.label.trim(),
          reservedForDiscordId: params.reservedForDiscordId ?? null,
          reservedBy: params.actorId,
          expiresAt,
        },
      });

      await this.logAction(tx, {
        guildId: scrim.guildId,
        scrimId: scrim.id,
        slotNumber: params.slotNumber,
        action: 'RESERVED',
        actorId: params.actorId,
        teamName: params.label.trim(),
        details: { expiresAt: expiresAt?.toISOString() ?? null },
      });

      return { message: `Slot #${String(params.slotNumber).padStart(2, '0')} reserved for ${params.label.trim()}.`, slotNumber: params.slotNumber };
    });
  }

  public async addToWaitlist(params: {
    guildId: string;
    scrimId: string;
    teamName: string;
    iglDiscordId: string;
    roster?: Array<{ ign: string }>;
    priority?: boolean;
    actorId: string;
  }) {
    const normalized = normalizeTeamName(params.teamName);
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${params.scrimId} FOR UPDATE`;
      const scrim = await tx.scrim.findFirst({ where: { id: params.scrimId, guildId: params.guildId } });
      if (!scrim) throw new NotFoundError('Event not found.');

      const existingReg = await tx.scrimRegistration.findFirst({
        where: { scrimId: scrim.id, normalizedTeamName: normalized, status: 'CONFIRMED' },
      });
      if (existingReg) throw new ConflictError(`"${params.teamName}" already holds a confirmed slot.`);

      const existingWait = await tx.slotWaitlist.findUnique({
        where: { scrimId_normalizedTeamName: { scrimId: scrim.id, normalizedTeamName: normalized } },
      });
      if (existingWait) throw new ConflictError(`"${params.teamName}" is already on the waitlist.`);

      const count = await tx.slotWaitlist.count({ where: { scrimId: scrim.id } });
      const entry = await tx.slotWaitlist.create({
        data: {
          scrimId: scrim.id,
          guildId: scrim.guildId,
          teamName: params.teamName.trim(),
          normalizedTeamName: normalized,
          iglDiscordId: params.iglDiscordId,
          roster: (params.roster ?? [{ ign: 'Player1' }]) as Prisma.InputJsonValue,
          position: count + 1,
          priority: params.priority ?? false,
        },
      });

      await this.logAction(tx, {
        guildId: scrim.guildId,
        scrimId: scrim.id,
        action: 'WAITLIST_ADDED',
        actorId: params.actorId,
        teamName: entry.teamName,
        details: { position: entry.position, priority: entry.priority },
      });

      return entry;
    });
  }

  public async promoteWaitlist(params: {
    guildId: string;
    scrimId: string;
    waitlistId: string;
    slotNumber?: number;
    actorId: string;
  }): Promise<SlotActionResult> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${params.scrimId} FOR UPDATE`;
      const scrim = await tx.scrim.findFirst({ where: { id: params.scrimId, guildId: params.guildId } });
      if (!scrim) throw new NotFoundError('Event not found.');

      const entry = await tx.slotWaitlist.findFirst({
        where: { id: params.waitlistId, scrimId: scrim.id },
      });
      if (!entry) throw new NotFoundError('Waitlist entry not found.');

      const targetSlot = params.slotNumber
        ? await tx.scrimSlot.findUnique({
            where: { scrimId_slotNumber: { scrimId: scrim.id, slotNumber: params.slotNumber } },
          })
        : await tx.scrimSlot.findFirst({
            where: { scrimId: scrim.id, status: 'AVAILABLE', isLocked: false },
            orderBy: { slotNumber: 'asc' },
          });

      if (!targetSlot) throw new ConflictError('No available unlocked slot to promote team into.');
      if (targetSlot.isLocked) throw new ConflictError(`Slot #${targetSlot.slotNumber} is locked.`);
      if (targetSlot.registrationId) throw new ConflictError(`Slot #${targetSlot.slotNumber} is occupied.`);

      const reg = await tx.scrimRegistration.create({
        data: {
          scrimId: scrim.id,
          guildId: scrim.guildId,
          teamName: entry.teamName,
          normalizedTeamName: entry.normalizedTeamName,
          iglDiscordId: entry.iglDiscordId,
          roster: entry.roster as Prisma.InputJsonValue,
          status: 'CONFIRMED',
          registeredBy: params.actorId,
        },
      });

      await tx.scrimSlot.update({
        where: { id: targetSlot.id },
        data: { status: 'CONFIRMED', isReserved: false, reservedLabel: null, registrationId: reg.id },
      });
      await tx.slotWaitlist.delete({ where: { id: entry.id } });

      await this.logAction(tx, {
        guildId: scrim.guildId,
        scrimId: scrim.id,
        slotNumber: targetSlot.slotNumber,
        action: 'WAITLIST_PROMOTED',
        actorId: params.actorId,
        teamName: entry.teamName,
      });

      return {
        message: `Promoted ${entry.teamName} to Slot #${String(targetSlot.slotNumber).padStart(2, '0')}.`,
        promotedTeam: entry.teamName,
        slotNumber: targetSlot.slotNumber,
      };
    });
  }

  public async setStatus(params: {
    guildId: string;
    scrimId: string;
    status: ScrimStatus;
    actorId: string;
  }): Promise<SlotActionResult> {
    return this.db.$transaction(async (tx) => {
      const scrim = await tx.scrim.findFirst({ where: { id: params.scrimId, guildId: params.guildId } });
      if (!scrim) throw new NotFoundError('Event not found.');

      await tx.scrim.update({ where: { id: scrim.id }, data: { status: params.status } });
      await this.logAction(tx, {
        guildId: scrim.guildId,
        scrimId: scrim.id,
        action: 'STATUS_CHANGED',
        actorId: params.actorId,
        details: { from: scrim.status, to: params.status },
      });
      return { message: `Registration status updated to ${params.status}.` };
    });
  }

  private toExportRows(view: Awaited<ReturnType<SlotManagerService['getSlotView']>>): SlotExportRow[] {
    return view.slots.map((s) => {
      const rosterArr = Array.isArray(s.registration?.roster)
        ? (s.registration.roster as Array<{ ign?: string }>)
        : [];
      return {
        slotNumber: s.slotNumber,
        status: s.isLocked && !s.registration ? 'LOCKED' : s.status,
        teamName: s.registration?.teamName ?? '',
        iglDiscordId: s.registration?.iglDiscordId ?? '',
        reservedLabel: s.reservedLabel ?? '',
        isLocked: s.isLocked,
        players: rosterArr.map((p) => p.ign ?? '').filter(Boolean).join(', '),
      };
    });
  }

  public async exportCsv(guildId: string, scrimId: string): Promise<string> {
    const view = await this.getSlotView(guildId, scrimId);
    return formatSlotCsv(
      `${view.scrim.name} (${view.scrim.status})`,
      this.toExportRows(view),
      view.waitlist.map((w, i) => ({ position: i + 1, teamName: w.teamName, iglDiscordId: w.iglDiscordId }))
    );
  }

  public async exportXlsx(guildId: string, scrimId: string): Promise<Buffer> {
    const view = await this.getSlotView(guildId, scrimId);
    const rows = this.toExportRows(view);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'INFA QT';
    const sheet = workbook.addWorksheet('Slots');

    sheet.columns = [
      { header: 'Slot', key: 'slot', width: 8 },
      { header: 'Status', key: 'status', width: 14 },
      { header: 'Team Name', key: 'teamName', width: 28 },
      { header: 'IGL Discord ID', key: 'iglDiscordId', width: 22 },
      { header: 'Locked', key: 'locked', width: 10 },
      { header: 'Reserved Label', key: 'reservedLabel', width: 22 },
      { header: 'Roster', key: 'players', width: 40 },
    ];
    sheet.getRow(1).font = { bold: true };

    for (const r of rows) {
      sheet.addRow({
        slot: String(r.slotNumber).padStart(2, '0'),
        status: r.status,
        teamName: r.teamName || (r.status === 'RESERVED' ? r.reservedLabel : 'AVAILABLE'),
        iglDiscordId: r.iglDiscordId,
        locked: r.isLocked ? 'YES' : 'NO',
        reservedLabel: r.reservedLabel,
        players: r.players,
      });
    }

    if (view.waitlist.length > 0) {
      const wl = workbook.addWorksheet('Waitlist');
      wl.columns = [
        { header: 'Position', key: 'position', width: 10 },
        { header: 'Team Name', key: 'teamName', width: 28 },
        { header: 'IGL Discord ID', key: 'iglDiscordId', width: 22 },
        { header: 'Priority', key: 'priority', width: 10 },
      ];
      wl.getRow(1).font = { bold: true };
      view.waitlist.forEach((w, idx) => {
        wl.addRow({
          position: idx + 1,
          teamName: w.teamName,
          iglDiscordId: w.iglDiscordId,
          priority: w.priority ? 'YES' : 'NO',
        });
      });
    }

    const buf = await workbook.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  public async exportPng(guildId: string, scrimId: string): Promise<Buffer> {
    const view = await this.getSlotView(guildId, scrimId);
    const svg = buildSlotListSvg({
      title: view.scrim.name,
      subtitle: `${view.scrim.scheduledAt.toISOString().slice(0, 16).replace('T', ' ')} UTC • ${view.scrim.timezone}`,
      status: view.scrim.status,
      stats: view.counts,
      rows: this.toExportRows(view),
    });
    return sharp(Buffer.from(svg)).png().toBuffer();
  }
}
