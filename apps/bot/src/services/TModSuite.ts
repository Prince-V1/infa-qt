import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type ButtonInteraction,
  type GuildMember,
  type Message,
  type StringSelectMenuInteraction,
  type TextChannel,
} from 'discord.js';
import { PERMISSION_DENIED_MESSAGE } from '@infa-qt/shared';
import type { InfaClient } from '../client/InfaClient.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import {
  ESPORTS_ROLE_OPTIONS,
  TALLOW_PERMISSIONS,
  type TAllowPermKey,
} from './UserModPermissionService.js';
import {
  buildClearAllConfirmRow,
  clearLastMessages,
  lockTextChannel,
  unlockTextChannel,
} from './ModerationActions.js';

function extractSnowflake(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = /^<@[!&]?(\d{17,20})>$/.exec(raw.trim()) ?? /^(\d{17,20})$/.exec(raw.trim());
  return m ? m[1]! : null;
}

export function buildTAllowMenu(targetUserId: string, currentGrants: Set<string>) {
  const select = new StringSelectMenuBuilder()
    .setCustomId(`tallow:select:${targetUserId}`)
    .setPlaceholder('Select permissions to allow for this member...')
    .setMinValues(0)
    .setMaxValues(TALLOW_PERMISSIONS.length)
    .addOptions(
      TALLOW_PERMISSIONS.map((p) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(p.label)
          .setDescription(p.description)
          .setValue(p.key)
          .setDefault(currentGrants.has(p.key))
      )
    );

  const row1 = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select);
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tallow:clear:${targetUserId}`)
      .setLabel('Revoke All Permissions')
      .setStyle(ButtonStyle.Danger)
  );
  return [row1, row2];
}

export function buildTEsportsMenu(targetUserId: string, currentGrants: Set<string>) {
  const select = new StringSelectMenuBuilder()
    .setCustomId(`tesports:select:${targetUserId}`)
    .setPlaceholder('Select esports manager tasks to allow...')
    .setMinValues(0)
    .setMaxValues(ESPORTS_ROLE_OPTIONS.length)
    .addOptions(
      ESPORTS_ROLE_OPTIONS.map((opt) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(opt.label)
          .setDescription(opt.description)
          .setValue(opt.key)
          .setDefault(currentGrants.has(opt.key))
      )
    );

  const row1 = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select);
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tesports:clear:${targetUserId}`)
      .setLabel('Revoke All Esports Access')
      .setStyle(ButtonStyle.Danger)
  );
  return [row1, row2];
}

export async function handleTEsportsSelect(interaction: StringSelectMenuInteraction, client: InfaClient): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const targetUserId = interaction.customId.split(':')[2];
  if (!targetUserId) return;

  const member = interaction.member as GuildMember | null;
  if (!client.services.userModPerms.isStrictAdmin(interaction.guild, interaction.user.id, member, interaction.memberPermissions?.bitfield)) {
    await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', 'Only Server Admins or the Bot Owner can modify `TEsports` access.')], ephemeral: true });
    return;
  }

  const saved = await client.services.userModPerms.setEsportsPermissions(
    interaction.guildId,
    targetUserId,
    interaction.values,
    interaction.user.id
  );
  client.services.permissions.invalidateCache(interaction.guildId);

  const labels = saved
    .map((k) => ESPORTS_ROLE_OPTIONS.find((o) => o.key === k)?.label ?? k);

  await client.services.serverLogs
    .sendLog(
      interaction.guild,
      'securityLogChannelId',
      EmbedFactory.info(
        'Esports Permissions Updated (TEsports)',
        `Admin: <@${interaction.user.id}>\nTarget: <@${targetUserId}>\nAssigned: ${labels.length ? labels.join(', ') : '*None*'}`
      )
    )
    .catch(() => undefined);

  await interaction.update({
    embeds: [
      EmbedFactory.success(
        'Esports Permissions Saved',
        `Updated esports access for <@${targetUserId}>:\n${labels.length ? labels.map((l) => `• **${l}**`).join('\n') : '*No esports manager tasks allowed.*'}`
      ),
    ],
    components: [],
  });
}

