import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const serverlogsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('serverlogs')
    .setDescription('Create and manage private server audit & security log channels')
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setDescription('Auto-create a private category with message, role, channel, voice, member, and security logs')
    )
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('Show currently configured private server log channels')
    )
    .addSubcommand((sub) =>
      sub.setName('disable').setDescription('Stop logging to the private server log channels (keeps history)')
    ),
  requiredAction: 'SERVER_SETUP',

  async execute(interaction, { client }) {
    if (!interaction.guild || !interaction.guildId) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'setup') {
      await interaction.deferReply({ ephemeral: true });
      try {
        const { categoryId, channels } = await client.services.serverLogs.setupPrivateLogSuite(
          interaction.guild,
          interaction.user.id
        );

        const embed = EmbedFactory.success(
          'Private Server Logs Ready',
          `Created private category <#${categoryId}>:\n\n` +
            `• Messages (edit/delete): <#${channels.messageLogChannelId}>\n` +
            `• Roles (who added/removed): <#${channels.roleLogChannelId}>\n` +
            `• Channels (create/edit/delete): <#${channels.channelLogChannelId}>\n` +
            `• Voice (join/switch/leave + stay time): <#${channels.voiceLogChannelId}>\n` +
            `• Members (join/leave/kick): <#${channels.memberLogChannelId}>\n` +
            `• Security Alerts (rapid deletes/bots): <#${channels.securityLogChannelId}>\n\n` +
            `*Tip: Grant **Manage Channels**, **Manage Roles**, and **View Audit Log** so the category stays hidden from \`@everyone\` and logs show who made every change.*`
        );
        await interaction.editReply({ embeds: [embed] });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to create server log channels.';
        await interaction.editReply({
          embeds: [EmbedFactory.error('Server Logs Setup Failed', msg)],
        });
      }
      return;
    }

    if (sub === 'disable') {
      await client.services.db.guildSettings.upsert({
        where: { guildId: interaction.guildId },
        update: {
          messageLogChannelId: null,
          roleLogChannelId: null,
          channelLogChannelId: null,
          voiceLogChannelId: null,
          memberLogChannelId: null,
          securityLogChannelId: null,
        },
        create: { guildId: interaction.guildId },
      });
      client.services.serverLogs.invalidateCache(interaction.guildId);
      await interaction.reply({
        embeds: [EmbedFactory.warning('Server Logs Disabled', 'Log channels unlinked (existing channel history preserved).')],
        ephemeral: true,
      });
      return;
    }

    const ch = await client.services.serverLogs.getLogChannels(interaction.guildId);
    const lines = [
      `Message Logs: ${ch.messageLogChannelId ? `<#${ch.messageLogChannelId}>` : 'Not set'}`,
      `Role Logs: ${ch.roleLogChannelId ? `<#${ch.roleLogChannelId}>` : 'Not set'}`,
      `Channel Logs: ${ch.channelLogChannelId ? `<#${ch.channelLogChannelId}>` : 'Not set'}`,
      `Voice Logs: ${ch.voiceLogChannelId ? `<#${ch.voiceLogChannelId}>` : 'Not set'}`,
      `Member Logs: ${ch.memberLogChannelId ? `<#${ch.memberLogChannelId}>` : 'Not set'}`,
      `Security Logs: ${ch.securityLogChannelId ? `<#${ch.securityLogChannelId}>` : 'Not set'}`,
    ];
    await interaction.reply({
      embeds: [EmbedFactory.info('Server Log Channels', lines.join('\n'))],
      ephemeral: true,
    });
  },
};
