import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const reportSetupCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('reportsetup')
    .setDescription('Create a private Reports category where /report opens private channels'),
  requiredAction: 'SERVER_SETUP',

  async execute(interaction, { client }) {
    if (!interaction.guild || !interaction.guildId) return;
    await interaction.deferReply({ ephemeral: true });

    const me = interaction.guild.members.me ?? (await interaction.guild.members.fetchMe().catch(() => null));
    if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
      await interaction.editReply({
        embeds: [EmbedFactory.error('Missing Permission', 'INFA QT needs **"Manage Channels"** permission.')],
      });
      return;
    }

    const settings = await client.services.db.guildSettings.findUnique({ where: { guildId: interaction.guildId } });
    let category =
      settings?.reportCategoryId
        ? (interaction.guild.channels.cache.get(settings.reportCategoryId) ??
            (await interaction.guild.channels.fetch(settings.reportCategoryId).catch(() => null)))
        : null;

    if (!category || category.type !== ChannelType.GuildCategory) {
      const modRoles = Array.from(
        new Set([
          ...(settings?.adminRoleIds ?? []),
          ...(settings?.managerRoleIds ?? []),
          ...(settings?.moderatorRoleIds ?? []),
        ])
      ).filter((id) => interaction.guild!.roles.cache.has(id));

      category = await interaction.guild.channels.create({
        name: 'INFA QT — REPORTS',
        type: ChannelType.GuildCategory,
        permissionOverwrites: [
          { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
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
          ...modRoles.map((rid) => ({
            id: rid,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
            ],
          })),
        ],
        reason: `Private reports category setup by ${interaction.user.id}`,
      });
    }

    await client.services.db.guildSettings.upsert({
      where: { guildId: interaction.guildId },
      update: { reportCategoryId: category.id },
      create: { guildId: interaction.guildId, reportCategoryId: category.id },
    });

    await interaction.editReply({
      embeds: [
        EmbedFactory.success(
          'Private Reports Category Ready',
          `Category: <#${category.id}> *(hidden from \`@everyone\`)*.\nWhenever any member runs \`/report create\`, a **private channel** will open under this category visible only to the reporter and staff.`
        ),
      ],
    });
  },
};
