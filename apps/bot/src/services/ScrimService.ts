import type { Prisma, PrismaClient, Scrim, ScrimSlot, ScrimStatus } from '@infa-qt/db';
import {
  ConflictError,
  CreateScrimInputSchema,
  NotFoundError,
  PermissionDeniedError,
  PlayerRosterSchema,
  TeamNameSchema,
  ValidationError,
} from '@infa-qt/shared';
import type { AuditService } from './AuditService.js';

export interface RosterPlayerInput {
  ign: string;
  discordId?: string;
  inGameId?: string;
  isSub?: boolean;
}

export interface RegisterScrimTeamInput {
  scrimId: string;
  guildId: string;
  teamName: string;
  iglDiscordId: string;
  contactInfo?: string;
  roster: RosterPlayerInput[];
  registeredBy: string;
  memberRoleIds?: string[];
  adminOverride?: boolean;
  allowWaitlist?: boolean;
}

export interface ScrimSlotlistView {
  scrim: Scrim;
  slots: Array<
    ScrimSlot & {
      registration: {
        id: string;
        teamName: string;
        iglDiscordId: string;
        contactInfo: string | null;
        roster: Prisma.JsonValue;
        status: string;
      } | null;
    }
  >;
  waitlist: Array<{
    id: string;
    teamName: string;
    iglDiscordId: string;
    createdAt: Date;
  }>;
  counts: {
    total: number;
    confirmed: number;
    reserved: number;
    available: number;
    waitlisted: number;
  };
}