export async function handleTEsportsButton(interaction: ButtonInteraction, client: InfaClient): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, action, targetUserId] = interaction.customId.split(':');
  if (!targetUserId) return;

  const member = interaction.member as GuildMember | null;
  if (!client.services.userModPerms.isStrictAdmin(interaction.guild, interaction.user.id, member, interaction.memberPermissions?.bitfield)) {
    await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', 'Only Server Admins or the Bot Owner can modify `TEsports` access.')], ephemeral: true });
    return;
  }

  if (action === 'clear') {
    await client.services.userModPerms.clearEsportsPermissions(interaction.guildId, targetUserId);
    client.services.permissions.invalidateCache(interaction.guildId);
    await interaction.update({
      embeds: [EmbedFactory.warning('Esports Access Revoked', `Removed all \`TEsports\` roles/tasks from <@${targetUserId}>.`)],
      components: [],
    });
  }
}

export async function handleTAllowSelect(interaction: StringSelectMenuInteraction, client: InfaClient): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const targetUserId = interaction.customId.split(':')[2];
  if (!targetUserId) return;

  const member = interaction.member as GuildMember | null;
  if (!client.services.userModPerms.isStrictAdmin(interaction.guild, interaction.user.id, member, interaction.memberPermissions?.bitfield)) {
    await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', 'Only Server Admins or the Bot Owner can modify `Tallow` permissions.')], ephemeral: true });
    return;
  }

  const saved = await client.services.userModPerms.setPermissions(
    interaction.guildId,
    targetUserId,
    interaction.values,
    interaction.user.id
  );

  await client.services.serverLogs
    .sendLog(
      interaction.guild,
      'securityLogChannelId',
      EmbedFactory.info(
        'Member Permissions Updated (Tallow)',
        `Admin: <@${interaction.user.id}>\nTarget: <@${targetUserId}>\nAllowed: ${saved.length ? saved.map((k) => `\`${k}\``).join(', ') : '*None*'}`
      )
    )
    .catch(() => undefined);

  await interaction.update({
    embeds: [
      EmbedFactory.success(
        'Permissions Saved',
        `Updated permissions for <@${targetUserId}>:\n${saved.length ? saved.map((k) => `• \`${k}\``).join('\n') : '*No special permissions allowed.*'}`
      ),
    ],
    components: [],
  });
}

export async function handleTAllowButton(interaction: ButtonInteraction, client: InfaClient): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, action, targetUserId] = interaction.customId.split(':');
  if (!targetUserId) return;

  const member = interaction.member as GuildMember | null;
  if (!client.services.userModPerms.isStrictAdmin(interaction.guild, interaction.user.id, member, interaction.memberPermissions?.bitfield)) {
    await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', 'Only Server Admins or the Bot Owner can modify `Tallow` permissions.')], ephemeral: true });
    return;
  }

  if (action === 'clear') {
    await client.services.userModPerms.clearPermissions(interaction.guildId, targetUserId);
    await interaction.update({
      embeds: [EmbedFactory.warning('Permissions Revoked', `Removed all \`Tallow\` permissions from <@${targetUserId}>.`)],
      components: [],
    });
  }
}

export async function handleTPruneButton(interaction: ButtonInteraction, client: InfaClient): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, decision, daysStr, actorId] = interaction.customId.split(':');
  if (interaction.user.id !== actorId && !client.services.permissions.isBotOwner(interaction.user.id)) {
    await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', 'Only the command sender can confirm prune.')], ephemeral: true });
    return;
  }
  if (decision === 'cancel') {
    await interaction.update({ embeds: [EmbedFactory.info('Prune Cancelled', 'No members were pruned.')], components: [] });
    return;
  }
  const days = Math.max(1, Math.min(30, Number(daysStr) || 7));
  await interaction.deferUpdate();
  const pruned = await interaction.guild.members.prune({ days, reason: `Pruned via Tprune by ${interaction.user.id}` });
  await client.services.serverLogs
    .sendLog(interaction.guild, 'memberLogChannelId', EmbedFactory.error('Members Pruned (Tprune)', `<@${interaction.user.id}> pruned **${pruned}** inactive member(s) (${days}d).`))
    .catch(() => undefined);
  await interaction.editReply({
    embeds: [EmbedFactory.success('Prune Complete', `Removed **${pruned}** inactive member(s) (${days}+ days inactive).`)],
    components: [],
  });
}

