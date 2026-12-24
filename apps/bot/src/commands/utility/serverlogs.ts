import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import { LOG_CHANNEL_SPECS } from '../../services/ServerLogService.js';

export const serverlogsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('serverlogs')
    .setDescription('Create and manage private server log channels with viewer access control')
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setDescription('Create private category + all 8 private log channels (select who can view)')
        .addRoleOption((o) => o.setName('view_role').setDescription('Role allowed to view private logs (read-only)'))
        .addRoleOption((o) => o.setName('view_role_2').setDescription('Second role allowed to view private logs'))
        .addUserOption((o) => o.setName('view_user').setDescription('Specific user allowed to view private logs'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('access')
        .setDescription('Grant or revoke access to the private server logs category & all 8 channels')
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('Add or remove viewer access')
            .setRequired(true)
            .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' })
        )
        .addRoleOption((o) => o.setName('role').setDescription('Role to grant/revoke'))
        .addUserOption((o) => o.setName('user').setDescription('User to grant/revoke'))
    )
    .addSubcommand((sub) => sub.setName('view').setDescription('View private log channels & who has access'))
    .addSubcommand((sub) => sub.setName('disable').setDescription('Stop logging (keeps existing channels & history)')),
  requiredAction: 'SERVER_SETUP',

  async execute(interaction, { client }) {
    if (!interaction.guild || !interaction.guildId) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'setup') {
      await interaction.deferReply({ ephemeral: true });
      try {
        const viewerRoleIds = [
          interaction.options.getRole('view_role')?.id,
          interaction.options.getRole('view_role_2')?.id,
        ].filter((id): id is string => Boolean(id));
        const viewerUser = interaction.options.getUser('view_user');

        const res = await client.services.serverLogs.setupPrivateLogSuite(
          interaction.guild,
          interaction.user.id,
          {
            viewerRoleIds,
            viewerUserIds: viewerUser ? [viewerUser.id] : [],
          }
        );

        const listLines = LOG_CHANNEL_SPECS.map(
          (s) => `• ${s.label}: <#${res.channels[s.key]}>`
        ).join('\n');

        const accessText = [
          res.viewerRoleIds.length ? `Roles: ${res.viewerRoleIds.map((r) => `<@&${r}>`).join(', ')}` : 'Roles: Admins/Owner only',
          res.viewerUserIds.length ? `Users: ${res.viewerUserIds.map((u) => `<@${u}>`).join(', ')}` : null,
        ]
          .filter(Boolean)
          .join('\n');

        await interaction.editReply({
          embeds: [
            EmbedFactory.success(
              'Private Server Logs Ready (8 Channels)',
              `Private category <#${res.categoryId}> is hidden from \`@everyone\`.\n\n${listLines}\n\n**Who Can View:**\n${accessText}\n\n*Use \`/serverlogs access\` anytime to add or remove viewers.*`
            ),
          ],
        });
      } catch (err) {
        await interaction.editReply({
          embeds: [EmbedFactory.error('Server Logs Setup Failed', err instanceof Error ? err.message : 'Failed to set up server logs.')],
        });
      }
      return;
    }

    if (sub === 'access') {
      const action = interaction.options.getString('action', true);
      const role = interaction.options.getRole('role');
      const user = interaction.options.getUser('user');
      if (!role && !user) {
        await interaction.reply({ embeds: [EmbedFactory.error('Selection Required', 'Select at least a role or user.')], ephemeral: true });
        return;
      }
      await interaction.deferReply({ ephemeral: true });
      try {
        const updated = await client.services.serverLogs.updateViewerAccess(interaction.guild, interaction.user.id, {
          ...(action === 'add' ? { addRoleId: role?.id, addUserId: user?.id } : { removeRoleId: role?.id, removeUserId: user?.id }),
        });
        await interaction.editReply({
          embeds: [
            EmbedFactory.success(
              'Log Access Updated',
              `Roles: ${updated.viewerRoleIds.map((r) => `<@&${r}>`).join(', ') || 'None'}\nUsers: ${updated.viewerUserIds.map((u) => `<@${u}>`).join(', ') || 'None'}`
            ),
          ],
        });
      } catch (err) {
        await interaction.editReply({
          embeds: [EmbedFactory.error('Access Update Failed', err instanceof Error ? err.message : 'Could not update access.')],
        });
      }
      return;
    }

    if (sub === 'disable') {
      await client.services.db.guildSettings.upsert({
        where: { guildId: interaction.guildId },
        update: {
          messageLogChannelId: null,
          memberLogChannelId: null,
          channelLogChannelId: null,
          roleLogChannelId: null,
          voiceLogChannelId: null,
          emojiLogChannelId: null,
          reactionLogChannelId: null,
          securityLogChannelId: null,
        },
        create: { guildId: interaction.guildId },
      });
      client.services.serverLogs.invalidateCache(interaction.guildId);
      await interaction.reply({
        embeds: [EmbedFactory.warning('Server Logs Disabled', 'Log channels unlinked (existing history preserved).')],
        ephemeral: true,
      });
      return;
    }

    const [channels, settings] = await Promise.all([
      client.services.serverLogs.getLogChannels(interaction.guildId),
      client.services.db.guildSettings.findUnique({ where: { guildId: interaction.guildId } }),
    ]);

    const lines = LOG_CHANNEL_SPECS.map(
      (s) => `${s.label}: ${channels[s.key] ? `<#${channels[s.key]}>` : 'Not set'}`
    );
    const viewers = [
      `Viewer Roles: ${settings?.logViewerRoleIds.map((r) => `<@&${r}>`).join(', ') || 'None'}`,
      `Viewer Users: ${settings?.logViewerUserIds.map((u) => `<@${u}>`).join(', ') || 'None'}`,
    ];

    await interaction.reply({
      embeds: [EmbedFactory.info('Server Logs Status', `${lines.join('\n')}\n\n${viewers.join('\n')}`)],
      ephemeral: true,
    });
  },
};
