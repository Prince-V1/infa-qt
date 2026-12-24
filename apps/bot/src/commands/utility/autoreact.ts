import { SlashCommandBuilder } from 'discord.js';
import { PERMISSION_DENIED_MESSAGE } from '@infa-qt/shared';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const autoreactCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('autoreact')
    .setDescription('Auto-react with an emoji when specific users (or the bot owner) are mentioned')
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Set an auto-reaction emoji for a mentioned user')
        .addUserOption((o) => o.setName('user').setDescription('User to react for').setRequired(true))
        .addStringOption((o) => o.setName('emoji').setDescription('Emoji (e.g. 👑 or custom emoji)').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove auto-reaction for a user')
        .addUserOption((o) => o.setName('user').setDescription('Target user').setRequired(true))
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List active auto-reactions in this server'))
    .addSubcommand((sub) =>
      sub
        .setName('owner')
        .setDescription('Bot Owner only: enable or disable default 👑 crown auto-reaction')
        .addBooleanOption((o) => o.setName('enabled').setDescription('Enable 👑 on mention').setRequired(true))
    ),

  async execute(interaction, { client }) {
    if (!interaction.guildId || !interaction.guild) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'list') {
      const list = await client.services.autoReact.listReactions(interaction.guildId);
      const settings = await client.services.db.guildSettings.findUnique({ where: { guildId: interaction.guildId } });
      const ownerStatus = (settings?.ownerAutoReactEnabled ?? true) ? 'ENABLED (👑)' : 'DISABLED';
      const lines = list.map((r) => `• <@${r.targetUserId}> → ${r.emoji}`);
      await interaction.reply({
        embeds: [
          EmbedFactory.info(
            'Auto-Reactions',
            `**Default Bot Owner Crown:** ${ownerStatus}\n\n${lines.length ? lines.join('\n') : 'No custom user auto-reactions yet.'}`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'owner') {
      if (!client.services.permissions.isBotOwner(interaction.user.id)) {
        await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', PERMISSION_DENIED_MESSAGE)], ephemeral: true });
        return;
      }
      const enabled = interaction.options.getBoolean('enabled', true);
      await client.services.autoReact.setOwnerDefaultEnabled(interaction.guildId, enabled);
      await interaction.reply({
        embeds: [EmbedFactory.success('Owner Auto-React Updated', `Default 👑 reaction on owner mention is now **${enabled ? 'ENABLED' : 'DISABLED'}**.`)],
        ephemeral: true,
      });
      return;
    }

    // set / remove require SERVER_SETUP permission
    const roleIds =
      interaction.member && 'roles' in interaction.member
        ? Array.isArray(interaction.member.roles)
          ? interaction.member.roles
          : [...interaction.member.roles.cache.keys()]
        : [];
    await client.services.permissions.assertCanPerform(
      {
        guildId: interaction.guildId,
        userId: interaction.user.id,
        roleIds,
        isGuildOwner: interaction.guild.ownerId === interaction.user.id,
        discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
      },
      'SERVER_SETUP'
    );

    const target = interaction.options.getUser('user', true);
    // Protect Bot Owner auto-react from non-owner overrides
    if (
      client.services.permissions.isBotOwner(target.id) &&
      !client.services.permissions.isBotOwner(interaction.user.id)
    ) {
      await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', 'Only the Bot Owner can modify the owner auto-reaction.')], ephemeral: true });
      return;
    }

    if (sub === 'set') {
      const emoji = interaction.options.getString('emoji', true);
      await client.services.autoReact.setReaction(interaction.guildId, target.id, emoji, interaction.user.id);
      await interaction.reply({
        embeds: [EmbedFactory.success('Auto-Reaction Saved', `When <@${target.id}> is mentioned, INFA QT will react with ${emoji}.`)],
        ephemeral: true,
      });
      return;
    }

    const removed = await client.services.autoReact.removeReaction(interaction.guildId, target.id);
    await interaction.reply({
      embeds: [
        EmbedFactory.info(
          removed ? 'Auto-Reaction Removed' : 'Not Found',
          removed ? `Removed custom auto-reaction for <@${target.id}>.` : `<@${target.id}> had no custom auto-reaction.`
        ),
      ],
      ephemeral: true,
    });
  },
};
