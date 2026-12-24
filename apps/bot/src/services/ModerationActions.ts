import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
  type ButtonInteraction,
  type GuildMember,
  type Message,
  type TextChannel,
} from 'discord.js';
import { PERMISSION_DENIED_MESSAGE } from '@infa-qt/shared';
import type { InfaClient } from '../client/InfaClient.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';

export interface ParsedTCommand {
  command: 'tlock' | 'tunlock' | 'tclear' | 'tclearall';
  amount?: number;
}

/**
 * Parses text moderation commands (case-insensitive):
 * - Tlock / tlock
 * - Tunlock / tunlock
 * - Tclear <1-500> / tclear <1-500>
 * - Tclearall / tclearall
 */
export function parseTCommand(content: string): ParsedTCommand | null {
  const trimmed = content.trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'tlock') return { command: 'tlock' };
  if (lower === 'tunlock') return { command: 'tunlock' };
  if (lower === 'tclearall') return { command: 'tclearall' };

  const clearMatch = /^tclear\s+(\d+)$/i.exec(trimmed);
  if (clearMatch) {
    const n = Number(clearMatch[1]);
    if (Number.isInteger(n) && n >= 1 && n <= 500) {
      return { command: 'tclear', amount: n };
    }
  }

  return null;
}

export async function lockTextChannel(channel: TextChannel, actorId: string): Promise<void> {
  const me = channel.guild.members.me ?? (await channel.guild.members.fetchMe().catch(() => null));
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles) && !me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error('Missing "Manage Roles" or "Manage Channels" permission to lock this channel.');
  }

  await channel.permissionOverwrites.edit(
    channel.guild.roles.everyone.id,
    {
      SendMessages: false,
      SendMessagesInThreads: false,
      CreatePublicThreads: false,
      CreatePrivateThreads: false,
      AddReactions: false,
    },
    { reason: `Channel locked by ${actorId} via INFA QT Tlock` }
  );
}

export async function unlockTextChannel(channel: TextChannel, actorId: string): Promise<void> {
  const me = channel.guild.members.me ?? (await channel.guild.members.fetchMe().catch(() => null));
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles) && !me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error('Missing "Manage Roles" or "Manage Channels" permission to unlock this channel.');
  }

  await channel.permissionOverwrites.edit(
    channel.guild.roles.everyone.id,
    {
      SendMessages: null,
      SendMessagesInThreads: null,
      CreatePublicThreads: null,
      CreatePrivateThreads: null,
      AddReactions: null,
    },
    { reason: `Channel unlocked by ${actorId} via INFA QT Tunlock` }
  );
}

export async function clearLastMessages(channel: TextChannel, amount: number): Promise<{ deleted: number; skippedOld: number }> {
  const me = channel.guild.members.me ?? (await channel.guild.members.fetchMe().catch(() => null));
  if (!me?.permissions.has(PermissionFlagsBits.ManageMessages)) {
    throw new Error('Missing "Manage Messages" permission to delete messages.');
  }

  const target = Math.max(1, Math.min(500, Math.floor(amount)));
  let remaining = target;
  let deleted = 0;
  let skippedOld = 0;
  let beforeId: string | undefined;
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;

  while (remaining > 0) {
    const fetchLimit = Math.min(100, remaining);
    const batch = await channel.messages.fetch({
      limit: fetchLimit,
      ...(beforeId ? { before: beforeId } : {}),
    });
    if (batch.size === 0) break;

    beforeId = batch.last()?.id;
    const now = Date.now();
    const recent = batch.filter((m) => now - m.createdTimestamp < fourteenDaysMs);
    const old = batch.filter((m) => now - m.createdTimestamp >= fourteenDaysMs);

    if (recent.size > 0) {
      const res = await channel.bulkDelete(recent, true);
      deleted += res.size;
    }

    // Best-effort single delete for older messages (capped at 20 per run to stay responsive)
    let oldAttempted = 0;
    for (const msg of old.values()) {
      if (oldAttempted >= 20) {
        skippedOld++;
        continue;
      }
      oldAttempted++;
      const ok = await msg
        .delete()
        .then(() => true)
        .catch(() => false);
      if (ok) deleted++;
      else skippedOld++;
    }

    remaining -= batch.size;
    if (batch.size < fetchLimit) break;
  }

  return { deleted, skippedOld };
}

export function buildClearAllConfirmRow(channelId: string, actorId: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tclearall:confirm:${channelId}:${actorId}`)
      .setLabel('Confirm Clear All')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`tclearall:cancel:${channelId}:${actorId}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );
}