async function deny(message: Message, client: InfaClient, cmdName: string): Promise<true> {
  const warn = await message.reply({ embeds: [EmbedFactory.error('Access Denied', PERMISSION_DENIED_MESSAGE)] }).catch(() => null);
  if (warn) setTimeout(() => void warn.delete().catch(() => undefined), 5000);
  if (message.guild) {
    await client.services.serverLogs
      .sendLog(message.guild, 'securityLogChannelId', EmbedFactory.warning('Unauthorized T-Command Attempt', `<@${message.author.id}> tried \`${cmdName}\` without permission.`))
      .catch(() => undefined);
  }
  return true;
}

/**
 * Unified handler for all T-prefix text commands (case-insensitive).
 * Strict security: ONLY Admins, Server Owner, Bot Owner, or users granted the specific permission via Tallow!
 */
export async function handleAllTCommands(message: Message, client: InfaClient): Promise<boolean> {
  if (!message.guild || !message.guildId || message.author.bot) return false;
  if (message.channel.type !== ChannelType.GuildText) return false;

  const raw = message.content.trim();
  if (!/^t[a-z]/i.test(raw)) return false;

  const tokens = raw.split(/\s+/);
  const cmd = tokens[0]!.toLowerCase();
  const member = message.member as GuildMember | null;
  const guild = message.guild;
  const ch = message.channel as TextChannel;

  const checkPerm = (perm: TAllowPermKey) =>
    client.services.userModPerms.hasPermission(guild, message.author.id, perm, member, member?.permissions.bitfield);
  const isAdmin = () =>
    client.services.userModPerms.isStrictAdmin(guild, message.author.id, member, member?.permissions.bitfield);

  try {
    // --- TEsports @user (Admin / Bot Owner only) ---
    if (cmd === 'tesports') {
      if (!isAdmin()) return deny(message, client, 'TEsports');
      const targetId = extractSnowflake(tokens[1]);
      if (!targetId) {
        await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `TEsports @user`')] });
        return true;
      }
      const current = await client.services.userModPerms.getUserGrants(guild.id, targetId);
      await message.reply({
        embeds: [
          EmbedFactory.info(
            'Manage Esports Manager Access (TEsports)',
            `Select which esports manager tasks to allow for <@${targetId}>:\n\n• **Tournament Manager** (create/edit tournaments, results, slots)\n• **Scrim Manager** (create/edit scrims, slots, teams, IDP)\n• **Slot Manager** (assign, swap, reserve, lock, export slots)\n• **Verification Manager** (view/approve/reject SS & campaigns)\n• **Moderator** (reports, announcements, AutoMod)`
          ),
        ],
        components: buildTEsportsMenu(targetId, current),
      });
      return true;
    }

    // --- Tallow @user (Admin / Bot Owner only) ---
    if (cmd === 'tallow') {
      if (!isAdmin()) return deny(message, client, 'Tallow');
      const targetId = extractSnowflake(tokens[1]);
      if (!targetId) {
        await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `Tallow @user`')] });
        return true;
      }
      const current = await client.services.userModPerms.getUserGrants(guild.id, targetId);
      await message.reply({
        embeds: [
          EmbedFactory.info(
            'Manage Member Bot Permissions',
            `Select which commands/permissions to allow for <@${targetId}> below:`
          ),
        ],
        components: buildTAllowMenu(targetId, current),
      });
      return true;
    }

    // --- Trevoke @user (Admin / Bot Owner only) ---
    if (cmd === 'trevoke') {
      if (!isAdmin()) return deny(message, client, 'Trevoke');
      const targetId = extractSnowflake(tokens[1]);
      if (!targetId) {
        await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `Trevoke @user`')] });
        return true;
      }
      await client.services.userModPerms.clearPermissions(guild.id, targetId);
      await message.reply({ embeds: [EmbedFactory.warning('Permissions Revoked', `Cleared all \`Tallow\` permissions for <@${targetId}>.`)] });
      return true;
    }

    // --- Tlock / Tunlock / Tclear <n> / Tclearall ---
    if (cmd === 'tlock') {
      if (!(await checkPerm('CHANNEL_MANAGE'))) return deny(message, client, 'Tlock');
      await lockTextChannel(ch, message.author.id);
      await ch.send({ embeds: [EmbedFactory.warning('Channel Locked', `Locked by <@${message.author.id}>. Use \`Tunlock\` to reopen.`)] });
      return true;
    }
    if (cmd === 'tunlock') {
      if (!(await checkPerm('CHANNEL_MANAGE'))) return deny(message, client, 'Tunlock');
      await unlockTextChannel(ch, message.author.id);
      await ch.send({ embeds: [EmbedFactory.success('Channel Unlocked', `Unlocked by <@${message.author.id}>.`)] });
      return true;
    }
    if (cmd === 'tclear') {
      if (!(await checkPerm('CHANNEL_MANAGE'))) return deny(message, client, 'Tclear');
      const n = Number(tokens[1]);
      if (!Number.isInteger(n) || n < 1 || n > 500) {
        await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `Tclear 10` (1–500 messages)')] });
        return true;
      }
      await message.delete().catch(() => undefined);
      const { deleted, skippedOld } = await clearLastMessages(ch, n);
      const info = await ch.send({
        embeds: [EmbedFactory.success('Messages Cleared', `Deleted **${deleted}** message(s).${skippedOld ? ` (${skippedOld} >14d skipped)` : ''}`)],
      });
      setTimeout(() => void info.delete().catch(() => undefined), 4000);
      return true;
    }
    if (cmd === 'tclearall') {
      if (!(await checkPerm('CHANNEL_MANAGE'))) return deny(message, client, 'Tclearall');
      await message.reply({
        embeds: [EmbedFactory.error('Confirm Clear All Messages', `Wipe **ALL messages** in <#${ch.id}>? (Preserves category, name, topic & perms.)`)],
        components: [buildClearAllConfirmRow(ch.id, message.author.id)],
      });
      return true;
    }

    // --- Tjoinvc / Tleavevc ---
    if (cmd === 'tjoinvc') {
      if (!(await checkPerm('VC_CONTROL'))) return deny(message, client, 'Tjoinvc');
      const vc = member?.voice.channel;
      if (!vc) {
        await message.reply({ embeds: [EmbedFactory.error('Join a VC First', 'Join a voice channel and type `Tjoinvc` (or use `/vc join`).')] });
        return true;
      }
      await client.services.voiceStay.joinAndStay(guild, vc);
      await message.reply({ embeds: [EmbedFactory.success('Joined Voice Channel', `Staying in <#${vc.id}> until \`Tleavevc\` or \`/vc leave\`.`)] });
      return true;
    }
    if (cmd === 'tleavevc') {
      if (!(await checkPerm('VC_CONTROL'))) return deny(message, client, 'Tleavevc');
      await client.services.voiceStay.leave(guild.id);
      await message.reply({ embeds: [EmbedFactory.warning('Left Voice Channel', 'Disconnected from voice channel.')] });
      return true;
    }

    // --- Tban @user [reason] ---
    if (cmd === 'tban') {
      if (!(await checkPerm('BAN'))) return deny(message, client, 'Tban');
      const targetId = extractSnowflake(tokens[1]);
      if (!targetId) {
        await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `Tban @user reason`')] });
        return true;
      }
      const reason = tokens.slice(2).join(' ') || `Banned via Tban by ${message.author.tag}`;
      const targetMember = await guild.members.fetch(targetId).catch(() => null);
      if (targetMember && !targetMember.bannable) {
        await message.reply({ embeds: [EmbedFactory.error('Cannot Ban', 'I cannot ban this member (role hierarchy or missing Ban Members perm).')] });
        return true;
      }
      await guild.members.ban(targetId, { reason });
      await message.reply({ embeds: [EmbedFactory.error('Member Banned', `<@${targetId}> banned by <@${message.author.id}>.\nReason: ${reason}`)] });
      return true;
    }

    // --- Tkick @user [reason] ---
    if (cmd === 'tkick') {
      if (!(await checkPerm('KICK'))) return deny(message, client, 'Tkick');
      const targetId = extractSnowflake(tokens[1]);
      if (!targetId) {
        await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `Tkick @user reason`')] });
        return true;
      }
      const reason = tokens.slice(2).join(' ') || `Kicked via Tkick by ${message.author.tag}`;
      const targetMember = await guild.members.fetch(targetId).catch(() => null);
      if (!targetMember) {
        await message.reply({ embeds: [EmbedFactory.error('Not Found', 'Member not found in this server.')] });
        return true;
      }
      if (!targetMember.kickable) {
        await message.reply({ embeds: [EmbedFactory.error('Cannot Kick', 'I cannot kick this member (role hierarchy or missing Kick Members perm).')] });
        return true;
      }
      await targetMember.kick(reason);
      await message.reply({ embeds: [EmbedFactory.warning('Member Kicked', `<@${targetId}> kicked by <@${message.author.id}>.\nReason: ${reason}`)] });
      return true;
    }

    // --- Ttimeout @user <minutes> [reason] / Tuntimeout @user ---
    if (cmd === 'ttimeout') {
      if (!(await checkPerm('TIMEOUT'))) return deny(message, client, 'Ttimeout');
      const targetId = extractSnowflake(tokens[1]);
      const mins = Number(tokens[2]);
      if (!targetId || !Number.isFinite(mins) || mins < 1 || mins > 40320) {
        await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `Ttimeout @user 10 spam` (1–40320 minutes)')] });
        return true;
      }
      const reason = tokens.slice(3).join(' ') || `Timed out via Ttimeout by ${message.author.tag}`;
      const targetMember = await guild.members.fetch(targetId).catch(() => null);
      if (!targetMember || !targetMember.moderatable) {
        await message.reply({ embeds: [EmbedFactory.error('Cannot Timeout', 'Member not found or above my role hierarchy.')] });
        return true;
      }
      await targetMember.timeout(mins * 60_000, reason);
      await message.reply({ embeds: [EmbedFactory.warning('Member Timed Out', `<@${targetId}> timed out for **${mins}m**.\nReason: ${reason}`)] });
      return true;
    }
    if (cmd === 'tuntimeout') {
      if (!(await checkPerm('TIMEOUT'))) return deny(message, client, 'Tuntimeout');
      const targetId = extractSnowflake(tokens[1]);
      if (!targetId) {
        await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `Tuntimeout @user`')] });
        return true;
      }
      const targetMember = await guild.members.fetch(targetId).catch(() => null);
      if (!targetMember) return true;
      await targetMember.timeout(null, `Timeout removed by ${message.author.tag}`);
      await message.reply({ embeds: [EmbedFactory.success('Timeout Removed', `Removed timeout from <@${targetId}>.`)] });
      return true;
    }

    // --- Tprune <days> ---
    if (cmd === 'tprune') {
      if (!(await checkPerm('PRUNE'))) return deny(message, client, 'Tprune');
      const days = Math.max(1, Math.min(30, Number(tokens[1]) || 7));
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`tprune:confirm:${days}:${message.author.id}`).setLabel(`Confirm Prune (${days}d)`).setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`tprune:cancel:${days}:${message.author.id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary)
      );
      await message.reply({
        embeds: [EmbedFactory.error('Confirm Member Prune', `Remove inactive members with no roles who haven't been active in **${days}+ days**?`)],
        components: [row],
      });
      return true;
    }

    // --- Trole / Troles: add | remove | create | delete | update ---
    if (cmd === 'trole' || cmd === 'troles') {
      const sub = (tokens[1] ?? '').toLowerCase();

      if (sub === 'add' || sub === 'remove') {
        if (!(await checkPerm('ROLE_UPDATE'))) return deny(message, client, `Trole ${sub}`);
        const targetId = extractSnowflake(tokens[2]);
        const roleId = extractSnowflake(tokens[3]);
        if (!targetId || !roleId) {
          await message.reply({ embeds: [EmbedFactory.error('Usage', `Example: \`Trole ${sub} @user @role\``)] });
          return true;
        }
        const targetMember = await guild.members.fetch(targetId).catch(() => null);
        const role = guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId).catch(() => null));
        if (!targetMember || !role) {
          await message.reply({ embeds: [EmbedFactory.error('Not Found', 'Could not find member or role.')] });
          return true;
        }
        if (sub === 'add') {
          await targetMember.roles.add(role, `Added via Trole add by ${message.author.tag}`);
          await message.reply({ embeds: [EmbedFactory.success('Role Added', `Added <@&${role.id}> to <@${targetId}>.`)] });
        } else {
          await targetMember.roles.remove(role, `Removed via Trole remove by ${message.author.tag}`);
          await message.reply({ embeds: [EmbedFactory.info('Role Removed', `Removed <@&${role.id}> from <@${targetId}>.`)] });
        }
        return true;
      }

      if (sub === 'create') {
        if (!(await checkPerm('ROLE_CREATE'))) return deny(message, client, 'Trole create');
        const rest = tokens.slice(2);
        const hexToken = rest.find((t) => /^#[0-9a-f]{6}$/i.test(t));
        const name = rest.filter((t) => t !== hexToken).join(' ').trim();
        if (!name) {
          await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `Trole create Scrim VIP #10B981`')] });
          return true;
        }
        const created = await guild.roles.create({
          name,
          ...(hexToken ? { color: hexToken as `#${string}` } : {}),
          reason: `Created via Trole create by ${message.author.tag}`,
        });
        await message.reply({ embeds: [EmbedFactory.success('Role Created', `Created <@&${created.id}>.`)] });
        return true;
      }

      if (sub === 'delete') {
        if (!(await checkPerm('ROLE_DELETE'))) return deny(message, client, 'Trole delete');
        const roleId = extractSnowflake(tokens[2]);
        const role = roleId ? guild.roles.cache.get(roleId) : null;
        if (!role) {
          await message.reply({ embeds: [EmbedFactory.error('Usage', 'Example: `Trole delete @role`')] });
          return true;
        }
        const roleName = role.name;
        await role.delete(`Deleted via Trole delete by ${message.author.tag}`);
        await message.reply({ embeds: [EmbedFactory.error('Role Deleted', `Deleted role **${roleName}**.`)] });
        return true;
      }

      if (sub === 'update') {
        if (!(await checkPerm('ROLE_UPDATE'))) return deny(message, client, 'Troles update');
        const roleId = extractSnowflake(tokens[2]);
        const role = roleId ? guild.roles.cache.get(roleId) : null;
        if (!role) {
          await message.reply({ embeds: [EmbedFactory.error('Usage', 'Examples:\n`Troles update @role name:New Name`\n`Troles update @role color:#10B981`')] });
          return true;
        }
        const argStr = tokens.slice(3).join(' ');
        const nameMatch = /name:([^\n#]+)/i.exec(argStr);
        const colorMatch = /color:(#[0-9a-f]{6})/i.exec(argStr);
        if (!nameMatch && !colorMatch) {
          await message.reply({ embeds: [EmbedFactory.error('Nothing to Update', 'Specify `name:New Name` and/or `color:#10B981`.')] });
          return true;
        }
        await role.edit({
          ...(nameMatch ? { name: nameMatch[1]!.trim() } : {}),
          ...(colorMatch ? { color: colorMatch[1] as `#${string}` } : {}),
          reason: `Updated via Troles update by ${message.author.tag}`,
        });
        await message.reply({ embeds: [EmbedFactory.success('Role Updated', `Updated <@&${role.id}>.`)] });
        return true;
      }

      await message.reply({
        embeds: [EmbedFactory.info('Trole Commands', '`Trole add @user @role`\n`Trole remove @user @role`\n`Trole create Name #10B981`\n`Trole delete @role`\n`Troles update @role name:NewName color:#10B981`')],
      });
      return true;
    }

    // Not one of our T-commands — ignore normal chat messages starting with 't' (e.g. "thanks", "team")
    return false;
  } catch (err) {
    const reply = await message
      .reply({ embeds: [EmbedFactory.error('Command Failed', err instanceof Error ? err.message : 'Unexpected error (check bot role hierarchy & perms).')] })
      .catch(() => null);
    if (reply) setTimeout(() => void reply.delete().catch(() => undefined), 6000);
    return true;
  }
}

export function isBotOwnerOrAdminForMentionEveryone(
  message: Message,
  client: InfaClient
): Promise<boolean> {
  if (!message.guild) return Promise.resolve(true);
  const member = message.member as GuildMember | null;
  if (member?.permissions.has(PermissionFlagsBits.MentionEveryone)) return Promise.resolve(true);
  return client.services.userModPerms.hasPermission(
    message.guild,
    message.author.id,
    'MENTION_EVERYONE',
    member,
    member?.permissions.bitfield
  );
}
