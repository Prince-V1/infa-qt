import { SlashCommandBuilder, type GuildMember } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import { buildTAllowMenu, buildTEsportsMenu } from '../../services/TModSuite.js';

export const tallowCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('tallow')
    .setDescription('Admin/Owner only: choose exactly which moderation permissions to allow a member')
    .addUserOption((o) => o.setName('user').setDescription('Member to configure permissions for').setRequired(true)),

  async execute(interaction, { client }) {
    if (!interaction.guild || !interaction.guildId) return;
    const member = interaction.member as GuildMember | null;
    if (!client.services.userModPerms.isStrictAdmin(interaction.guild, interaction.user.id, member, interaction.memberPermissions?.bitfield)) {
      await interaction.reply({
        embeds: [EmbedFactory.error('Access Denied', 'Only Server Admins or the Bot Owner can use `/tallow`.')],
        ephemeral: true,
      });
      return;
    }

    const target = interaction.options.getUser('user', true);
    const current = await client.services.userModPerms.getUserGrants(interaction.guildId, target.id);
    await interaction.reply({
      embeds: [
        EmbedFactory.info(
          'Manage Member Bot Permissions',
          `Select which permissions to allow for <@${target.id}>:`
        ),
      ],
      components: buildTAllowMenu(target.id, current),
      ephemeral: true,
    });
  },
};

export const tesportsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('tesports')
    .setDescription('Admin/Owner only: assign Esports manager tasks (Tournament, Scrim, Slot, Verify, Mod)')
    .addUserOption((o) => o.setName('user').setDescription('Member to configure esports access for').setRequired(true)),

  async execute(interaction, { client }) {
    if (!interaction.guild || !interaction.guildId) return;
    const member = interaction.member as GuildMember | null;
    if (!client.services.userModPerms.isStrictAdmin(interaction.guild, interaction.user.id, member, interaction.memberPermissions?.bitfield)) {
      await interaction.reply({
        embeds: [EmbedFactory.error('Access Denied', 'Only Server Admins or the Bot Owner can use `/tesports`.')],
        ephemeral: true,
      });
      return;
    }

    const target = interaction.options.getUser('user', true);
    const current = await client.services.userModPerms.getUserGrants(interaction.guildId, target.id);
    await interaction.reply({
      embeds: [
        EmbedFactory.info(
          'Manage Esports Manager Access (TEsports)',
          `Select which esports manager tasks to allow for <@${target.id}>:`
        ),
      ],
      components: buildTEsportsMenu(target.id, current),
      ephemeral: true,
    });
  },
};
