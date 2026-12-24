import { ChannelType, SlashCommandBuilder, type TextChannel } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import {
  buildClearAllConfirmRow,
  clearLastMessages,
  lockTextChannel,
  unlockTextChannel,
} from '../../services/ModerationActions.js';

export const tlockCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('tlock')
    .setDescription('Lock the current channel so members cannot send messages (alias: Tlock)'),
  requiredAction: 'AUTOMOD_MANAGE',
  async execute(interaction, { client }) {
    if (!interaction.guild || interaction.channel?.type !== ChannelType.GuildText) {
      await interaction.reply({ embeds: [EmbedFactory.error('Invalid Channel', 'Use this inside a standard text channel.')], ephemeral: true });
      return;
    }
    const ch = interaction.channel as TextChannel;
    await lockTextChannel(ch, interaction.user.id);
    await interaction.reply({
      embeds: [EmbedFactory.warning('Channel Locked', `Chat locked by <@${interaction.user.id}>. Use \`Tunlock\` or \`/tunlock\` to reopen.`)],
    });
    await client.services.serverLogs
      .sendLog(interaction.guild, 'channelLogChannelId', EmbedFactory.warning('Channel Locked', `<#${ch.id}> locked by <@${interaction.user.id}>.`))
      .catch(() => undefined);
  },
};

export const tunlockCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('tunlock')
    .setDescription('Unlock the current channel so members can send messages (alias: Tunlock)'),
  requiredAction: 'AUTOMOD_MANAGE',
  async execute(interaction, { client }) {
    if (!interaction.guild || interaction.channel?.type !== ChannelType.GuildText) {
      await interaction.reply({ embeds: [EmbedFactory.error('Invalid Channel', 'Use this inside a standard text channel.')], ephemeral: true });
      return;
    }
    const ch = interaction.channel as TextChannel;
    await unlockTextChannel(ch, interaction.user.id);
    await interaction.reply({
      embeds: [EmbedFactory.success('Channel Unlocked', `Chat unlocked by <@${interaction.user.id}>.`)],
    });
    await client.services.serverLogs
      .sendLog(interaction.guild, 'channelLogChannelId', EmbedFactory.success('Channel Unlocked', `<#${ch.id}> unlocked by <@${interaction.user.id}>.`))
      .catch(() => undefined);
  },
};

export const tclearCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('tclear')
    .setDescription('Delete the last N messages in this channel (alias: Tclear 10)')
    .addIntegerOption((o) =>
      o.setName('amount').setDescription('Number of messages to delete (1–500)').setRequired(true).setMinValue(1).setMaxValue(500)
    ),
  requiredAction: 'AUTOMOD_MANAGE',
  async execute(interaction, { client }) {
    if (!interaction.guild || interaction.channel?.type !== ChannelType.GuildText) {
      await interaction.reply({ embeds: [EmbedFactory.error('Invalid Channel', 'Use this inside a standard text channel.')], ephemeral: true });
      return;
    }
    const amount = interaction.options.getInteger('amount', true);
    const ch = interaction.channel as TextChannel;
    await interaction.deferReply({ ephemeral: true });
    const { deleted, skippedOld } = await clearLastMessages(ch, amount);
    await interaction.editReply({
      embeds: [
        EmbedFactory.success(
          'Messages Cleared',
          `Deleted **${deleted}** message(s).` + (skippedOld > 0 ? ` (${skippedOld} older than 14 days skipped.)` : '')
        ),
      ],
    });
    await client.services.serverLogs
      .sendLog(interaction.guild, 'messageLogChannelId', EmbedFactory.warning('Messages Purged (/tclear)', `<@${interaction.user.id}> cleared **${deleted}** message(s) in <#${ch.id}>.`))
      .catch(() => undefined);
  },
};

export const tclearallCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('tclearall')
    .setDescription('Delete ALL messages in this channel (with confirmation; alias: Tclearall)'),
  requiredAction: 'AUTOMOD_MANAGE',
  async execute(interaction) {
    if (!interaction.guild || interaction.channel?.type !== ChannelType.GuildText) {
      await interaction.reply({ embeds: [EmbedFactory.error('Invalid Channel', 'Use this inside a standard text channel.')], ephemeral: true });
      return;
    }
    await interaction.reply({
      embeds: [
        EmbedFactory.error(
          'Confirm Clear All Messages',
          `This will wipe **ALL messages** in <#${interaction.channelId}> (preserves category, name, topic, and permissions).\n\nClick **Confirm Clear All** to proceed.`
        ),
      ],
      components: [buildClearAllConfirmRow(interaction.channelId, interaction.user.id)],
      ephemeral: true,
    });
  },
};
