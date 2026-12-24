import type { PrismaClient, Scrim, ScrimConfig } from '@infa-qt/db';
import {
  ConflictError,
  DiscordSnowflakeSchema,
  NotFoundError,
  ValidationError,
} from '@infa-qt/shared';
import { z } from 'zod';
import type { AuditService } from './AuditService.js';
import type { ScrimService } from './ScrimService.js';

export const CreateScrimConfigSchema = z.object({
  guildId: DiscordSnowflakeSchema,
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).optional(),
  registrationChannelIds: z.array(DiscordSnowflakeSchema).min(1).max(10),
  slotlistChannelId: DiscordSnowflakeSchema,
  defaultMaxSlots: z.number().int().min(2).max(100).default(20),
  reservedSlotsCount: z.number().int().min(0).max(50).default(0),
  minPlayersPerTeam: z.number().int().min(1).max(6).default(4),
  maxPlayersPerTeam: z.number().int().min(1).max(6).default(5),
  requiredRoleIds: z.array(DiscordSnowflakeSchema).default([]),
  customRegMessage: z.string().trim().max(1000).optional(),
  autoAllocate: z.boolean().default(true),
  timezone: z.string().trim().min(2).max(50).default('Asia/Kolkata'),
  createdBy: DiscordSnowflakeSchema,
});

export class UScrimService {
  constructor(
    private readonly db: PrismaClient,
    private readonly scrims: ScrimService,
    private readonly audit: AuditService
  ) {}