export async function handleTClearAllButton(interaction: ButtonInteraction, client: InfaClient): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, decision, channelId, ownerActorId] = interaction.customId.split(':');

  if (interaction.user.id !== ownerActorId && !client.services.permissions.isBotOwner(interaction.user.id)) {
    await interaction.reply({
      embeds: [EmbedFactory.error('Access Denied', 'Only the moderator who ran `Tclearall` (or the Bot Owner) can confirm.')],
      ephemeral: true,
    });
    return;
  }

  if (decision === 'cancel') {
    await interaction.update({
      embeds: [EmbedFactory.info('Clear All Cancelled', 'No messages were deleted.')],
      components: [],
    });
    return;
  }

  await interaction.deferUpdate();
  const ch =
    interaction.guild.channels.cache.get(channelId!) ??
    (await interaction.guild.channels.fetch(channelId!).catch(() => null));
  if (!ch || ch.type !== ChannelType.GuildText) {
    await interaction.editReply({
      embeds: [EmbedFactory.error('Channel Not Found', 'This channel can no longer be cleared.')],
      components: [],
    });
    return;
  }

  const position = ch.position;
  const cloned = await ch.clone({
    reason: `All messages cleared by ${interaction.user.id} via INFA QT Tclearall`,
  });
  await cloned.setPosition(position).catch(() => undefined);
  await ch.delete(`Replaced by cloned clean channel via INFA QT Tclearall (${interaction.user.id})`);

  await client.services.serverLogs
    .sendLog(
      interaction.guild,
      'messageLogChannelId',
      EmbedFactory.error('Channel Cleared (Tclearall)', `All messages wiped in <#${cloned.id}> by <@${interaction.user.id}>.`)
    )
    .catch(() => undefined);

  const note = await cloned.send({
    embeds: [EmbedFactory.success('Channel Cleared', `All messages were deleted by <@${interaction.user.id}>.`)],
  });
  setTimeout(() => void note.delete().catch(() => undefined), 6000);
}

export async function handleTTextCommand(message: Message, client: InfaClient): Promise<boolean> {
  if (!message.guild || !message.guildId || message.author.bot) return false;
  if (message.channel.type !== ChannelType.GuildText) return false;

  const parsed = parseTCommand(message.content);
  if (!parsed) return false;

  const member = message.member as GuildMember | null;
  const roleIds = member ? [...member.roles.cache.keys()] : [];

  const allowed = await client.services.permissions.canPerform(
    {
      guildId: message.guildId,
      userId: message.author.id,
      roleIds,
      isGuildOwner: message.guild.ownerId === message.author.id,
      discordPermissionsBitfield: member?.permissions.bitfield,
    },
    'AUTOMOD_MANAGE'
  );

  if (!allowed) {
    const warn = await message
      .reply({ embeds: [EmbedFactory.error('Access Denied', PERMISSION_DENIED_MESSAGE)] })
      .catch(() => null);
    if (warn) setTimeout(() => void warn.delete().catch(() => undefined), 5000);
    return true;
  }

  const channel = message.channel as TextChannel;

  try {
    if (parsed.command === 'tlock') {
      await lockTextChannel(channel, message.author.id);
      await channel.send({
        embeds: [EmbedFactory.warning('Channel Locked', `Chat locked by <@${message.author.id}>. Use \`Tunlock\` or \`/tunlock\` to reopen.`)],
      });
      await client.services.serverLogs
        .sendLog(
          message.guild,
          'channelLogChannelId',
          EmbedFactory.warning('Channel Locked', `<#${channel.id}> locked by <@${message.author.id}>.`)
        )
        .catch(() => undefined);
      return true;
    }

    if (parsed.command === 'tunlock') {
      await unlockTextChannel(channel, message.author.id);
      await channel.send({
        embeds: [EmbedFactory.success('Channel Unlocked', `Chat unlocked by <@${message.author.id}>.`)],
      });
      await client.services.serverLogs
        .sendLog(
          message.guild,
          'channelLogChannelId',
          EmbedFactory.success('Channel Unlocked', `<#${channel.id}> unlocked by <@${message.author.id}>.`)
        )
        .catch(() => undefined);
      return true;
    }

    if (parsed.command === 'tclear') {
      const amount = parsed.amount ?? 10;
      await message.delete().catch(() => undefined);
      const { deleted, skippedOld } = await clearLastMessages(channel, amount);
      const info = await channel.send({
        embeds: [
          EmbedFactory.success(
            'Messages Cleared',
            `Deleted **${deleted}** message(s) by <@${message.author.id}>.` +
              (skippedOld > 0 ? ` (${skippedOld} older than 14 days could not be bulk-deleted.)` : '')
          ),
        ],
      });
      setTimeout(() => void info.delete().catch(() => undefined), 4000);
      await client.services.serverLogs
        .sendLog(
          message.guild,
          'messageLogChannelId',
          EmbedFactory.warning('Messages Purged (Tclear)', `<@${message.author.id}> cleared **${deleted}** message(s) in <#${channel.id}>.`)
        )
        .catch(() => undefined);
      return true;
    }

    if (parsed.command === 'tclearall') {
      await message.reply({
        embeds: [
          EmbedFactory.error(
            'Confirm Clear All Messages',
            `This will wipe **ALL messages** in <#${channel.id}> (by cloning & replacing the channel while preserving its category, name, topic, and permissions).\n\nClick **Confirm Clear All** to continue.`
          ),
        ],
        components: [buildClearAllConfirmRow(channel.id, message.author.id)],
      });
      return true;
    }
  } catch (err) {
    const reply = await message
      .reply({ embeds: [EmbedFactory.error('Moderation Action Failed', err instanceof Error ? err.message : 'Unexpected error.')] })
      .catch(() => null);
    if (reply) setTimeout(() => void reply.delete().catch(() => undefined), 6000);
  }

  return true;
}
