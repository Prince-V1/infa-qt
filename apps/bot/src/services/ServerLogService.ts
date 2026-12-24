import {
  AuditLogEvent,
  ChannelType,
  PermissionFlagsBits,
  type EmbedBuilder,
  type Guild,
  type Message,
  type PartialMessage,
  type PartialGuildMember,
  type GuildMember,
  type Role,
  type VoiceState,
  type GuildChannel,
  type DMChannel,
} from 'discord.js';
import type { PrismaClient } from '@infa-qt/db';
import { EmbedFactory } from '../embeds/EmbedFactory.js';

export type LogChannelKey =
  | 'messageLogChannelId'
  | 'roleLogChannelId'
  | 'channelLogChannelId'
  | 'voiceLogChannelId'
  | 'memberLogChannelId'
  | 'securityLogChannelId';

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

  /**
   * Tracks destructive actions per actor within a sliding window.
   * Returns true if threshold is exceeded (potential raid/nuke).
   */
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

export class ServerLogService {
  public readonly voiceTracker = new VoiceSessionTracker();
  public readonly burstDetector = new SecurityBurstDetector();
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
      roleLogChannelId: s?.roleLogChannelId ?? null,
      channelLogChannelId: s?.channelLogChannelId ?? null,
      voiceLogChannelId: s?.voiceLogChannelId ?? null,
      memberLogChannelId: s?.memberLogChannelId ?? null,
      securityLogChannelId: s?.securityLogChannelId ?? null,
    };
    this.settingsCache.set(guildId, { expiresAt: Date.now() + 5 * 60_000, data });
    return data;
  }

  public async setupPrivateLogSuite(guild: Guild, actorId: string): Promise<{
    categoryId: string;
    channels: Record<LogChannelKey, string>;
  }> {
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
      throw new Error('Missing "Manage Channels" permission. Enable it for INFA QT in Server Settings → Roles.');
    }

    const settings = await this.db.guildSettings.findUnique({ where: { guildId: guild.id } });
    const allowRoleIds = Array.from(
      new Set([
        ...(settings?.adminRoleIds ?? []),
        ...(settings?.managerRoleIds ?? []),
      ])
    ).filter((id) => guild.roles.cache.has(id));

    const canManageOverwrites = me.permissions.has(PermissionFlagsBits.ManageRoles) || me.permissions.has(PermissionFlagsBits.Administrator);
    const overwrites = canManageOverwrites
      ? [
          {
            id: guild.roles.everyone.id,
            deny: [PermissionFlagsBits.ViewChannel],
          },
          {
            id: me.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.EmbedLinks,
              PermissionFlagsBits.ManageChannels,
              PermissionFlagsBits.ReadMessageHistory,
            ],
          },
          ...allowRoleIds.map((roleId) => ({
            id: roleId,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
            deny: [PermissionFlagsBits.SendMessages],
          })),
        ]
      : undefined;

    // Verify existing category via live fetch (never trust stale cache)
    let category: GuildChannel | null = null;
    if (settings?.logCategoryId) {
      const fetched =
        guild.channels.cache.get(settings.logCategoryId) ??
        (await guild.channels.fetch(settings.logCategoryId).catch(() => null));
      if (fetched && fetched.type === ChannelType.GuildCategory) {
        category = fetched as GuildChannel;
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

    // Brief propagation pause when category was just created so Discord accepts parent_id
    if (createdNewCategory) {
      await new Promise((r) => setTimeout(r, 600));
    }

    const createChildWithRetry = async (spec: { key: LogChannelKey; name: string; topic: string }) => {
      const existingId = settings?.[spec.key];
      if (existingId) {
        const existingCh =
          guild.channels.cache.get(existingId) ??
          (await guild.channels.fetch(existingId).catch(() => null));
        if (existingCh && existingCh.type === ChannelType.GuildText) {
          return [spec.key, existingCh.id] as const;
        }
      }

      for (let attempt = 1; attempt <= 3; attempt++) {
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
          if (attempt < 3 && msg.includes('CHANNEL_PARENT_INVALID')) {
            await new Promise((r) => setTimeout(r, 500 * attempt));
            continue;
          }
          // Last-resort fallback: create without parent so setup still succeeds cleanly
          if (attempt === 3 && msg.includes('CHANNEL_PARENT_INVALID')) {
            const ch = await guild.channels.create({
              name: spec.name,
              type: ChannelType.GuildText,
              topic: spec.topic,
              ...(overwrites ? { permissionOverwrites: overwrites } : {}),
              reason: `INFA QT private server logs setup by ${actorId}`,
            });
            return [spec.key, ch.id] as const;
          }
          throw err;
        }
      }
      throw new Error(`Could not create log channel #${spec.name}`);
    };

    const specs: Array<{ key: LogChannelKey; name: string; topic: string }> = [
      { key: 'messageLogChannelId', name: 'message-logs', topic: 'Edited, deleted, and bulk-deleted messages' },
      { key: 'roleLogChannelId', name: 'role-logs', topic: 'Role additions, removals, creations, updates, and deletions' },
      { key: 'channelLogChannelId', name: 'channel-logs', topic: 'Channel creations, edits, and deletions' },
      { key: 'voiceLogChannelId', name: 'voice-logs', topic: 'Voice channel joins, switches, exits, and stay durations' },
      { key: 'memberLogChannelId', name: 'member-logs', topic: 'Member joins, leaves, kicks, and bans' },
      { key: 'securityLogChannelId', name: 'security-logs', topic: 'Security alerts, mass actions, and permission denials' },
    ];

    // Create child channels with retry-safe parent_id handling (still fast!)
    const results = await Promise.all(specs.map((spec) => createChildWithRetry(spec)));

    const channels = Object.fromEntries(results) as Record<LogChannelKey, string>;
    await this.db.guildSettings.upsert({
      where: { guildId: guild.id },
      update: {
        logCategoryId: category.id,
        ...channels,
      },
      create: {
        guildId: guild.id,
        logCategoryId: category.id,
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
        metadata: channels,
      },
    });

    return { categoryId: category.id, channels };
  }

  public async sendLog(guild: Guild, key: LogChannelKey, embed: EmbedBuilder): Promise<void> {
    const channels = await this.getLogChannels(guild.id);
    const channelId = channels[key];
    if (!channelId) return;
    const ch =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId).catch(() => null));
    if (!ch || !ch.isTextBased() || !('send' in ch)) return;

    await ch
      .send({ embeds: [embed], allowedMentions: { parse: [] } })
      .catch(() => undefined);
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
      'Security Alert — Rapid Actions Detected',
      `<@${actorId}> performed **${burst.count}x ${actionLabel}** within 30 seconds.\nInspect Discord Audit Log immediately.`
    );
    await this.sendLog(guild, 'securityLogChannelId', embed);
    await this.db.auditLog
      .create({
        data: {
          guildId: guild.id,
          actorId,
          action: 'SECURITY_BURST_ALERT',
          module: 'moderation',
          metadata: { actionLabel, count: burst.count },
        },
      })
      .catch(() => undefined);
  }

  // ---- Event Loggers ----

  public async logMessageDelete(msg: Message | PartialMessage): Promise<void> {
    if (!msg.guild || msg.author?.bot) return;
    const executor = await this.fetchAuditActor(msg.guild, AuditLogEvent.MessageDelete, msg.author?.id);
    const attachments = msg.attachments?.size
      ? [...msg.attachments.values()].map((a) => a.name || a.url).join(', ')
      : null;

    const embed = EmbedFactory.error('Message Deleted')
      .addFields(
        { name: 'Author', value: msg.author ? `<@${msg.author.id}> (\`${msg.author.id}\`)` : 'Unknown', inline: true },
        { name: 'Channel', value: `<#${msg.channelId}>`, inline: true },
        { name: 'Deleted By', value: executor ? `<@${executor.id}>` : 'Author / Unknown', inline: true },
        { name: 'Content', value: sanitizeLogText(msg.content) }
      );
    if (attachments) embed.addFields({ name: 'Attachments', value: sanitizeLogText(attachments, 400) });
    await this.sendLog(msg.guild, 'messageLogChannelId', embed);
  }

  public async logMessageEdit(oldMsg: Message | PartialMessage, newMsg: Message | PartialMessage): Promise<void> {
    if (!newMsg.guild || newMsg.author?.bot) return;
    if (oldMsg.content === newMsg.content) return;

    const embed = EmbedFactory.warning('Message Edited')
      .addFields(
        { name: 'Author', value: newMsg.author ? `<@${newMsg.author.id}>` : 'Unknown', inline: true },
        { name: 'Channel', value: `<#${newMsg.channelId}>`, inline: true },
        { name: 'Before', value: sanitizeLogText(oldMsg.content, 500) },
        { name: 'After', value: sanitizeLogText(newMsg.content, 500) }
      );
    await this.sendLog(newMsg.guild, 'messageLogChannelId', embed);
  }

  public async logBulkDelete(guild: Guild, channelId: string, count: number): Promise<void> {
    const embed = EmbedFactory.error('Bulk Message Delete', `**${count}** messages were purged in <#${channelId}>.`);
    await this.sendLog(guild, 'messageLogChannelId', embed);
  }

  public async logMemberRoleUpdate(oldMember: GuildMember | PartialGuildMember, newMember: GuildMember): Promise<void> {
    const added = newMember.roles.cache.filter((r) => !oldMember.roles.cache.has(r.id));
    const removed = oldMember.roles.cache.filter((r) => !newMember.roles.cache.has(r.id));
    if (added.size === 0 && removed.size === 0) return;

    const actor = await this.fetchAuditActor(newMember.guild, AuditLogEvent.MemberRoleUpdate, newMember.id);
    const embed = EmbedFactory.info('Member Roles Updated').addFields(
      { name: 'Member', value: `<@${newMember.id}> (\`${newMember.id}\`)`, inline: true },
      { name: 'Updated By', value: actor ? `<@${actor.id}> (\`${actor.id}\`)` : 'Unknown (grant View Audit Log perm)', inline: true }
    );
    if (added.size > 0) {
      embed.addFields({ name: 'Added Roles', value: added.map((r) => `<@&${r.id}>`).join(', ') });
    }
    if (removed.size > 0) {
      embed.addFields({ name: 'Removed Roles', value: removed.map((r) => `<@&${r.id}>`).join(', ') });
    }
    await this.sendLog(newMember.guild, 'roleLogChannelId', embed);
  }

  public async logRoleChange(action: 'CREATED' | 'DELETED' | 'UPDATED', role: Role, oldRole?: Role): Promise<void> {
    const auditType =
      action === 'CREATED'
        ? AuditLogEvent.RoleCreate
        : action === 'DELETED'
          ? AuditLogEvent.RoleDelete
          : AuditLogEvent.RoleUpdate;
    const actor = await this.fetchAuditActor(role.guild, auditType, role.id);

    if (action === 'DELETED' && actor) {
      await this.flagSecurityBurst(role.guild, actor.id, 'ROLE_DELETE');
    }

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
      action === 'CREATED'
        ? AuditLogEvent.ChannelCreate
        : action === 'DELETED'
          ? AuditLogEvent.ChannelDelete
          : AuditLogEvent.ChannelUpdate;
    const actor = await this.fetchAuditActor(channel.guild, auditType, channel.id);

    if (action === 'DELETED' && actor) {
      await this.flagSecurityBurst(channel.guild, actor.id, 'CHANNEL_DELETE');
    }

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

    // Joined VC
    if (!oldCh && newCh) {
      this.voiceTracker.join(guild.id, member.id, newCh.id, newCh.name);
      const embed = EmbedFactory.success('Voice Channel Joined').addFields(
        { name: 'Member', value: `<@${member.id}> (\`${member.id}\`)`, inline: true },
        { name: 'Channel', value: `<#${newCh.id}> (${newCh.name})`, inline: true }
      );
      await this.sendLog(guild, 'voiceLogChannelId', embed);
      return;
    }

    // Left VC (calculate exact stay time!)
    if (oldCh && !newCh) {
      const session = this.voiceTracker.leave(guild.id, member.id);
      const stay = session ? formatDuration(session.durationMs) : 'Unknown (joined before bot restart)';
      const embed = EmbedFactory.error('Voice Channel Left').addFields(
        { name: 'Member', value: `<@${member.id}> (\`${member.id}\`)`, inline: true },
        { name: 'Channel', value: `${oldCh.name}`, inline: true },
        { name: 'Stay Time', value: `\`${stay}\``, inline: true }
      );
      await this.sendLog(guild, 'voiceLogChannelId', embed);
      return;
    }

    // Switched VC
    if (oldCh && newCh && oldCh.id !== newCh.id) {
      const switched = this.voiceTracker.switch(guild.id, member.id, newCh.id, newCh.name);
      const stay = switched ? formatDuration(switched.previousDurationMs) : 'Unknown';
      const embed = EmbedFactory.info('Voice Channel Switched').addFields(
        { name: 'Member', value: `<@${member.id}>`, inline: true },
        { name: 'From', value: `${oldCh.name} (\`${stay}\`)`, inline: true },
        { name: 'To', value: `<#${newCh.id}>`, inline: true }
      );
      await this.sendLog(guild, 'voiceLogChannelId', embed);
    }
  }

  public async logMemberJoin(member: GuildMember): Promise<void> {
    const accountAgeDays = Math.floor((Date.now() - member.user.createdTimestamp) / 86_400_000);
    const suspiciousNew = accountAgeDays < 3;
    const embed = EmbedFactory.create({
      title: member.user.bot ? 'Bot Added to Server' : 'Member Joined',
      tone: member.user.bot || suspiciousNew ? 'warning' : 'success',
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
    if (kick) {
      await this.flagSecurityBurst(member.guild, kick.id, 'MEMBER_KICK');
    }
    const embed = EmbedFactory.error(kick ? 'Member Kicked' : 'Member Left').addFields(
      { name: 'User', value: `<@${member.id}> (\`${member.id}\`)`, inline: true },
      ...(kick ? [{ name: 'Kicked By', value: `<@${kick.id}>`, inline: true }] : [])
    );
    await this.sendLog(member.guild, 'memberLogChannelId', embed);
  }
}