  public async createConfig(rawInput: unknown): Promise<ScrimConfig> {
    const parsed = CreateScrimConfigSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
      );
    }

    const input = parsed.data;
    if (input.reservedSlotsCount >= input.defaultMaxSlots) {
      throw new ValidationError('Reserved slots must be strictly less than defaultMaxSlots.');
    }
    if (input.minPlayersPerTeam > input.maxPlayersPerTeam) {
      throw new ValidationError('minPlayersPerTeam cannot exceed maxPlayersPerTeam.');
    }

    const existing = await this.db.scrimConfig.findUnique({
      where: { guildId_name: { guildId: input.guildId, name: input.name } },
    });
    if (existing) {
      throw new ConflictError(`A scrim configuration named "${input.name}" already exists.`);
    }

    const created = await this.db.scrimConfig.create({
      data: {
        guildId: input.guildId,
        name: input.name,
        description: input.description,
        registrationChannelIds: input.registrationChannelIds,
        slotlistChannelId: input.slotlistChannelId,
        defaultMaxSlots: input.defaultMaxSlots,
        reservedSlotsCount: input.reservedSlotsCount,
        minPlayersPerTeam: input.minPlayersPerTeam,
        maxPlayersPerTeam: input.maxPlayersPerTeam,
        requiredRoleIds: input.requiredRoleIds,
        customRegMessage: input.customRegMessage,
        autoAllocate: input.autoAllocate,
        timezone: input.timezone,
        createdBy: input.createdBy,
      },
    });

    await this.audit.log({
      guildId: input.guildId,
      actorId: input.createdBy,
      action: 'USCRIM_CONFIG_CREATED',
      module: 'uscrims',
      targetId: created.id,
      metadata: {
        name: created.name,
        channels: created.registrationChannelIds.length,
        defaultMaxSlots: created.defaultMaxSlots,
      },
    });

    return created;
  }

  public async listConfigs(guildId: string): Promise<ScrimConfig[]> {
    return this.db.scrimConfig.findMany({
      where: { guildId },
      orderBy: { createdAt: 'desc' },
    });
  }

  public async getConfig(guildId: string, configId: string): Promise<ScrimConfig> {
    const cfg = await this.db.scrimConfig.findUnique({ where: { id: configId } });
    if (!cfg || cfg.guildId !== guildId) {
      throw new NotFoundError('Ultimate Scrims configuration not found.');
    }
    return cfg;
  }

  public async toggleConfig(guildId: string, configId: string, actorId: string): Promise<ScrimConfig> {
    const cfg = await this.getConfig(guildId, configId);
    const updated = await this.db.scrimConfig.update({
      where: { id: cfg.id },
      data: { active: !cfg.active },
    });

    await this.audit.log({
      guildId,
      actorId,
      action: updated.active ? 'USCRIM_CONFIG_ENABLED' : 'USCRIM_CONFIG_DISABLED',
      module: 'uscrims',
      targetId: cfg.id,
    });

    return updated;
  }

  public async updateConfig(params: {
    guildId: string;
    configId: string;
    actorId: string;
    defaultMaxSlots?: number;
    reservedSlotsCount?: number;
    customRegMessage?: string | null;
    registrationChannelIds?: string[];
    requiredRoleIds?: string[];
  }): Promise<ScrimConfig> {
    const cfg = await this.getConfig(params.guildId, params.configId);
    const nextMax = params.defaultMaxSlots ?? cfg.defaultMaxSlots;
    const nextReserved = params.reservedSlotsCount ?? cfg.reservedSlotsCount;
    if (nextReserved >= nextMax) {
      throw new ValidationError('Reserved slots must be strictly less than defaultMaxSlots.');
    }

    const updated = await this.db.scrimConfig.update({
      where: { id: cfg.id },
      data: {
        ...(params.defaultMaxSlots !== undefined ? { defaultMaxSlots: params.defaultMaxSlots } : {}),
        ...(params.reservedSlotsCount !== undefined
          ? { reservedSlotsCount: params.reservedSlotsCount }
          : {}),
        ...(params.customRegMessage !== undefined
          ? { customRegMessage: params.customRegMessage }
          : {}),
        ...(params.registrationChannelIds !== undefined
          ? { registrationChannelIds: params.registrationChannelIds }
          : {}),
        ...(params.requiredRoleIds !== undefined ? { requiredRoleIds: params.requiredRoleIds } : {}),
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'USCRIM_CONFIG_UPDATED',
      module: 'uscrims',
      targetId: cfg.id,
    });

    return updated;
  }

  public async deleteConfig(guildId: string, configId: string, actorId: string): Promise<void> {
    const cfg = await this.getConfig(guildId, configId);
    await this.db.scrimConfig.delete({ where: { id: cfg.id } });
    await this.audit.log({
      guildId,
      actorId,
      action: 'USCRIM_CONFIG_DELETED',
      module: 'uscrims',
      targetId: cfg.id,
      metadata: { name: cfg.name },
    });
  }

  public async launchScrimFromConfig(params: {
    guildId: string;
    configId: string;
    actorId: string;
    scheduledAt: Date;
    closeMinutesBefore?: number;
    overrideName?: string;
  }): Promise<{ scrim: Scrim; config: ScrimConfig }> {
    const config = await this.getConfig(params.guildId, params.configId);
    if (!config.active) {
      throw new ConflictError(`Configuration "${config.name}" is currently paused.`);
    }

    const closeMins = params.closeMinutesBefore ?? 30;
    const regClosesAt = new Date(params.scheduledAt.getTime() - closeMins * 60_000);
    const primaryRegChannel = config.registrationChannelIds[0] ?? config.slotlistChannelId;

    const scrim = await this.scrims.createScrim({
      guildId: params.guildId,
      configId: config.id,
      name: params.overrideName ?? `${config.name} Lobby`,
      timezone: config.timezone,
      scheduledAt: params.scheduledAt,
      regClosesAt,
      maxSlots: config.defaultMaxSlots,
      reservedSlotsCount: config.reservedSlotsCount,
      minPlayersPerTeam: config.minPlayersPerTeam,
      maxPlayersPerTeam: config.maxPlayersPerTeam,
      requiredRoleIds: config.requiredRoleIds,
      registrationChannelId: primaryRegChannel,
      slotlistChannelId: config.slotlistChannelId,
      matchInfo: config.customRegMessage ?? config.description ?? undefined,
      createdBy: params.actorId,
    });

    return { scrim, config };
  }
}
