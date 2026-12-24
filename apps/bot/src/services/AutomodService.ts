import type { Prisma, PrismaClient } from '@infa-qt/db';
import type { AuditService } from './AuditService.js';

export interface AutomodRulesConfig {
  antiInvite: boolean;
  maxMentions: number;
  blockedWords: string[];
  exemptRoleIds: string[];
}

export const DEFAULT_AUTOMOD_CONFIG: AutomodRulesConfig = {
  antiInvite: true,
  maxMentions: 6,
  blockedWords: [],
  exemptRoleIds: [],
};

const DISCORD_INVITE_REGEX = /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord\.com\/invite)\/[a-zA-Z0-9-]+/i;

export function parseAutomodConfig(raw: Prisma.JsonValue | null | undefined): AutomodRulesConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_AUTOMOD_CONFIG };
  }
  const obj = raw as Partial<AutomodRulesConfig>;
  return {
    antiInvite: obj.antiInvite ?? DEFAULT_AUTOMOD_CONFIG.antiInvite,
    maxMentions: typeof obj.maxMentions === 'number' ? obj.maxMentions : DEFAULT_AUTOMOD_CONFIG.maxMentions,
    blockedWords: Array.isArray(obj.blockedWords) ? obj.blockedWords.map(String) : [],
    exemptRoleIds: Array.isArray(obj.exemptRoleIds) ? obj.exemptRoleIds.map(String) : [],
  };
}

export function evaluateMessageAgainstAutomod(
  content: string,
  mentionCount: number,
  memberRoleIds: string[],
  config: AutomodRulesConfig
): { violated: boolean; reason?: string } {
  if (config.exemptRoleIds.some((r) => memberRoleIds.includes(r))) {
    return { violated: false };
  }

  if (config.antiInvite && DISCORD_INVITE_REGEX.test(content)) {
    return { violated: true, reason: 'Unauthorized Discord invite link detected.' };
  }

  if (config.maxMentions > 0 && mentionCount > config.maxMentions) {
    return {
      violated: true,
      reason: `Excessive mentions (${mentionCount} > limit ${config.maxMentions}).`,
    };
  }

  const lower = content.toLowerCase();
  for (const word of config.blockedWords) {
    const clean = word.trim().toLowerCase();
    if (clean && lower.includes(clean)) {
      return { violated: true, reason: 'Blocked keyword/phrase detected.' };
    }
  }

  return { violated: false };
}

export class AutomodService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService
  ) {}

  public async setEnabled(guildId: string, enabled: boolean, actorId: string) {
    const settings = await this.db.guildSettings.upsert({
      where: { guildId },
      create: { guildId, automodEnabled: enabled },
      update: { automodEnabled: enabled },
    });

    await this.audit.log({
      guildId,
      actorId,
      action: enabled ? 'AUTOMOD_ENABLED' : 'AUTOMOD_DISABLED',
      module: 'moderation',
    });

    return settings;
  }

  public async updateConfig(
    guildId: string,
    patch: Partial<AutomodRulesConfig>,
    actorId: string
  ) {
    const existing = await this.db.guildSettings.findUnique({ where: { guildId } });
    const current = parseAutomodConfig(existing?.automodConfig);
    const merged: AutomodRulesConfig = {
      ...current,
      ...patch,
    };

    const settings = await this.db.guildSettings.upsert({
      where: { guildId },
      create: { guildId, automodConfig: merged as unknown as Prisma.InputJsonValue },
      update: { automodConfig: merged as unknown as Prisma.InputJsonValue },
    });

    await this.audit.log({
      guildId,
      actorId,
      action: 'AUTOMOD_CONFIG_UPDATED',
      module: 'moderation',
      metadata: merged as unknown as Record<string, unknown>,
    });

    return { settings, config: merged };
  }

  public async checkMessage(params: {
    guildId: string;
    userId: string;
    content: string;
    mentionCount: number;
    memberRoleIds: string[];
  }) {
    const settings = await this.db.guildSettings.findUnique({
      where: { guildId: params.guildId },
    });
    if (!settings?.automodEnabled) {
      return { violated: false as const, modLogChannelId: settings?.modLogChannelId ?? null };
    }

    const config = parseAutomodConfig(settings.automodConfig);
    const result = evaluateMessageAgainstAutomod(
      params.content,
      params.mentionCount,
      params.memberRoleIds,
      config
    );

    if (result.violated) {
      await this.audit.log({
        guildId: params.guildId,
        actorId: params.userId,
        action: 'AUTOMOD_TRIGGERED',
        module: 'moderation',
        metadata: { reason: result.reason },
      });
    }

    return {
      ...result,
      modLogChannelId: settings.modLogChannelId ?? null,
    };
  }
}