export function normalizeTeamName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export class ScrimService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService
  ) {}

  public async createScrim(rawInput: unknown): Promise<Scrim> {
    const parsed = CreateScrimInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
      );
    }

    const input = parsed.data;
    if (input.reservedSlotsCount >= input.maxSlots) {
      throw new ValidationError('Reserved slots must be strictly less than total max slots.');
    }
    if (input.minPlayersPerTeam > input.maxPlayersPerTeam) {
      throw new ValidationError('minPlayersPerTeam cannot exceed maxPlayersPerTeam.');
    }
    if (input.regClosesAt > input.scheduledAt) {
      throw new ValidationError('Registration closing time cannot be after scrim scheduled time.');
    }

    const regOpensAt = input.regOpensAt ?? new Date();
    const initialStatus: ScrimStatus = regOpensAt > new Date() ? 'DRAFT' : 'OPEN';
    const requiredRoleIds = Array.from(
      new Set([
        ...input.requiredRoleIds,
        ...(input.requiredRoleId ? [input.requiredRoleId] : []),
      ])
    );

    const scrim = await this.db.$transaction(async (tx) => {
      const created = await tx.scrim.create({
        data: {
          guildId: input.guildId,
          configId: input.configId,
          name: input.name,
          timezone: input.timezone,
          scheduledAt: input.scheduledAt,
          regOpensAt,
          regClosesAt: input.regClosesAt,
          maxSlots: input.maxSlots,
          reservedSlotsCount: input.reservedSlotsCount,
          minPlayersPerTeam: input.minPlayersPerTeam,
          maxPlayersPerTeam: input.maxPlayersPerTeam,
          requiredRoleId: input.requiredRoleId ?? requiredRoleIds[0],
          requiredRoleIds,
          registrationChannelId: input.registrationChannelId,
          slotlistChannelId: input.slotlistChannelId,
          matchInfo: input.matchInfo,
          status: initialStatus,
          createdBy: input.createdBy,
        },
      });

      const slotRows: Prisma.ScrimSlotCreateManyInput[] = [];
      for (let i = 1; i <= input.maxSlots; i++) {
        const isReserved = i <= input.reservedSlotsCount;
        slotRows.push({
          scrimId: created.id,
          slotNumber: i,
          status: isReserved ? 'RESERVED' : 'AVAILABLE',
          isReserved,
          reservedLabel: isReserved ? 'Reserved Slot' : null,
        });
      }
      await tx.scrimSlot.createMany({ data: slotRows });

      // Persist scheduled automation jobs for restart recovery
      const jobs: Prisma.ScheduledJobCreateManyInput[] = [
        {
          guildId: input.guildId,
          jobType: 'SCRIM_CLOSE',
          targetId: created.id,
          runAt: input.regClosesAt,
        },
      ];
      if (initialStatus === 'DRAFT') {
        jobs.push({
          guildId: input.guildId,
          jobType: 'SCRIM_OPEN',
          targetId: created.id,
          runAt: regOpensAt,
        });
      }
      const reminderTime = new Date(input.scheduledAt.getTime() - 15 * 60_000);
      if (reminderTime > new Date()) {
        jobs.push({
          guildId: input.guildId,
          jobType: 'SCRIM_REMINDER',
          targetId: created.id,
          runAt: reminderTime,
        });
      }
      await tx.scheduledJob.createMany({ data: jobs });

      return created;
    });

    await this.audit.log({
      guildId: input.guildId,
      actorId: input.createdBy,
      action: 'SCRIM_CREATED',
      module: 'scrims',
      targetId: scrim.id,
      metadata: { name: scrim.name, maxSlots: scrim.maxSlots, timezone: scrim.timezone },
    });

    return scrim;
  }

  public async registerTeam(input: RegisterScrimTeamInput): Promise<{
    registrationId: string;
    slotNumber: number | null;
    status: 'CONFIRMED' | 'WAITLISTED';
    teamName: string;
  }> {
    const teamNameResult = TeamNameSchema.safeParse(input.teamName);
    if (!teamNameResult.success) {
      throw new ValidationError(teamNameResult.error.issues[0]?.message ?? 'Invalid team name');
    }
    const rosterResult = PlayerRosterSchema.safeParse(input.roster);
    if (!rosterResult.success) {
      throw new ValidationError(rosterResult.error.issues[0]?.message ?? 'Invalid player roster');
    }

    const cleanTeamName = teamNameResult.data;
    const normalized = normalizeTeamName(cleanTeamName);

    const result = await this.db.$transaction(async (tx) => {
      // Pessimistic lock on scrim row so concurrent registrations serialize safely
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${input.scrimId} FOR UPDATE`;

      const scrim = await tx.scrim.findUnique({ where: { id: input.scrimId } });
      if (!scrim || scrim.guildId !== input.guildId) {
        throw new NotFoundError('Scrim not found in this server.');
      }

      const requiredRoles = Array.from(
        new Set([
          ...(scrim.requiredRoleIds ?? []),
          ...(scrim.requiredRoleId ? [scrim.requiredRoleId] : []),
        ])
      );

      if (!input.adminOverride) {
        if (scrim.status !== 'OPEN') {
          throw new ConflictError(`Registration is currently ${scrim.status}.`);
        }
        const now = new Date();
        if (now < scrim.regOpensAt) {
          throw new ConflictError('Scrim registration has not opened yet.');
        }
        if (now > scrim.regClosesAt) {
          throw new ConflictError('Scrim registration has already closed.');
        }
        if (
          requiredRoles.length > 0 &&
          !requiredRoles.some((r) => input.memberRoleIds?.includes(r))
        ) {
          throw new PermissionDeniedError(
            'You are missing the required Discord role to register for this scrim.'
          );
        }
      }

      if (
        rosterResult.data.length < scrim.minPlayersPerTeam ||
        rosterResult.data.length > scrim.maxPlayersPerTeam
      ) {
        throw new ValidationError(
          `Roster must have between ${scrim.minPlayersPerTeam} and ${scrim.maxPlayersPerTeam} players.`
        );
      }

      // Check active bans
      const activeBan = await tx.scrimBan.findFirst({
        where: {
          guildId: input.guildId,
          active: true,
          AND: [
            { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
            {
              OR: [
                { discordId: input.iglDiscordId },
                { teamTag: { equals: cleanTeamName, mode: 'insensitive' } },
              ],
            },
          ],
        },
      });
      if (activeBan && !input.adminOverride) {
        throw new PermissionDeniedError(
          `Registration blocked by scrim ban: ${activeBan.reason}`
        );
      }

      // Duplicate team / IGL prevention across CONFIRMED & WAITLISTED
      const existingDup = await tx.scrimRegistration.findFirst({
        where: {
          scrimId: input.scrimId,
          status: { in: ['CONFIRMED', 'WAITLISTED'] },
          OR: [{ normalizedTeamName: normalized }, { iglDiscordId: input.iglDiscordId }],
        },
      });
      if (existingDup) {
        throw new ConflictError(
          existingDup.iglDiscordId === input.iglDiscordId
            ? 'This IGL already has an active registration or waitlist entry in this scrim.'
            : `Team "${cleanTeamName}" is already registered in this scrim.`
        );
      }

      // Check if user holds a named SlotReservation
      const personalReservation = await tx.slotReservation.findFirst({
        where: {
          scrimId: input.scrimId,
          reservedForDiscordId: input.iglDiscordId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      });

      let targetSlot = personalReservation
        ? await tx.scrimSlot.findFirst({
            where: {
              scrimId: input.scrimId,
              slotNumber: personalReservation.slotNumber,
              registrationId: null,
            },
          })
        : null;

      if (!targetSlot) {
        targetSlot = await tx.scrimSlot.findFirst({
          where: {
            scrimId: input.scrimId,
            status: 'AVAILABLE',
            isReserved: false,
          },
          orderBy: { slotNumber: 'asc' },
        });
      }

      if (!targetSlot) {
        if (!input.allowWaitlist) {
          throw new ConflictError('All public scrim slots are currently full.');
        }

        const waitlisted = await tx.scrimRegistration.create({
          data: {
            scrimId: input.scrimId,
            guildId: input.guildId,
            teamName: cleanTeamName,
            normalizedTeamName: normalized,
            iglDiscordId: input.iglDiscordId,
            contactInfo: input.contactInfo,
            roster: rosterResult.data as unknown as Prisma.InputJsonValue,
            registeredBy: input.registeredBy,
            status: 'WAITLISTED',
          },
        });

        return {
          registrationId: waitlisted.id,
          slotNumber: null,
          status: 'WAITLISTED' as const,
          teamName: cleanTeamName,
        };
      }

      const registration = await tx.scrimRegistration.create({
        data: {
          scrimId: input.scrimId,
          guildId: input.guildId,
          teamName: cleanTeamName,
          normalizedTeamName: normalized,
          iglDiscordId: input.iglDiscordId,
          contactInfo: input.contactInfo,
          roster: rosterResult.data as unknown as Prisma.InputJsonValue,
          registeredBy: input.registeredBy,
          status: 'CONFIRMED',
        },
      });

      await tx.scrimSlot.update({
        where: { id: targetSlot.id },
        data: {
          status: 'CONFIRMED',
          registrationId: registration.id,
        },
      });

      return {
        registrationId: registration.id,
        slotNumber: targetSlot.slotNumber,
        status: 'CONFIRMED' as const,
        teamName: cleanTeamName,
      };
    });

    await this.audit.log({
      guildId: input.guildId,
      actorId: input.registeredBy,
      action:
        result.status === 'WAITLISTED' ? 'SCRIM_TEAM_WAITLISTED' : 'SCRIM_TEAM_REGISTERED',
      module: 'scrims',
      targetId: input.scrimId,
      metadata: {
        slotNumber: result.slotNumber,
        teamName: result.teamName,
        iglDiscordId: input.iglDiscordId,
      },
    });

    return result;
  }

  public async reserveSlot(params: {
    guildId: string;
    scrimId: string;
    slotNumber: number;
    label: string;
    reservedForDiscordId?: string;
    actorId: string;
  }): Promise<ScrimSlot> {
    const cleanLabel = params.label.trim() || 'Reserved Slot';

    const updated = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${params.scrimId} FOR UPDATE`;
      const scrim = await tx.scrim.findUnique({ where: { id: params.scrimId } });
      if (!scrim || scrim.guildId !== params.guildId) {
        throw new NotFoundError('Scrim not found.');
      }

      const slot = await tx.scrimSlot.findUnique({
        where: { scrimId_slotNumber: { scrimId: params.scrimId, slotNumber: params.slotNumber } },
      });
      if (!slot) {
        throw new NotFoundError(`Slot #${params.slotNumber} does not exist in this scrim.`);
      }
      if (slot.status === 'CONFIRMED' && slot.registrationId) {
        throw new ConflictError(`Slot #${params.slotNumber} is already occupied by a confirmed team.`);
      }

      await tx.slotReservation.upsert({
        where: { scrimId_slotNumber: { scrimId: params.scrimId, slotNumber: params.slotNumber } },
        create: {
          scrimId: params.scrimId,
          slotNumber: params.slotNumber,
          teamName: cleanLabel,
          reservedForDiscordId: params.reservedForDiscordId,
          reservedBy: params.actorId,
        },
        update: {
          teamName: cleanLabel,
          reservedForDiscordId: params.reservedForDiscordId,
          reservedBy: params.actorId,
        },
      });

      return tx.scrimSlot.update({
        where: { id: slot.id },
        data: {
          status: 'RESERVED',
          isReserved: true,
          reservedLabel: cleanLabel,
        },
      });
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'SCRIM_SLOT_RESERVED',
      module: 'scrims',
      targetId: params.scrimId,
      metadata: { slotNumber: params.slotNumber, label: cleanLabel },
    });

    return updated;
  }

  public async assignManualSlot(params: {
    guildId: string;
    scrimId: string;
    slotNumber: number;
    teamName: string;
    iglDiscordId: string;
    roster: RosterPlayerInput[];
    actorId: string;
    contactInfo?: string;
  }): Promise<{ slotNumber: number; teamName: string; registrationId: string }> {
    const cleanTeamName = TeamNameSchema.parse(params.teamName);
    const roster = PlayerRosterSchema.parse(params.roster);
    const normalized = normalizeTeamName(cleanTeamName);

    const res = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${params.scrimId} FOR UPDATE`;
      const scrim = await tx.scrim.findUnique({ where: { id: params.scrimId } });
      if (!scrim || scrim.guildId !== params.guildId) {
        throw new NotFoundError('Scrim not found.');
      }

      const slot = await tx.scrimSlot.findUnique({
        where: { scrimId_slotNumber: { scrimId: params.scrimId, slotNumber: params.slotNumber } },
      });
      if (!slot) {
        throw new NotFoundError(`Slot #${params.slotNumber} not found.`);
      }

      if (slot.registrationId) {
        await tx.scrimRegistration.update({
          where: { id: slot.registrationId },
          data: { status: 'CANCELLED', cancelledAt: new Date() },
        });
      }

      const dup = await tx.scrimRegistration.findFirst({
        where: {
          scrimId: params.scrimId,
          status: 'CONFIRMED',
          OR: [{ normalizedTeamName: normalized }, { iglDiscordId: params.iglDiscordId }],
        },
      });
      if (dup) {
        throw new ConflictError('Team or IGL already holds a confirmed slot in this scrim.');
      }

      const reg = await tx.scrimRegistration.create({
        data: {
          scrimId: params.scrimId,
          guildId: params.guildId,
          teamName: cleanTeamName,
          normalizedTeamName: normalized,
          iglDiscordId: params.iglDiscordId,
          contactInfo: params.contactInfo,
          roster: roster as unknown as Prisma.InputJsonValue,
          registeredBy: params.actorId,
          status: 'CONFIRMED',
        },
      });

      await tx.scrimSlot.update({
        where: { id: slot.id },
        data: {
          status: 'CONFIRMED',
          registrationId: reg.id,
        },
      });

      return { slotNumber: slot.slotNumber, teamName: cleanTeamName, registrationId: reg.id };
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'SCRIM_SLOT_MANUAL_ASSIGN',
      module: 'scrims',
      targetId: params.scrimId,
      metadata: { slotNumber: res.slotNumber, teamName: res.teamName },
    });

    return res;
  }

  public async cancelClaim(params: {
    guildId: string;
    scrimId: string;
    actorId: string;
    targetSlotNumber?: number;
    adminOverride?: boolean;
  }): Promise<{
    slotNumber: number | null;
    teamName: string;
    promotedTeam?: { registrationId: string; teamName: string; iglDiscordId: string; slotNumber: number };
  }> {
    const cancelled = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Scrim" WHERE id = ${params.scrimId} FOR UPDATE`;

      let reg;
      if (params.targetSlotNumber !== undefined && params.adminOverride) {
        const slot = await tx.scrimSlot.findUnique({
          where: {
            scrimId_slotNumber: { scrimId: params.scrimId, slotNumber: params.targetSlotNumber },
          },
          include: { registration: true },
        });
        reg = slot?.registration ?? null;
      } else {
        reg = await tx.scrimRegistration.findFirst({
          where: {
            scrimId: params.scrimId,
            guildId: params.guildId,
            iglDiscordId: params.actorId,
            status: { in: ['CONFIRMED', 'WAITLISTED'] },
          },
        });
      }

      if (!reg) {
        throw new NotFoundError('No active slot or waitlist registration found to cancel.');
      }

      if (reg.status === 'WAITLISTED') {
        await tx.scrimRegistration.update({
          where: { id: reg.id },
          data: { status: 'CANCELLED', cancelledAt: new Date() },
        });
        return { slotNumber: null, teamName: reg.teamName };
      }

      const slot = await tx.scrimSlot.findUnique({
        where: { registrationId: reg.id },
      });
      if (!slot) {
        throw new NotFoundError('Associated slot record not found.');
      }

      await tx.scrimRegistration.update({
        where: { id: reg.id },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });

      // If slot is public (not reserved), promote earliest waitlisted team atomically
      if (!slot.isReserved) {
        const nextWaitlisted = await tx.scrimRegistration.findFirst({
          where: { scrimId: params.scrimId, status: 'WAITLISTED' },
          orderBy: { createdAt: 'asc' },
        });

        if (nextWaitlisted) {
          await tx.scrimRegistration.update({
            where: { id: nextWaitlisted.id },
            data: { status: 'CONFIRMED' },
          });
          await tx.scrimSlot.update({
            where: { id: slot.id },
            data: { status: 'CONFIRMED', registrationId: nextWaitlisted.id },
          });
          return {
            slotNumber: slot.slotNumber,
            teamName: reg.teamName,
            promotedTeam: {
              registrationId: nextWaitlisted.id,
              teamName: nextWaitlisted.teamName,
              iglDiscordId: nextWaitlisted.iglDiscordId,
              slotNumber: slot.slotNumber,
            },
          };
        }
      }

      await tx.scrimSlot.update({
        where: { id: slot.id },
        data: {
          status: slot.isReserved ? 'RESERVED' : 'AVAILABLE',
          registrationId: null,
        },
      });

      return { slotNumber: slot.slotNumber, teamName: reg.teamName };
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'SCRIM_SLOT_CANCELLED',
      module: 'scrims',
      targetId: params.scrimId,
      metadata: {
        slotNumber: cancelled.slotNumber,
        teamName: cancelled.teamName,
        promotedTeamName: cancelled.promotedTeam?.teamName,
      },
    });

    return cancelled;
  }

  public async getRegistrationStatus(guildId: string, scrimId: string, userId: string) {
    const scrim = await this.db.scrim.findUnique({ where: { id: scrimId } });
    if (!scrim || scrim.guildId !== guildId) {
      throw new NotFoundError('Scrim not found.');
    }

    const reg = await this.db.scrimRegistration.findFirst({
      where: {
        scrimId,
        guildId,
        iglDiscordId: userId,
        status: { in: ['CONFIRMED', 'WAITLISTED'] },
      },
      include: { slot: true },
    });

    if (!reg) {
      return { registered: false as const, scrimName: scrim.name, scrimStatus: scrim.status };
    }

    return {
      registered: true as const,
      scrimName: scrim.name,
      scrimStatus: scrim.status,
      teamName: reg.teamName,
      status: reg.status,
      slotNumber: reg.slot?.slotNumber ?? null,
    };
  }

  public async claimAvailableSlot(params: {
    guildId: string;
    scrimId: string;
    userId: string;
    teamName: string;
    allowWaitlist?: boolean;
  }): Promise<{ slotNumber: number | null; status: 'CONFIRMED' | 'WAITLISTED'; teamName: string }> {
    const res = await this.registerTeam({
      scrimId: params.scrimId,
      guildId: params.guildId,
      teamName: params.teamName,
      iglDiscordId: params.userId,
      roster: [{ ign: params.teamName, discordId: params.userId }],
      registeredBy: params.userId,
      adminOverride: false,
      allowWaitlist: params.allowWaitlist,
    });
    return { slotNumber: res.slotNumber, status: res.status, teamName: res.teamName };
  }

  public async getSlotlistView(guildId: string, scrimId: string): Promise<ScrimSlotlistView> {
    const scrim = await this.db.scrim.findUnique({ where: { id: scrimId } });
    if (!scrim || scrim.guildId !== guildId) {
      throw new NotFoundError('Scrim not found.');
    }

    const [slots, waitlist] = await Promise.all([
      this.db.scrimSlot.findMany({
        where: { scrimId },
        include: {
          registration: {
            select: {
              id: true,
              teamName: true,
              iglDiscordId: true,
              contactInfo: true,
              roster: true,
              status: true,
            },
          },
        },
        orderBy: { slotNumber: 'asc' },
      }),
      this.db.scrimRegistration.findMany({
        where: { scrimId, status: 'WAITLISTED' },
        select: { id: true, teamName: true, iglDiscordId: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    let confirmed = 0;
    let reserved = 0;
    let available = 0;
    for (const slot of slots) {
      if (slot.status === 'CONFIRMED') confirmed++;
      else if (slot.status === 'RESERVED') reserved++;
      else if (slot.status === 'AVAILABLE') available++;
    }

    return {
      scrim,
      slots,
      waitlist,
      counts: {
        total: slots.length,
        confirmed,
        reserved,
        available,
        waitlisted: waitlist.length,
      },
    };
  }

  public async updateStatus(
    guildId: string,
    scrimId: string,
    status: ScrimStatus,
    actorId: string
  ): Promise<Scrim> {
    const scrim = await this.db.scrim.findUnique({ where: { id: scrimId } });
    if (!scrim || scrim.guildId !== guildId) {
      throw new NotFoundError('Scrim not found.');
    }

    const updated = await this.db.scrim.update({
      where: { id: scrimId },
      data: { status },
    });

    await this.audit.log({
      guildId,
      actorId,
      action: `SCRIM_STATUS_${status}`,
      module: 'scrims',
      targetId: scrimId,
    });

    return updated;
  }

  public async updateSettings(params: {
    guildId: string;
    scrimId: string;
    actorId: string;
    matchInfo?: string;
    minPlayersPerTeam?: number;
    maxPlayersPerTeam?: number;
    requiredRoleId?: string | null;
    regClosesAt?: Date;
    timezone?: string;
  }): Promise<Scrim> {
    const scrim = await this.db.scrim.findUnique({ where: { id: params.scrimId } });
    if (!scrim || scrim.guildId !== params.guildId) {
      throw new NotFoundError('Scrim not found.');
    }

    const updated = await this.db.scrim.update({
      where: { id: params.scrimId },
      data: {
        ...(params.matchInfo !== undefined ? { matchInfo: params.matchInfo } : {}),
        ...(params.minPlayersPerTeam !== undefined
          ? { minPlayersPerTeam: params.minPlayersPerTeam }
          : {}),
        ...(params.maxPlayersPerTeam !== undefined
          ? { maxPlayersPerTeam: params.maxPlayersPerTeam }
          : {}),
        ...(params.requiredRoleId !== undefined
          ? {
              requiredRoleId: params.requiredRoleId,
              requiredRoleIds: params.requiredRoleId ? [params.requiredRoleId] : [],
            }
          : {}),
        ...(params.regClosesAt !== undefined ? { regClosesAt: params.regClosesAt } : {}),
        ...(params.timezone !== undefined ? { timezone: params.timezone } : {}),
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'SCRIM_SETTINGS_UPDATED',
      module: 'scrims',
      targetId: params.scrimId,
    });

    return updated;
  }

  public async deleteScrim(guildId: string, scrimId: string, actorId: string): Promise<void> {
    const scrim = await this.db.scrim.findUnique({ where: { id: scrimId } });
    if (!scrim || scrim.guildId !== guildId) {
      throw new NotFoundError('Scrim not found.');
    }

    await this.db.scrim.delete({ where: { id: scrimId } });
    await this.audit.log({
      guildId,
      actorId,
      action: 'SCRIM_DELETED',
      module: 'scrims',
      targetId: scrimId,
      metadata: { name: scrim.name },
    });
  }

  public async ban(params: {
    guildId: string;
    actorId: string;
    discordId?: string;
    teamTag?: string;
    reason: string;
    days?: number;
  }) {
    if (!params.discordId && !params.teamTag) {
      throw new ValidationError('Provide either a Discord user or a team tag to ban.');
    }
    const expiresAt = params.days
      ? new Date(Date.now() + params.days * 24 * 60 * 60 * 1000)
      : null;

    const ban = await this.db.scrimBan.create({
      data: {
        guildId: params.guildId,
        discordId: params.discordId,
        teamTag: params.teamTag,
        reason: params.reason,
        bannedBy: params.actorId,
        expiresAt,
        active: true,
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'SCRIM_BAN_CREATED',
      module: 'scrims',
      targetId: ban.id,
      metadata: { discordId: params.discordId, teamTag: params.teamTag, reason: params.reason },
    });

    return ban;
  }

  public async unban(params: {
    guildId: string;
    actorId: string;
    discordId?: string;
    teamTag?: string;
  }): Promise<number> {
    if (!params.discordId && !params.teamTag) {
      throw new ValidationError('Provide either a Discord user or a team tag to unban.');
    }

    const res = await this.db.scrimBan.updateMany({
      where: {
        guildId: params.guildId,
        active: true,
        ...(params.discordId ? { discordId: params.discordId } : {}),
        ...(params.teamTag ? { teamTag: { equals: params.teamTag, mode: 'insensitive' } } : {}),
      },
      data: { active: false },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'SCRIM_BAN_REVOKED',
      module: 'scrims',
      metadata: { discordId: params.discordId, teamTag: params.teamTag, count: res.count },
    });

    return res.count;
  }

  public async getHistory(guildId: string, limit = 10) {
    return this.db.scrim.findMany({
      where: { guildId },
      orderBy: { scheduledAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 25),
      include: {
        _count: {
          select: {
            registrations: { where: { status: 'CONFIRMED' } },
          },
        },
      },
    });
  }
}
