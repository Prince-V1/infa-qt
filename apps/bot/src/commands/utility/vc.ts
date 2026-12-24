import { ChannelType, SlashCommandBuilder, type GuildMember, type VoiceBasedChannel } from 'discord.js';
import { PERMISSION_DENIED_MESSAGE } from '@infa-qt/shared';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const vcCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('vc')
    .setDescription('Command INFA QT to join and stay in a voice channel 24/7')
    .addSubcommand((sub) =>
      sub
        .setName('join')
        .setDescription('Join your current VC (or selected channel) and stay until told to leave')
        .addChannelOption((o) =>
          o
            .setName('channel')
            .setDescription('Optional voice channel')
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        )
    )
    .addSubcommand((sub) => sub.setName('leave').setDescription('Disconnect INFA QT from the voice channel'))
    .addSubcommand((sub) => sub.setName('status').setDescription('Check which VC INFA QT is staying in')),

  async execute(interaction, { client }) {
    if (!interaction.guild || !interaction.guildId) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'status') {
      const chId = client.services.voiceStay.getActiveChannelId(interaction.guildId);
      await interaction.reply({
        embeds: [
          EmbedFactory.info('Voice Stay Status', chId ? `Currently staying in <#${chId}>.` : 'Not connected to any voice channel.'),
        ],
        ephemeral: true,
      });
      return;
    }

    const member = interaction.member as GuildMember | null;
    const allowed = await client.services.userModPerms.hasPermission(
      interaction.guild,
      interaction.user.id,
      'VC_CONTROL',
      member,
      interaction.memberPermissions?.bitfield
    );
    if (!allowed) {
      await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', PERMISSION_DENIED_MESSAGE)], ephemeral: true });
      return;
    }

    if (sub === 'leave') {
      await client.services.voiceStay.leave(interaction.guildId);
      await interaction.reply({ embeds: [EmbedFactory.warning('Left Voice Channel', 'Disconnected and stopped 24/7 VC stay.')] });
      return;
    }

    const optCh = interaction.options.getChannel('channel') as VoiceBasedChannel | null;
    const targetCh = optCh ?? member?.voice.channel ?? null;
    if (!targetCh) {
      await interaction.reply({
        embeds: [EmbedFactory.error('No Voice Channel', 'Join a voice channel first or select one in the `channel` option.')],
        ephemeral: true,
      });
      return;
    }

    await client.services.voiceStay.joinAndStay(interaction.guild, targetCh);
    await interaction.reply({
      embeds: [
        EmbedFactory.success(
          'Joined Voice Channel',
          `Staying in <#${targetCh.id}> until commanded to leave (\`Tleavevc\` or \`/vc leave\`).`
        ),
      ],
    });
  },
};
