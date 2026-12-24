import { createHash } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Prisma, PrismaClient, ScrimStatus, SocialVerificationStatus, VerificationPlatform } from '@infa-qt/db';
import {
  buildSlotListSvg,
  computeDHashFromGray9x8,
  CreateVerificationCampaignSchema,
  evaluateSocialVerification,
  formatSlotCsv,
  hammingDistanceHex,
  PERMISSION_ACTIONS,
  PERMISSION_DESCRIPTIONS,
  ROLE_TEMPLATES,
  RolePermissionUpdateSchema,
  SlotActionSchema,
  VerificationDecisionSchema,
  type PermissionAction,
  type SlotExportRow,
} from '@infa-qt/shared';
import ExcelJS from 'exceljs';
import multer from 'multer';
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import { z } from 'zod';
import { getOwnerIdSet, type ApiEnv } from '../config/env.js';
import { extractSession, hasManageGuildPerm, type ApiSession } from '../lib/session.js';
import type { BotBridgeClient } from '../lib/botBridge.js';

interface AuthedRequest extends Request {
  session?: ApiSession;
  callerRole?: 'BOT_OWNER' | 'GUILD_OWNER' | 'ADMIN';
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
});

function normTeam(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function getParam(req: Request, name: string): string {
  const v = req.params[name];
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

export function createGuildsRouter(
  env: ApiEnv,
  db: PrismaClient,
  botBridge: BotBridgeClient
): Router {
  const router = Router();
  const ownerIds = getOwnerIdSet(env);

  // Server-side RBAC middleware for every /:guildId route
  router.use('/:guildId', async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try {
      const guildId = getParam(req, 'guildId');
      const session = extractSession(req, env.SESSION_SECRET);
      if (!session) {
        res.status(401).json({ error: 'Authentication required. Please sign in with Discord.' });
        return;
      }
      const guild = await db.guild.findUnique({ where: { id: guildId } });
      if (!guild) {
        res.status(404).json({ error: 'Discord server not registered with INFA QT.' });
        return;
      }

      if (ownerIds.has(session.user.id)) {
        req.session = session;
        req.callerRole = 'BOT_OWNER';
        next();
        return;
      }

      const membership = session.guilds.find((g) => g.id === guildId);
      if (!membership || !hasManageGuildPerm(membership.permissions, membership.owner)) {
        res.status(403).json({
          error: 'You must have Discord Administrator or Manage Server permissions for this server.',
        });
        return;
      }

      req.session = session;
      req.callerRole = membership.owner ? 'GUILD_OWNER' : 'ADMIN';
      next();
    } catch (err) {
      next(err);
    }
  });

  // Overview
  router.get('/:guildId/overview', async (req: AuthedRequest, res) => {
    const guildId = getParam(req, 'guildId');
    const [activeScrims, activeTournaments, teams, players, openReports, recentLogs, pendingVerify, botStatus] =
      await Promise.all([
        db.scrim.count({ where: { guildId, status: { in: ['OPEN', 'PAUSED', 'DRAFT'] } } }),
        db.tournament.count({ where: { guildId, status: { in: ['OPEN', 'ONGOING', 'DRAFT'] } } }),
        db.team.count({ where: { guildId } }),
        db.playerProfile.count({ where: { guildId } }),
        db.report.count({ where: { guildId, status: { in: ['OPEN', 'INVESTIGATING'] } } }),
        db.auditLog.findMany({ where: { guildId }, orderBy: { createdAt: 'desc' }, take: 15 }),
        db.verificationSubmission.count({ where: { guildId, status: { in: ['PENDING', 'MANUAL_REVIEW'] } } }),
        botBridge.checkHealth(),
      ]);

    res.json({
      stats: { activeScrims, activeTournaments, teams, players, openReports, pendingVerify },
      recentLogs,
      botStatus,
    });
  });

  // Scrims
  router.get('/:guildId/scrims', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const scrims = await db.scrim.findMany({
      where: { guildId },
      orderBy: { scheduledAt: 'desc' },
      include: { _count: { select: { slots: true, registrations: true, waitlist: true } } },
    });
    res.json({ scrims });
  });

  router.get('/:guildId/scrims/:scrimId', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const scrimId = getParam(req, 'scrimId');
    const scrim = await db.scrim.findFirst({
      where: { id: scrimId, guildId },
      include: {
        slots: { orderBy: { slotNumber: 'asc' }, include: { registration: true } },
        waitlist: { orderBy: [{ priority: 'desc' }, { position: 'asc' }] },
      },
    });
    if (!scrim) {
      res.status(404).json({ error: 'Scrim not found.' });
      return;
    }
    res.json({ scrim });
  });

  // Slots
  router.get('/:guildId/slots/:scrimId', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const scrimId = getParam(req, 'scrimId');
    const scrim = await db.scrim.findFirst({
      where: { id: scrimId, guildId },
      include: {
        slots: { orderBy: { slotNumber: 'asc' }, include: { registration: true } },
        reservations: { orderBy: { slotNumber: 'asc' } },
        waitlist: { orderBy: [{ priority: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }] },
        auditLogs: { orderBy: { createdAt: 'desc' }, take: 50 },
      },
    });
    if (!scrim) {
      res.status(404).json({ error: 'Event slot list not found.' });
      return;
    }
    res.json({
      scrim,
      slots: scrim.slots,
      reservations: scrim.reservations,
      waitlist: scrim.waitlist,
      auditLogs: scrim.auditLogs,
      counts: {
        total: scrim.slots.length,
        confirmed: scrim.slots.filter((s) => s.status === 'CONFIRMED').length,
        reserved: scrim.slots.filter((s) => s.status === 'RESERVED').length,
        locked: scrim.slots.filter((s) => s.isLocked || s.status === 'LOCKED').length,
        available: scrim.slots.filter((s) => s.status === 'AVAILABLE' && !s.isLocked).length,
        waitlisted: scrim.waitlist.length,
      },
    });
  });

  router.post('/:guildId/slots/:scrimId/action', async (req: AuthedRequest, res) => {
    const guildId = getParam(req, 'guildId');
    const scrimId = getParam(req, 'scrimId');
    const parsed = SlotActionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
      return;
    }
    const action = parsed.data;
    const actorId = req.session!.user.id;

    try {
      const message = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${scrimId} FOR UPDATE`;
        const scrim = await tx.scrim.findFirst({ where: { id: scrimId, guildId } });
        if (!scrim) throw new Error('NOT_FOUND:Event not found.');

        switch (action.type) {
          case 'ASSIGN': {
            const slot = await tx.scrimSlot.findUnique({
              where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } },
            });
            if (!slot) throw new Error('NOT_FOUND:Slot not found.');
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
                  data: { guildId, scrimId, slotNumber: action.slotNumber, action: 'WAITLIST_PROMOTED', actorId, teamName: next.teamName, details: { automatic: true } },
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
              data: { guildId, scrimId, slotNumber: slotA, action: action.type === 'MOVE' ? 'MOVED' : 'SWAPPED', actorId, details: { slotA, slotB } },
            });
            return `Swapped Slot #${String(slotA).padStart(2, '0')} ↔ Slot #${String(slotB).padStart(2, '0')}.`;
          }

          case 'LOCK':
          case 'UNLOCK': {
            const locked = action.type === 'LOCK';
            const slot = await tx.scrimSlot.findUnique({ where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } } });
            if (!slot) throw new Error('NOT_FOUND:Slot not found.');
            const nextStatus = locked
              ? slot.registrationId ? slot.status : 'LOCKED'
              : slot.registrationId ? 'CONFIRMED' : slot.isReserved ? 'RESERVED' : 'AVAILABLE';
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
            const slot = await tx.scrimSlot.findUnique({ where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } } });
            if (!slot) throw new Error('NOT_FOUND:Slot not found.');
            if (slot.isLocked) throw new Error('CONFLICT:Slot is locked.');
            if (slot.registrationId) throw new Error('CONFLICT:Slot is occupied.');
            const expiresAt = action.expiresInMinutes ? new Date(Date.now() + action.expiresInMinutes * 60_000) : null;
            await tx.scrimSlot.update({ where: { id: slot.id }, data: { status: 'RESERVED', isReserved: true, reservedLabel: action.label.trim() } });
            await tx.slotReservation.upsert({
              where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } },
              update: { teamName: action.label.trim(), reservedForDiscordId: action.reservedForDiscordId ?? null, reservedBy: actorId, expiresAt },
              create: { scrimId, slotNumber: action.slotNumber, teamName: action.label.trim(), reservedForDiscordId: action.reservedForDiscordId ?? null, reservedBy: actorId, expiresAt },
            });
            await tx.slotAuditLog.create({
              data: { guildId, scrimId, slotNumber: action.slotNumber, action: 'RESERVED', actorId, teamName: action.label.trim() },
            });
            return `Reserved Slot #${String(action.slotNumber).padStart(2, '0')} for ${action.label}.`;
          }

          case 'RELEASE': {
            const slot = await tx.scrimSlot.findUnique({ where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } } });
            if (!slot) throw new Error('NOT_FOUND:Slot not found.');
            await tx.slotReservation.deleteMany({ where: { scrimId, slotNumber: action.slotNumber } });
            if (!slot.registrationId) {
              await tx.scrimSlot.update({ where: { id: slot.id }, data: { status: slot.isLocked ? 'LOCKED' : 'AVAILABLE', isReserved: false, reservedLabel: null } });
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
            const exists = await tx.slotWaitlist.findUnique({ where: { scrimId_normalizedTeamName: { scrimId, normalizedTeamName: normalized } } });
            if (exists) throw new Error(`CONFLICT:"${action.teamName}" is already waitlisted.`);
            const count = await tx.slotWaitlist.count({ where: { scrimId } });
            await tx.slotWaitlist.create({
              data: { scrimId, guildId, teamName: action.teamName.trim(), normalizedTeamName: normalized, iglDiscordId: action.iglDiscordId, priority: action.priority, position: count + 1, roster: (action.roster ?? [{ ign: 'Player1' }]) as Prisma.InputJsonValue },
            });
            await tx.slotAuditLog.create({ data: { guildId, scrimId, action: 'WAITLIST_ADDED', actorId, teamName: action.teamName.trim() } });
            return `Added ${action.teamName} to waitlist.`;
          }

          case 'WAITLIST_PROMOTE': {
            const entry = await tx.slotWaitlist.findFirst({ where: { id: action.waitlistId, scrimId } });
            if (!entry) throw new Error('NOT_FOUND:Waitlist entry not found.');
            const target = action.slotNumber
              ? await tx.scrimSlot.findUnique({ where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } } })
              : await tx.scrimSlot.findFirst({ where: { scrimId, status: 'AVAILABLE', isLocked: false }, orderBy: { slotNumber: 'asc' } });
            if (!target || target.isLocked || target.registrationId) throw new Error('CONFLICT:No available unlocked slot.');
            const reg = await tx.scrimRegistration.create({
              data: { scrimId, guildId, teamName: entry.teamName, normalizedTeamName: entry.normalizedTeamName, iglDiscordId: entry.iglDiscordId, roster: entry.roster as Prisma.InputJsonValue, status: 'CONFIRMED', registeredBy: actorId },
            });
            await tx.scrimSlot.update({ where: { id: target.id }, data: { status: 'CONFIRMED', isReserved: false, reservedLabel: null, registrationId: reg.id } });
            await tx.slotWaitlist.delete({ where: { id: entry.id } });
            await tx.slotAuditLog.create({ data: { guildId, scrimId, slotNumber: target.slotNumber, action: 'WAITLIST_PROMOTED', actorId, teamName: entry.teamName } });
            return `Promoted ${entry.teamName} to Slot #${String(target.slotNumber).padStart(2, '0')}.`;
          }

          case 'WAITLIST_REMOVE': {
            const entry = await tx.slotWaitlist.findFirst({ where: { id: action.waitlistId, scrimId } });
            if (!entry) throw new Error('NOT_FOUND:Waitlist entry not found.');
            await tx.slotWaitlist.delete({ where: { id: entry.id } });
            await tx.slotAuditLog.create({ data: { guildId, scrimId, action: 'WAITLIST_REMOVED', actorId, teamName: entry.teamName } });
            return `Removed ${entry.teamName} from waitlist.`;
          }

          case 'UPDATE_TEAM': {
            const slot = await tx.scrimSlot.findUnique({ where: { scrimId_slotNumber: { scrimId, slotNumber: action.slotNumber } } });
            if (!slot?.registrationId) throw new Error('NOT_FOUND:No team assigned.');
            await tx.scrimRegistration.update({
              where: { id: slot.registrationId },
              data: { teamName: action.teamName.trim(), normalizedTeamName: normTeam(action.teamName), ...(action.iglDiscordId ? { iglDiscordId: action.iglDiscordId } : {}) },
            });
            return `Updated team in Slot #${String(action.slotNumber).padStart(2, '0')}.`;
          }
        }
      });

      // Best-effort live embed sync to independent Discord bot service
      void botBridge.notifySlotlistRefresh(guildId, scrimId);
      res.json({ message });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Slot action failed.';
      if (msg.startsWith('NOT_FOUND:')) res.status(404).json({ error: msg.slice(10) });
      else if (msg.startsWith('CONFLICT:')) res.status(409).json({ error: msg.slice(9) });
      else res.status(400).json({ error: msg });
    }
  });

  router.get('/:guildId/slots/:scrimId/export', async (req: AuthedRequest, res) => {
    const guildId = getParam(req, 'guildId');
    const scrimId = getParam(req, 'scrimId');
    const format = String(req.query.format ?? 'csv').toLowerCase();

    const scrim = await db.scrim.findFirst({
      where: { id: scrimId, guildId },
      include: {
        slots: { orderBy: { slotNumber: 'asc' }, include: { registration: true } },
        waitlist: { orderBy: [{ priority: 'desc' }, { position: 'asc' }] },
      },
    });
    if (!scrim) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }

    const rows: SlotExportRow[] = scrim.slots.map((s) => ({
      slotNumber: s.slotNumber,
      status: s.isLocked && !s.registration ? 'LOCKED' : s.status,
      teamName: s.registration?.teamName ?? '',
      iglDiscordId: s.registration?.iglDiscordId ?? '',
      reservedLabel: s.reservedLabel ?? '',
      isLocked: s.isLocked,
      players: Array.isArray(s.registration?.roster)
        ? (s.registration.roster as Array<{ ign?: string }>).map((p) => p.ign ?? '').filter(Boolean).join(', ')
        : '',
    }));

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Slots');
      ws.columns = [
        { header: 'Slot', key: 'slot', width: 8 },
        { header: 'Status', key: 'status', width: 14 },
        { header: 'Team Name', key: 'teamName', width: 28 },
        { header: 'IGL Discord ID', key: 'iglDiscordId', width: 22 },
        { header: 'Locked', key: 'locked', width: 10 },
        { header: 'Reserved Label', key: 'reservedLabel', width: 22 },
        { header: 'Roster', key: 'players', width: 40 },
      ];
      rows.forEach((r) => ws.addRow({ slot: String(r.slotNumber).padStart(2, '0'), status: r.status, teamName: r.teamName || r.reservedLabel || 'AVAILABLE', iglDiscordId: r.iglDiscordId, locked: r.isLocked ? 'YES' : 'NO', reservedLabel: r.reservedLabel, players: r.players }));
      const buf = Buffer.from(await wb.xlsx.writeBuffer());
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="infa-qt-slots-${scrimId}.xlsx"`);
      res.send(buf);
      return;
    }

    if (format === 'png') {
      const svg = buildSlotListSvg({
        title: scrim.name,
        subtitle: `${scrim.scheduledAt.toISOString().slice(0, 16).replace('T', ' ')} UTC • ${scrim.timezone}`,
        status: scrim.status,
        stats: {
          total: rows.length,
          confirmed: scrim.slots.filter((s) => s.status === 'CONFIRMED').length,
          reserved: scrim.slots.filter((s) => s.status === 'RESERVED').length,
          available: scrim.slots.filter((s) => s.status === 'AVAILABLE' && !s.isLocked).length,
          waitlisted: scrim.waitlist.length,
        },
        rows,
      });
      const png = await sharp(Buffer.from(svg)).png().toBuffer();
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', `attachment; filename="infa-qt-slots-${scrimId}.png"`);
      res.send(png);
      return;
    }

    const csv = formatSlotCsv(
      `${scrim.name} (${scrim.status})`,
      rows,
      scrim.waitlist.map((w, i) => ({ position: i + 1, teamName: w.teamName, iglDiscordId: w.iglDiscordId }))
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="infa-qt-slots-${scrimId}.csv"`);
    res.send(csv);
  });

  // Permissions & Roles
  router.get('/:guildId/roles', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const roles = await db.serverRole.findMany({ where: { guildId }, orderBy: { position: 'desc' } });
    res.json({ roles });
  });

  router.post('/:guildId/roles', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const schema = z.object({
      roleId: z.string().regex(/^\d{17,20}$/),
      name: z.string().trim().min(1).max(80),
      color: z.number().int().min(0).max(0xffffff).default(0),
      position: z.number().int().min(0).max(1000).default(0),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid role.' });
      return;
    }
    const role = await db.serverRole.upsert({
      where: { guildId_roleId: { guildId, roleId: parsed.data.roleId } },
      update: { name: parsed.data.name, color: parsed.data.color, position: parsed.data.position },
      create: { guildId, ...parsed.data },
    });
    res.status(201).json({ role });
  });

  router.post('/:guildId/roles/sync', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const ok = await botBridge.triggerRoleSync(guildId);
    res.json({ triggered: ok });
  });

  router.get('/:guildId/permissions', async (req: AuthedRequest, res) => {
    const guildId = getParam(req, 'guildId');
    const [roles, grants, settings] = await Promise.all([
      db.serverRole.findMany({ where: { guildId }, orderBy: { position: 'desc' } }),
      db.rolePermission.findMany({ where: { guildId }, orderBy: { createdAt: 'asc' } }),
      db.guildSettings.findUnique({ where: { guildId } }),
    ]);
    const rolePermissions: Record<string, string[]> = {};
    for (const g of grants) {
      (rolePermissions[g.roleId] ??= []).push(g.permission);
    }
    res.json({
      callerRole: req.callerRole,
      roles,
      rolePermissions,
      adminRoleIds: settings?.adminRoleIds ?? [],
      managerRoleIds: settings?.managerRoleIds ?? [],
      moderatorRoleIds: settings?.moderatorRoleIds ?? [],
      availablePermissions: PERMISSION_ACTIONS.map((key) => ({ key, ...PERMISSION_DESCRIPTIONS[key] })),
      templates: ROLE_TEMPLATES,
    });
  });

  router.put('/:guildId/permissions', async (req: AuthedRequest, res) => {
    const guildId = getParam(req, 'guildId');
    const body = req.body as { roleId?: string; permissions?: string[]; templateKey?: string };
    let targetRoleId = body.roleId ?? '';
    let targetPerms: PermissionAction[] = [];

    if (body.templateKey) {
      const tpl = ROLE_TEMPLATES[body.templateKey];
      if (!tpl || !/^\d{17,20}$/.test(targetRoleId)) {
        res.status(400).json({ error: 'Valid templateKey and Discord roleId are required.' });
        return;
      }
      targetPerms = tpl.permissions;
    } else {
      const parsed = RolePermissionUpdateSchema.safeParse(body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
        return;
      }
      targetRoleId = parsed.data.roleId;
      targetPerms = Array.from(new Set(parsed.data.permissions));
    }

    await db.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { guildId, roleId: targetRoleId } });
      if (targetPerms.length > 0) {
        await tx.rolePermission.createMany({
          data: targetPerms.map((permission) => ({ guildId, roleId: targetRoleId, permission, grantedBy: req.session!.user.id })),
        });
      }
    });
    res.json({ roleId: targetRoleId, permissions: targetPerms });
  });

  router.delete('/:guildId/permissions', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const roleId = String(req.query.roleId ?? '');
    if (!/^\d{17,20}$/.test(roleId)) {
      res.status(400).json({ error: 'Valid roleId query parameter required.' });
      return;
    }
    await db.rolePermission.deleteMany({ where: { guildId, roleId } });
    res.json({ ok: true });
  });

  // Verification Campaigns & Submissions
  router.get('/:guildId/verification/campaigns', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const campaigns = await db.verificationCampaign.findMany({
      where: { guildId },
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { submissions: true } } },
    });
    res.json({ campaigns });
  });

  router.post('/:guildId/verification/campaigns', async (req: AuthedRequest, res) => {
    const guildId = getParam(req, 'guildId');
    const parsed = CreateVerificationCampaignSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid campaign.' });
      return;
    }
    const campaign = await db.verificationCampaign.create({
      data: {
        guildId,
        name: parsed.data.name,
        platform: parsed.data.platform as VerificationPlatform,
        targetAccount: parsed.data.targetAccount,
        requirements: parsed.data.requirements,
        rewardRoleId: parsed.data.rewardRoleId,
        channelId: parsed.data.channelId,
        minConfidence: parsed.data.minConfidence,
        active: parsed.data.active,
        createdBy: req.session!.user.id,
      },
    });
    res.status(201).json({ campaign });
  });

  router.delete('/:guildId/verification/campaigns', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const id = String(req.query.id ?? '');
    await db.verificationCampaign.deleteMany({ where: { id, guildId } });
    res.json({ ok: true });
  });

  router.get('/:guildId/verification/submissions', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
    const [submissions, allCounts, campaigns, logs] = await Promise.all([
      db.verificationSubmission.findMany({
        where: {
          guildId,
          ...(['PENDING', 'APPROVED', 'REJECTED', 'MANUAL_REVIEW'].includes(statusFilter)
            ? { status: statusFilter as SocialVerificationStatus }
            : {}),
        },
        include: { campaign: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      db.verificationSubmission.groupBy({ by: ['status'], where: { guildId }, _count: { status: true } }),
      db.verificationCampaign.findMany({ where: { guildId }, orderBy: { createdAt: 'desc' } }),
      db.verificationLog.findMany({ where: { guildId }, orderBy: { createdAt: 'desc' }, take: 30 }),
    ]);
    const stats = { total: 0, pending: 0, approved: 0, rejected: 0, manualReview: 0 };
    for (const row of allCounts) {
      stats.total += row._count.status;
      if (row.status === 'PENDING') stats.pending = row._count.status;
      if (row.status === 'APPROVED') stats.approved = row._count.status;
      if (row.status === 'REJECTED') stats.rejected = row._count.status;
      if (row.status === 'MANUAL_REVIEW') stats.manualReview = row._count.status;
    }
    res.json({ stats, submissions, campaigns, logs });
  });

  router.post('/:guildId/verification/submissions', upload.single('screenshot'), async (req: AuthedRequest, res) => {
    const guildId = getParam(req, 'guildId');
    const campaignId = String((req.body as Record<string, unknown>).campaignId ?? '');
    const userId = String((req.body as Record<string, unknown>).userId ?? req.session!.user.id);
    if (!campaignId || !req.file) {
      res.status(400).json({ error: 'campaignId and screenshot file are required.' });
      return;
    }
    if (!req.file.mimetype.startsWith('image/')) {
      res.status(400).json({ error: 'Screenshot must be an image file.' });
      return;
    }
    const campaign = await db.verificationCampaign.findFirst({ where: { id: campaignId, guildId } });
    if (!campaign) {
      res.status(404).json({ error: 'Campaign not found.' });
      return;
    }

    const buffer = req.file.buffer;
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const raw9x8 = await sharp(buffer).grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
    const perceptualHash = computeDHashFromGray9x8(raw9x8);
    const exactMatch = await db.verificationSubmission.findFirst({ where: { guildId, imageSha256: sha256 }, select: { id: true } });
    const priors = await db.verificationSubmission.findMany({ where: { guildId }, select: { id: true, perceptualHash: true }, orderBy: { createdAt: 'desc' }, take: 200 });
    let closestId: string | null = null;
    let closestDist: number | null = null;
    for (const p of priors) {
      const dist = hammingDistanceHex(perceptualHash, p.perceptualHash);
      if (closestDist === null || dist < closestDist) {
        closestDist = dist;
        closestId = p.id;
      }
    }

    let ocrText = '';
    let ocrConfidence = 0;
    try {
      const pre = await sharp(buffer).resize({ width: 1200, withoutEnlargement: true }).grayscale().normalize().png().toBuffer();
      const worker = await createWorker('eng');
      try {
        const result = await worker.recognize(pre);
        ocrText = result.data.text ?? '';
        ocrConfidence = Math.round((result.data.confidence ?? 0) * 100) / 100;
      } finally {
        await worker.terminate();
      }
    } catch {
      ocrText = '';
    }

    const evaluation = evaluateSocialVerification({
      platform: campaign.platform,
      targetAccount: campaign.targetAccount,
      requirements: campaign.requirements,
      ocrText,
      ocrConfidence,
      exactDuplicate: Boolean(exactMatch),
      closestSimilarityDistance: exactMatch ? 0 : closestDist,
      rateLimited: false,
    });

    const thumb = await sharp(buffer).resize({ width: 480, withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer();
    const submission = await db.verificationSubmission.create({
      data: {
        guildId,
        campaignId: campaign.id,
        userId,
        imageUrl: `data:image/jpeg;base64,${thumb.toString('base64')}`,
        imageSha256: sha256,
        perceptualHash,
        ocrText: ocrText.slice(0, 4000),
        checks: { ...evaluation.checks, reasons: evaluation.reasons } as Prisma.InputJsonValue,
        suspiciousScore: evaluation.suspiciousScore,
        similarityMatchId: exactMatch?.id ?? (closestDist !== null && closestDist <= 6 ? closestId : null),
        similarityDistance: exactMatch ? 0 : closestDist,
        status: evaluation.decision as SocialVerificationStatus,
      },
      include: { campaign: true },
    });

    res.status(201).json({ submission, evaluation });
  });

  router.patch('/:guildId/verification/submissions/:submissionId', async (req: AuthedRequest, res) => {
    const guildId = getParam(req, 'guildId');
    const submissionId = getParam(req, 'submissionId');
    const parsed = VerificationDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid review payload' });
      return;
    }
    const existing = await db.verificationSubmission.findFirst({ where: { id: submissionId, guildId }, include: { campaign: true } });
    if (!existing) {
      res.status(404).json({ error: 'Submission not found.' });
      return;
    }

    let roleAssigned = existing.roleAssigned;
    let roleError: string | null = null;
    if (parsed.data.status === 'APPROVED' && env.DISCORD_TOKEN) {
      try {
        const resp = await fetch(
          `https://discord.com/api/v10/guilds/${guildId}/members/${existing.userId}/roles/${existing.campaign.rewardRoleId}`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bot ${env.DISCORD_TOKEN}`,
              'X-Audit-Log-Reason': `INFA QT SS Verification approved by ${req.session!.user.id}`,
            },
          }
        );
        if (resp.ok) roleAssigned = true;
        else roleError = `Discord API returned HTTP ${resp.status}`;
      } catch (err) {
        roleError = err instanceof Error ? err.message : 'Role assignment failed';
      }
    }

    const updated = await db.verificationSubmission.update({
      where: { id: existing.id },
      data: {
        status: parsed.data.status,
        reviewerId: req.session!.user.id,
        reviewNote: parsed.data.reviewNote ?? null,
        reviewedAt: new Date(),
        roleAssigned,
        roleError,
      },
      include: { campaign: true },
    });
    res.json({ submission: updated });
  });

  // Teams, Players, Tournaments, Matches, Points Tables, Reports, Settings, Logs
  router.get('/:guildId/teams', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const teams = await db.team.findMany({ where: { guildId }, include: { roster: true }, orderBy: { totalPoints: 'desc' } });
    res.json({ teams });
  });

  router.get('/:guildId/players', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const players = await db.playerProfile.findMany({ where: { guildId }, orderBy: { totalPoints: 'desc' } });
    res.json({ players });
  });

  router.get('/:guildId/tournaments', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const tournaments = await db.tournament.findMany({
      where: { guildId },
      include: { _count: { select: { teams: true, matches: true, groups: true } } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ tournaments });
  });

  router.get('/:guildId/matches', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const [matches, tournaments] = await Promise.all([
      db.tournamentMatch.findMany({
        where: { tournament: { guildId } },
        include: { tournament: { select: { id: true, name: true } }, results: { include: { team: { select: { teamName: true } } }, orderBy: { placement: 'asc' } } },
        orderBy: [{ scheduledAt: 'desc' }, { matchNumber: 'asc' }],
      }),
      db.tournament.findMany({ where: { guildId }, select: { id: true, name: true } }),
    ]);
    res.json({ matches, tournaments });
  });

  router.post('/:guildId/matches', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const schema = z.object({ tournamentId: z.string().min(1), matchNumber: z.number().int().min(1), mapName: z.string().max(60).optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid match.' });
      return;
    }
    const tournament = await db.tournament.findFirst({ where: { id: parsed.data.tournamentId, guildId } });
    if (!tournament) {
      res.status(404).json({ error: 'Tournament not found.' });
      return;
    }
    const match = await db.tournamentMatch.create({ data: parsed.data });
    res.status(201).json({ match });
  });

  router.get('/:guildId/points-tables', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const tables = await db.pointsTable.findMany({
      where: { guildId },
      include: { entries: { orderBy: { rank: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ tables });
  });

  router.get('/:guildId/reports', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const reports = await db.report.findMany({ where: { guildId }, orderBy: { createdAt: 'desc' } });
    res.json({ reports });
  });

  router.get('/:guildId/settings', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const [guild, settings] = await Promise.all([
      db.guild.findUnique({ where: { id: guildId } }),
      db.guildSettings.findUnique({ where: { guildId } }),
    ]);
    res.json({ guild, settings });
  });

  router.get('/:guildId/logs', async (req, res) => {
    const guildId = getParam(req, 'guildId');
    const logs = await db.auditLog.findMany({ where: { guildId }, orderBy: { createdAt: 'desc' }, take: 100 });
    res.json({ logs });
  });

  return router;
}
