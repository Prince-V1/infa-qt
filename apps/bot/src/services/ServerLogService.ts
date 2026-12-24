import {
  AuditLogEvent,
  ChannelType,
  PermissionFlagsBits,
  type EmbedBuilder,
  type Guild,
  type GuildBan,
  type GuildChannel,
  type GuildEmoji,
  type GuildMember,
  type Message,
  type MessageReaction,
  type DMChannel,
  type OverwriteResolvable,
  type PartialGuildMember,
  type PartialMessage,
  type PartialMessageReaction,
  type PartialUser,
  type Role,
  type User,
  type VoiceState,
} from 'discord.js';
import type { PrismaClient } from '@infa-qt/db';
import { EmbedFactory } from '../embeds/EmbedFactory.js';

export type LogChannelKey =
  | 'messageLogChannelId'
  | 'memberLogChannelId'
  | 'channelLogChannelId'
  | 'roleLogChannelId'
  | 'voiceLogChannelId'
  | 'emojiLogChannelId'
  | 'reactionLogChannelId'
  | 'securityLogChannelId';

export const LOG_CHANNEL_SPECS: Array<{ key: LogChannelKey; name: string; label: string; topic: string }> = [
  { key: 'messageLogChannelId', name: 'message-logs', label: 'Message Logs', topic: 'Edited, deleted, and bulk-deleted messages' },
  { key: 'memberLogChannelId', name: 'member-moderation-logs', label: 'Member Moderation Logs', topic: 'Joins, leaves, kicks, bans, unbans, and timeouts' },
  { key: 'channelLogChannelId', name: 'channel-logs', label: 'Channel Logs', topic: 'Channel creations, edits, and deletions' },
  { key: 'roleLogChannelId', name: 'role-logs', label: 'Role Logs', topic: 'Role additions, removals, creations, updates, and deletions' },
  { key: 'voiceLogChannelId', name: 'voice-logs', label: 'Voice Logs', topic: 'Voice channel joins, switches, exits, and stay durations' },
  { key: 'emojiLogChannelId', name: 'emoji-logs', label: 'Emoji Logs', topic: 'Custom server emoji creations, renames, and deletions' },
  { key: 'reactionLogChannelId', name: 'reaction-logs', label: 'Reaction Logs', topic: 'Message reaction additions and removals' },
  { key: 'securityLogChannelId', name: 'system-logs', label: 'System Logs', topic: 'System events, security burst alerts, unauthorized commands, and bot additions' },
];

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function sanitizeLogText(raw: string | null | undefined, max = 900): string {
  if (!raw || !raw.trim()) return '*[empty or uncached]*';
  return raw
    .replace(/@everyone/g, '@\u200beveryone')
    .replace(/@here/g, '@\u200bhere')
    .replace(/```/g, '`\u200b`\u200b`')
    .slice(0, max);
}

export class VoiceSessionTracker {
  private readonly sessions = new Map<string, { channelId: string; channelName: string; joinedAt: number }>();

  private key(guildId: string, userId: string): string {
    return `${guildId}:${userId}`;
  }

  public join(guildId: string, userId: string, channelId: string, channelName: string, now = Date.now()): void {
    this.sessions.set(this.key(guildId, userId), { channelId, channelName, joinedAt: now });
  }

  public leave(guildId: string, userId: string, now = Date.now()): { durationMs: number; channelName: string } | null {
    const k = this.key(guildId, userId);
    const prev = this.sessions.get(k);
    this.sessions.delete(k);
    if (!prev) return null;
    return { durationMs: Math.max(0, now - prev.joinedAt), channelName: prev.channelName };
  }

  public switch(
    guildId: string,
    userId: string,
    newChannelId: string,
    newChannelName: string,
    now = Date.now()
  ): { previousDurationMs: number; previousChannelName: string } | null {
    const k = this.key(guildId, userId);
    const prev = this.sessions.get(k);
    this.sessions.set(k, { channelId: newChannelId, channelName: newChannelName, joinedAt: now });
    if (!prev) return null;
    return { previousDurationMs: Math.max(0, now - prev.joinedAt), previousChannelName: prev.channelName };
  }
}

export class SecurityBurstDetector {
  private readonly buckets = new Map<string, number[]>();

  public record(
    guildId: string,
    actorId: string,
    action: string,
    threshold = 3,
    windowMs = 30_000,
    now = Date.now()
  ): { triggered: boolean; count: number } {
    const key = `${guildId}:${actorId}:${action}`;
    const hits = (this.buckets.get(key) ?? []).filter((t) => now - t < windowMs);
    hits.push(now);
    this.buckets.set(key, hits);
    return { triggered: hits.length >= threshold, count: hits.length };
  }
}

interface CachedMessageSnapshot {
  authorId: string;
  authorTag: string;
  channelId: string;
  content: string;
  attachments: string[];
  isBot: boolean;
}

export class MessageCache {
  private readonly store = new Map<string, CachedMessageSnapshot>();
  private readonly maxEntries = 10_000;

  public set(msg: Message | PartialMessage): void {
    if (!msg.id || !msg.channelId || !msg.guildId) return;
    if (msg.author?.bot) return;
    const content = msg.content ?? '';
    const attachments = msg.attachments ? [...msg.attachments.values()].map((a) => a.name || a.url) : [];
    // Refresh insertion order for simple LRU eviction
    if (this.store.has(msg.id)) this.store.delete(msg.id);
    this.store.set(msg.id, {
      authorId: msg.author?.id ?? '',
      authorTag: msg.author?.tag ?? msg.author?.username ?? 'Unknown',
      channelId: msg.channelId,
      content,
      attachments,
      isBot: Boolean(msg.author?.bot),
    });
    if (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
  }

  public get(messageId: string): CachedMessageSnapshot | undefined {
    return this.store.get(messageId);
  }

  public delete(messageId: string): CachedMessageSnapshot | undefined {
    const prev = this.store.get(messageId);
    if (prev) this.store.delete(messageId);
    return prev;
  }
}

export class ServerLogService {
  public readonly voiceTracker = new VoiceSessionTracker();
  public readonly burstDetector = new SecurityBurstDetector();
  public readonly messageCache = new MessageCache();
  private readonly seenDeleteAuditCounts = new Map<string, number>();
  private readonly settingsCache = new Map<string, { expiresAt: number; data: Record<LogChannelKey, string | null> }>();

  constructor(private readonly db: PrismaClient) {}

  public invalidateCache(guildId: string): void {
    this.settingsCache.delete(guildId);
  }

  public async getLogChannels(guildId: string): Promise<Record<LogChannelKey, string | null>> {
    const cached = this.settingsCache.get(guildId);
    if (cached && cached.expiresAt > Date.now()) return cached.data;

    const s = await this.db.guildSettings.findUnique({ where: { guildId } }).catch(() => null);
    const data: Record<LogChannelKey, string | null> = {
      messageLogChannelId: s?.messageLogChannelId ?? null,
      memberLogChannelId: s?.memberLogChannelId ?? null,
      channelLogChannelId: s?.channelLogChannelId ?? null,
      roleLogChannelId: s?.roleLogChannelId ?? null,
      voiceLogChannelId: s?.voiceLogChannelId ?? null,
      emojiLogChannelId: s?.emojiLogChannelId ?? null,
      reactionLogChannelId: s?.reactionLogChannelId ?? null,
      securityLogChannelId: s?.securityLogChannelId ?? null,
    };
    this.settingsCache.set(guildId, { expiresAt: Date.now() + 5 * 60_000, data });
    return data;
  }

  private buildPrivateOverwrites(
    guild: Guild,
    botId: string,
    roleIds: string[],
    userIds: string[]
  ): OverwriteResolvable[] {
    const uniqueRoles = Array.from(new Set(roleIds)).filter((id) => id !== guild.roles.everyone.id && guild.roles.cache.has(id));
    const uniqueUsers = Array.from(new Set(userIds));

    return [
      // Hide private logs category & all channels from @everyone
      {
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      // Bot keeps full access inside log suite
      {
        id: botId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      // Selected viewer roles (read-only)
      ...uniqueRoles.map((id) => ({
        id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
        deny: [PermissionFlagsBits.SendMessages],
      })),
      // Selected viewer users (read-only)
      ...uniqueUsers.map((id) => ({
        id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
        deny: [PermissionFlagsBits.SendMessages],
      })),
    ];
  }

  public async setupPrivateLogSuite(
    guild: Guild,
    actorId: string,
    options?: { viewerRoleIds?: string[]; viewerUserIds?: string[] }
  ): Promise<{
    categoryId: string;
    channels: Record<LogChannelKey, string>;
    viewerRoleIds: string[];
    viewerUserIds: string[];
  }> {
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
      throw new Error('Missing "Manage Channels" permission. Enable it for INFA QT in Server Settings → Roles.');
    }

    const settings = await this.db.guildSettings.findUnique({ where: { guildId: guild.id } });
    const viewerRoleIds = Array.from(
      new Set([
        ...(settings?.logViewerRoleIds ?? []),
        ...(settings?.adminRoleIds ?? []),
        ...(options?.viewerRoleIds ?? []),
      ])
    ).filter((id) => id !== guild.roles.everyone.id && guild.roles.cache.has(id));

    const viewerUserIds = Array.from(
      new Set([
        ...(settings?.logViewerUserIds ?? []),
        ...(options?.viewerUserIds ?? []),
        actorId,
      ])
    );

    const canManageOverwrites =
      me.permissions.has(PermissionFlagsBits.ManageRoles) ||
      me.permissions.has(PermissionFlagsBits.Administrator);
    const overwrites = canManageOverwrites
      ? this.buildPrivateOverwrites(guild, me.id, viewerRoleIds, viewerUserIds)
      : undefined;

    // Step 1: Verify existing private category or CREATE PRIVATE CATEGORY FIRST
    let category: GuildChannel | null = null;
    if (settings?.logCategoryId) {
      const fetched =
        guild.channels.cache.get(settings.logCategoryId) ??
        (await guild.channels.fetch(settings.logCategoryId).catch(() => null));
      if (fetched && fetched.type === ChannelType.GuildCategory) {
        category = fetched as GuildChannel;
        if (overwrites) {
          await category.permissionOverwrites.set(overwrites).catch(() => undefined);
        }
      }
    }

    let createdNewCategory = false;
    if (!category) {
      category = await guild.channels.create({
        name: 'INFA QT — SERVER LOGS',
        type: ChannelType.GuildCategory,
        ...(overwrites ? { permissionOverwrites: overwrites } : {}),
        reason: `INFA QT private server logs setup by ${actorId}`,
      });
      createdNewCategory = true;
    }

    // Ensure Discord propagates the newly created category before adding child channels
    if (createdNewCategory) {
      await new Promise((r) => setTimeout(r, 900));
      await guild.channels.fetch(category.id).catch(() => undefined);
    }

    // Step 2: Create all 8 private channels strictly UNDER the category
    const createChild = async (spec: (typeof LOG_CHANNEL_SPECS)[number]) => {
      const existingId = settings?.[spec.key];
      if (existingId) {
        const existingCh =
          guild.channels.cache.get(existingId) ??
          (await guild.channels.fetch(existingId).catch(() => null));
        if (existingCh && existingCh.type === ChannelType.GuildText) {
          if (existingCh.parentId !== category!.id) {
            await existingCh.setParent(category!.id, { lockPermissions: false }).catch(() => undefined);
          }
          if (overwrites) {
            await existingCh.permissionOverwrites.set(overwrites).catch(() => undefined);
          }
          return [spec.key, existingCh.id] as const;
        }
      }

      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          const ch = await guild.channels.create({
            name: spec.name,
            type: ChannelType.GuildText,
            parent: category!.id,
            topic: spec.topic,
            ...(overwrites ? { permissionOverwrites: overwrites } : {}),
            reason: `INFA QT private server logs setup by ${actorId}`,
          });
          return [spec.key, ch.id] as const;
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (attempt < 4 && msg.includes('CHANNEL_PARENT_INVALID')) {
            await new Promise((r) => setTimeout(r, 700 * attempt));
            continue;
          }
          throw err;
        }
      }
      throw new Error(`Could not create #${spec.name} under private log category.`);
    };

    // Create in small batches of 2 so Discord never rejects parent_id or rate-limits
    const entries: Array<readonly [LogChannelKey, string]> = [];
    for (let i = 0; i < LOG_CHANNEL_SPECS.length; i += 2) {
      const batch = LOG_CHANNEL_SPECS.slice(i, i + 2);
      const batchRes = await Promise.all(batch.map((spec) => createChild(spec)));
      entries.push(...batchRes);
    }

    const channels = Object.fromEntries(entries) as Record<LogChannelKey, string>;

    await this.db.guildSettings.upsert({
      where: { guildId: guild.id },
      update: {
        logCategoryId: category.id,
        logViewerRoleIds: viewerRoleIds,
        logViewerUserIds: viewerUserIds,
        ...channels,
      },
      create: {
        guildId: guild.id,
        logCategoryId: category.id,
        logViewerRoleIds: viewerRoleIds,
        logViewerUserIds: viewerUserIds,
        ...channels,
      },
    });
    this.invalidateCache(guild.id);

    await this.db.auditLog.create({
      data: {
        guildId: guild.id,
        actorId,
        action: 'SERVER_LOGS_CONFIGURED',
        module: 'settings',
        targetId: category.id,
        metadata: { channels, viewerRoleIds, viewerUserIds },
      },
    });

    return { categoryId: category.id, channels, viewerRoleIds, viewerUserIds };
  }

  public async updateViewerAccess(
    guild: Guild,
    actorId: string,
    change: { addRoleId?: string; removeRoleId?: string; addUserId?: string; removeUserId?: string }
  ): Promise<{ viewerRoleIds: string[]; viewerUserIds: string[] }> {
    const settings = await this.db.guildSettings.findUnique({ where: { guildId: guild.id } });
    if (!settings?.logCategoryId) {
      throw new Error('Server logs are not set up yet. Run `/serverlogs setup` first.');
    }

    const roleSet = new Set(settings.logViewerRoleIds ?? []);
    const userSet = new Set(settings.logViewerUserIds ?? []);
    if (change.addRoleId) roleSet.add(change.addRoleId);
    if (change.removeRoleId) roleSet.delete(change.removeRoleId);
    if (change.addUserId) userSet.add(change.addUserId);
    if (change.removeUserId) userSet.delete(change.removeUserId);

    const viewerRoleIds = [...roleSet];
    const viewerUserIds = [...userSet];
    const botId = guild.members.me?.id ?? guild.client.user.id;
    const overwrites = this.buildPrivateOverwrites(guild, botId, viewerRoleIds, viewerUserIds);

    const channelIds = [
      settings.logCategoryId,
      ...LOG_CHANNEL_SPECS.map((s) => settings[s.key]).filter((x): x is string => Boolean(x)),
    ];

    await Promise.all(
      channelIds.map(async (id) => {
        const ch = guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null));
        if (ch && 'permissionOverwrites' in ch) {
          await ch.permissionOverwrites.set(overwrites).catch(() => undefined);
        }
      })
    );

    await this.db.guildSettings.update({
      where: { guildId: guild.id },
      data: { logViewerRoleIds: viewerRoleIds, logViewerUserIds: viewerUserIds },
    });
    this.invalidateCache(guild.id);

    await this.db.auditLog.create({
      data: {
        guildId: guild.id,
        actorId,
        action: 'SERVER_LOG_ACCESS_UPDATED',
        module: 'settings',
        metadata: { viewerRoleIds, viewerUserIds },
      },
    });

    return { viewerRoleIds, viewerUserIds };
  }

  public async sendLog(guild: Guild, key: LogChannelKey, embed: EmbedBuilder): Promise<void> {
    const channels = await this.getLogChannels(guild.id);
    const channelId = channels[key];
    if (!channelId) return;
    const ch =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId).catch(() => null));
    if (!ch || !ch.isTextBased() || !('send' in ch)) return;

    await ch.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => undefined);
  }

  public async fetchAuditActor(
    guild: Guild,
    type: AuditLogEvent,
    targetId?: string
  ): Promise<{ id: string; tag: string; reason: string | null } | null> {
    try {
      if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null;
      const logs = await guild.fetchAuditLogs({ type, limit: 5 });
      const now = Date.now();
      const entry = logs.entries.find((e) => {
        const recent = now - e.createdTimestamp < 12_000;
        if (!recent) return false;
        if (!targetId) return true;
        return (e.target as { id?: string } | null)?.id === targetId;
      });
      if (!entry?.executor) return null;
      return {
        id: entry.executor.id,
        tag: entry.executor.tag ?? entry.executor.username ?? entry.executor.id,
        reason: entry.reason ?? null,
      };
    } catch {
      return null;
    }
  }

  private async flagSecurityBurst(guild: Guild, actorId: string, actionLabel: string): Promise<void> {
    const burst = this.burstDetector.record(guild.id, actorId, actionLabel, 3, 30_000);
    if (!burst.triggered) return;

    const embed = EmbedFactory.error(
      'System Security Alert — Rapid Actions Detected',
      `<@${actorId}> performed **${burst.count}x ${actionLabel}** within 30 seconds.\nInspect Discord Audit Log immediately.`
    );
    await this.sendLog(guild, 'securityLogChannelId', embed);
    await this.db.auditLog
      .create({
        data: { guildId: guild.id, actorId, action: 'SECURITY_BURST_ALERT', module: 'moderation', metadata: { actionLabel, count: burst.count } },
      })
      .catch(() => undefined);
  }

  // ---- Event Loggers ----

  public async logMessageSent(msg: Message): Promise<void> {
    if (!msg.guild || msg.author?.bot) return;
    // Never log messages sent inside any log channel (prevents infinite loops!)
    const channels = await this.getLogChannels(msg.guild.id);
    if (Object.values(channels).includes(msg.channelId)) return;

    const attachments = msg.attachments?.size
      ? [...msg.attachments.values()].map((a) => a.name || a.url)
      : [];
    const text = msg.content?.trim() ?? '';
    if (!text && attachments.length === 0) return;

    const embed = EmbedFactory.create({
      title: 'Message Sent',
      tone: 'brand',
    }).addFields(
      { name: 'Author', value: `<@${msg.author.id}> (\`${msg.author.id}\`)`, inline: true },
      { name: 'Channel', value: `<#${msg.channelId}>`, inline: true },
      { name: 'Content', value: sanitizeLogText(text || '[attachment only]', 900) }
    );
    if (attachments.length > 0) {
      embed.addFields({ name: 'Attachments', value: sanitizeLogText(attachments.join(', '), 400) });
    }
    embed.addFields({ name: 'Jump', value: `[View message](${msg.url})`, inline: true });
    await this.sendLog(msg.guild, 'messageLogChannelId', embed);
  }

  private async fetchMessageDeleteExecutor(
    guild: Guild,
    channelId: string,
    targetAuthorId?: string
  ): Promise<{ id: string; tag: string; isBot: boolean } | null> {
    try {
      if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null;
      // Discord writes the Audit Log entry slightly after firing MESSAGE_DELETE
      await new Promise((r) => setTimeout(r, 450));
      const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MessageDelete, limit: 8 });
      const now = Date.now();

      for (const entry of logs.entries.values()) {
        const targetId = (entry.target as { id?: string } | null)?.id;
        const extra = entry.extra as { channel?: { id?: string }; count?: number } | null;
        if (targetAuthorId && targetId && targetId !== targetAuthorId) continue;
        if (extra?.channel?.id && extra.channel.id !== channelId) continue;

        const currentCount = typeof extra?.count === 'number' ? extra.count : 1;
        const prevCount = this.seenDeleteAuditCounts.get(entry.id);
        const countIncreased = prevCount !== undefined && currentCount > prevCount;
        const isBrandNew = prevCount === undefined && now - entry.createdTimestamp < 12_000;

        this.seenDeleteAuditCounts.set(entry.id, currentCount);

        if ((countIncreased || isBrandNew) && entry.executor) {
          return {
            id: entry.executor.id,
            tag: entry.executor.tag ?? entry.executor.username ?? entry.executor.id,
            isBot: Boolean(entry.executor.bot),
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  public async logMessageDelete(msg: Message | PartialMessage): Promise<void> {
    if (!msg.guild) return;
    // Skip deletes inside log channels to avoid noisy loops
    const channels = await this.getLogChannels(msg.guild.id);
    if (Object.values(channels).includes(msg.channelId)) return;

    const cached = this.messageCache.delete(msg.id);
    if (msg.author?.bot || cached?.isBot) return;

    const authorId = msg.author?.id || cached?.authorId || '';
    const content = msg.content || cached?.content || '';
    const liveAttachments = msg.attachments?.size
      ? [...msg.attachments.values()].map((a) => a.name || a.url)
      : [];
    const attachments = liveAttachments.length > 0 ? liveAttachments : (cached?.attachments ?? []);

    const executor = await this.fetchMessageDeleteExecutor(msg.guild, msg.channelId, authorId || undefined);

    let deletedByValue: string;
    if (!executor || (authorId && executor.id === authorId)) {
      deletedByValue = authorId
        ? `Own (<@${authorId}> • \`${authorId}\`)`
        : 'Own (Author / Self)';
    } else if (executor.isBot) {
      deletedByValue = `Bot (<@${executor.id}> • \`${executor.id}\`)`;
    } else {
      deletedByValue = `User (<@${executor.id}> • \`${executor.id}\`)`;
    }

    const embed = EmbedFactory.error('Message Deleted').addFields(
      { name: 'Author', value: authorId ? `<@${authorId}> (\`${authorId}\`)` : 'Unknown (sent before restart)', inline: true },
      { name: 'Channel', value: `<#${msg.channelId}>`, inline: true },
      { name: 'Deleted By', value: deletedByValue, inline: true },
      { name: 'Deleted Content', value: sanitizeLogText(content || (attachments.length ? '[attachment only]' : '')) }
    );
    if (attachments.length > 0) {
      embed.addFields({ name: 'Attachments', value: sanitizeLogText(attachments.join(', '), 400) });
    }
    embed.addFields({ name: 'Message ID', value: `\`${msg.id}\``, inline: true });
    await this.sendLog(msg.guild, 'messageLogChannelId', embed);
  }

  public async logMessageEdit(oldMsg: Message | PartialMessage, newMsg: Message | PartialMessage): Promise<void> {
    if (!newMsg.guild) return;
    let resolvedNew: Message | PartialMessage = newMsg;
    if (newMsg.partial) {
      const fetched = await newMsg.fetch().catch(() => null);
      if (fetched) resolvedNew = fetched;
    }
    if (resolvedNew.author?.bot) return;

    const cached = this.messageCache.get(resolvedNew.id);
    const beforeContent = oldMsg.content ?? cached?.content ?? '';
    const afterContent = resolvedNew.content ?? '';

    // Always update cache with latest message content
    this.messageCache.set(resolvedNew);

    if (!afterContent || (beforeContent && beforeContent === afterContent)) return;

    const authorId = resolvedNew.author?.id || cached?.authorId || '';
    const embed = EmbedFactory.warning('Message Edited').addFields(
      { name: 'Author', value: authorId ? `<@${authorId}> (\`${authorId}\`)` : 'Unknown', inline: true },
      { name: 'Channel', value: `<#${resolvedNew.channelId}>`, inline: true },
      { name: 'Before', value: sanitizeLogText(beforeContent || '*[sent before bot restart]*', 500) },
      { name: 'After', value: sanitizeLogText(afterContent, 500) }
    );
    await this.sendLog(newMsg.guild, 'messageLogChannelId', embed);
  }

  public async logBulkDelete(guild: Guild, channelId: string, count: number): Promise<void> {
    await this.sendLog(guild, 'messageLogChannelId', EmbedFactory.error('Bulk Message Delete', `**${count}** messages purged in <#${channelId}>.`));
  }

  public async logMemberRoleUpdate(oldMember: GuildMember | PartialGuildMember, newMember: GuildMember): Promise<void> {
    const added = newMember.roles.cache.filter((r) => !oldMember.roles.cache.has(r.id));
    const removed = oldMember.roles.cache.filter((r) => !newMember.roles.cache.has(r.id));
    if (added.size === 0 && removed.size === 0) return;

    const actor = await this.fetchAuditActor(newMember.guild, AuditLogEvent.MemberRoleUpdate, newMember.id);
    const embed = EmbedFactory.info('Member Roles Updated').addFields(
      { name: 'Member', value: `<@${newMember.id}> (\`${newMember.id}\`)`, inline: true },
      { name: 'Updated By', value: actor ? `<@${actor.id}> (\`${actor.id}\`)` : 'Unknown (grant View Audit Log)', inline: true }
    );
    if (added.size > 0) embed.addFields({ name: 'Added Roles', value: added.map((r) => `<@&${r.id}>`).join(', ') });
    if (removed.size > 0) embed.addFields({ name: 'Removed Roles', value: removed.map((r) => `<@&${r.id}>`).join(', ') });
    await this.sendLog(newMember.guild, 'roleLogChannelId', embed);
  }

  public async logRoleChange(action: 'CREATED' | 'DELETED' | 'UPDATED', role: Role, oldRole?: Role): Promise<void> {
    const auditType =
      action === 'CREATED' ? AuditLogEvent.RoleCreate : action === 'DELETED' ? AuditLogEvent.RoleDelete : AuditLogEvent.RoleUpdate;
    const actor = await this.fetchAuditActor(role.guild, auditType, role.id);
    if (action === 'DELETED' && actor) await this.flagSecurityBurst(role.guild, actor.id, 'ROLE_DELETE');

    const embed = EmbedFactory.create({
      title: `Role ${action}`,
      tone: action === 'DELETED' ? 'danger' : action === 'CREATED' ? 'success' : 'warning',
    }).addFields(
      { name: 'Role', value: action === 'DELETED' ? `**${role.name}** (\`${role.id}\`)` : `<@&${role.id}> (\`${role.id}\`)`, inline: true },
      { name: 'By', value: actor ? `<@${actor.id}>` : 'Unknown', inline: true }
    );
    if (action === 'UPDATED' && oldRole) {
      const changes: string[] = [];
      if (oldRole.name !== role.name) changes.push(`Name: \`${oldRole.name}\` → \`${role.name}\``);
      if (oldRole.hexColor !== role.hexColor) changes.push(`Color: \`${oldRole.hexColor}\` → \`${role.hexColor}\``);
      if (oldRole.permissions.bitfield !== role.permissions.bitfield) changes.push('Permissions modified');
      if (changes.length === 0) return;
      embed.addFields({ name: 'Changes', value: changes.join('\n') });
    }
    await this.sendLog(role.guild, 'roleLogChannelId', embed);
  }

  public async logChannelChange(action: 'CREATED' | 'DELETED' | 'UPDATED', channel: GuildChannel | DMChannel, oldChannel?: GuildChannel | DMChannel): Promise<void> {
    if (!('guild' in channel) || !channel.guild) return;
    const auditType =
      action === 'CREATED' ? AuditLogEvent.ChannelCreate : action === 'DELETED' ? AuditLogEvent.ChannelDelete : AuditLogEvent.ChannelUpdate;
    const actor = await this.fetchAuditActor(channel.guild, auditType, channel.id);
    if (action === 'DELETED' && actor) await this.flagSecurityBurst(channel.guild, actor.id, 'CHANNEL_DELETE');

    const embed = EmbedFactory.create({
      title: `Channel ${action}`,
      tone: action === 'DELETED' ? 'danger' : action === 'CREATED' ? 'success' : 'warning',
    }).addFields(
      { name: 'Channel', value: action === 'DELETED' ? `#${channel.name} (\`${channel.id}\`)` : `<#${channel.id}> (\`${channel.id}\`)`, inline: true },
      { name: 'Type', value: ChannelType[channel.type] ?? String(channel.type), inline: true },
      { name: 'By', value: actor ? `<@${actor.id}>` : 'Unknown', inline: true }
    );
    if (action === 'UPDATED' && oldChannel && 'name' in oldChannel) {
      if (oldChannel.name === channel.name) return;
      embed.addFields({ name: 'Renamed', value: `\`${oldChannel.name}\` → \`${channel.name}\`` });
    }
    await this.sendLog(channel.guild, 'channelLogChannelId', embed);
  }

  public async logVoiceState(oldState: VoiceState, newState: VoiceState): Promise<void> {
    const member = newState.member ?? oldState.member;
    if (!member || member.user.bot) return;
    const guild = newState.guild;
    const oldCh = oldState.channel;
    const newCh = newState.channel;

    if (!oldCh && newCh) {
      this.voiceTracker.join(guild.id, member.id, newCh.id, newCh.name);
      await this.sendLog(
        guild,
        'voiceLogChannelId',
        EmbedFactory.success('Voice Channel Joined').addFields(
          { name: 'Member', value: `<@${member.id}> (\`${member.id}\`)`, inline: true },
          { name: 'Channel', value: `<#${newCh.id}> (${newCh.name})`, inline: true }
        )
      );
      return;
    }

    if (oldCh && !newCh) {
      const session = this.voiceTracker.leave(guild.id, member.id);
      const stay = session ? formatDuration(session.durationMs) : 'Unknown (joined before restart)';
      await this.sendLog(
        guild,
        'voiceLogChannelId',
        EmbedFactory.error('Voice Channel Left').addFields(
          { name: 'Member', value: `<@${member.id}> (\`${member.id}\`)`, inline: true },
          { name: 'Channel', value: oldCh.name, inline: true },
          { name: 'Stay Time', value: `\`${stay}\``, inline: true }
        )
      );
      return;
    }

    if (oldCh && newCh && oldCh.id !== newCh.id) {
      const switched = this.voiceTracker.switch(guild.id, member.id, newCh.id, newCh.name);
      const stay = switched ? formatDuration(switched.previousDurationMs) : 'Unknown';
      await this.sendLog(
        guild,
        'voiceLogChannelId',
        EmbedFactory.info('Voice Channel Switched').addFields(
          { name: 'Member', value: `<@${member.id}>`, inline: true },
          { name: 'From', value: `${oldCh.name} (\`${stay}\`)`, inline: true },
          { name: 'To', value: `<#${newCh.id}>`, inline: true }
        )
      );
    }
  }

  public async logEmojiChange(action: 'CREATED' | 'DELETED' | 'UPDATED', emoji: GuildEmoji, oldEmoji?: GuildEmoji): Promise<void> {
    const auditType =
      action === 'CREATED' ? AuditLogEvent.EmojiCreate : action === 'DELETED' ? AuditLogEvent.EmojiDelete : AuditLogEvent.EmojiUpdate;
    const actor = await this.fetchAuditActor(emoji.guild, auditType, emoji.id);
    const embed = EmbedFactory.create({
      title: `Emoji ${action}`,
      tone: action === 'DELETED' ? 'danger' : action === 'CREATED' ? 'success' : 'warning',
    }).addFields(
      { name: 'Emoji', value: action === 'DELETED' ? `:${emoji.name}: (\`${emoji.id}\`)` : `${emoji} (\`:${emoji.name}:\`)`, inline: true },
      { name: 'By', value: actor ? `<@${actor.id}>` : 'Unknown', inline: true }
    );
    if (action === 'UPDATED' && oldEmoji && oldEmoji.name !== emoji.name) {
      embed.addFields({ name: 'Renamed', value: `\`${oldEmoji.name}\` → \`${emoji.name}\`` });
    }
    await this.sendLog(emoji.guild, 'emojiLogChannelId', embed);
  }

  public async logReaction(
    action: 'ADDED' | 'REMOVED',
    reaction: MessageReaction | PartialMessageReaction,
    user: User | PartialUser
  ): Promise<void> {
    if (user.bot) return;

    // Resolve partial reaction & message so reactions on older messages ALWAYS log
    let resolvedReaction: MessageReaction | PartialMessageReaction = reaction;
    if (reaction.partial) {
      const fetched = await reaction.fetch().catch(() => null);
      if (fetched) resolvedReaction = fetched;
    }

    let msg = resolvedReaction.message;
    if (msg.partial) {
      const fetchedMsg = await msg.fetch().catch(() => null);
      if (fetchedMsg) msg = fetchedMsg;
    }

    const guild = msg.guild ?? (msg.guildId ? reaction.client.guilds.cache.get(msg.guildId) : null);
    if (!guild) return;

    const emojiDisplay = resolvedReaction.emoji.id
      ? `<${resolvedReaction.emoji.animated ? 'a' : ''}:${resolvedReaction.emoji.name ?? 'emoji'}:${resolvedReaction.emoji.id}>`
      : resolvedReaction.emoji.name ?? 'emoji';

    const jumpUrl =
      msg.url || `https://discord.com/channels/${guild.id}/${msg.channelId}/${msg.id}`;

    const embed = EmbedFactory.create({
      title: `Reaction ${action}`,
      tone: action === 'ADDED' ? 'success' : 'neutral',
    }).addFields(
      { name: 'User', value: `<@${user.id}> (\`${user.id}\`)`, inline: true },
      { name: 'Emoji', value: emojiDisplay, inline: true },
      { name: 'Channel', value: `<#${msg.channelId}>`, inline: true },
      { name: 'Message', value: `[Jump to message](${jumpUrl})` }
    );
    await this.sendLog(guild, 'reactionLogChannelId', embed);
  }

  public async logBanChange(action: 'BANNED' | 'UNBANNED', ban: GuildBan): Promise<void> {
    const auditType = action === 'BANNED' ? AuditLogEvent.MemberBanAdd : AuditLogEvent.MemberBanRemove;
    const actor = await this.fetchAuditActor(ban.guild, auditType, ban.user.id);
    if (action === 'BANNED' && actor) await this.flagSecurityBurst(ban.guild, actor.id, 'MEMBER_BAN');

    const embed = EmbedFactory.create({
      title: action === 'BANNED' ? 'Member Banned' : 'Member Unbanned',
      tone: action === 'BANNED' ? 'danger' : 'success',
    }).addFields(
      { name: 'User', value: `<@${ban.user.id}> (\`${ban.user.id}\`)`, inline: true },
      { name: 'Moderator', value: actor ? `<@${actor.id}>` : 'Unknown', inline: true },
      { name: 'Reason', value: sanitizeLogText(ban.reason || actor?.reason || 'No reason provided', 400) }
    );
    await this.sendLog(ban.guild, 'memberLogChannelId', embed);
  }

  public async logMemberJoin(member: GuildMember): Promise<void> {
    const accountAgeDays = Math.floor((Date.now() - member.user.createdTimestamp) / 86_400_000);
    const embed = EmbedFactory.create({
      title: member.user.bot ? 'Bot Added to Server' : 'Member Joined',
      tone: member.user.bot || accountAgeDays < 3 ? 'warning' : 'success',
    }).addFields(
      { name: 'User', value: `<@${member.id}> (\`${member.id}\`)`, inline: true },
      { name: 'Account Age', value: `${accountAgeDays} days`, inline: true },
      { name: 'Members', value: String(member.guild.memberCount), inline: true }
    );
    if (member.user.bot) {
      const actor = await this.fetchAuditActor(member.guild, AuditLogEvent.BotAdd, member.id);
      if (actor) embed.addFields({ name: 'Added By', value: `<@${actor.id}>` });
      await this.sendLog(member.guild, 'securityLogChannelId', embed);
    }
    await this.sendLog(member.guild, 'memberLogChannelId', embed);
  }

  public async logMemberLeave(member: GuildMember | PartialGuildMember): Promise<void> {
    const kick = await this.fetchAuditActor(member.guild, AuditLogEvent.MemberKick, member.id);
    if (kick) await this.flagSecurityBurst(member.guild, kick.id, 'MEMBER_KICK');
    const embed = EmbedFactory.error(kick ? 'Member Kicked' : 'Member Left').addFields(
      { name: 'User', value: `<@${member.id}> (\`${member.id}\`)`, inline: true },
      ...(kick ? [{ name: 'Kicked By', value: `<@${kick.id}>`, inline: true }] : [])
    );
    await this.sendLog(member.guild, 'memberLogChannelId', embed);
  }
}
