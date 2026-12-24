import { ChannelType, SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const serverinfoCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('serverinfo')
    .setDescription('View Discord server overview and INFA QT configuration status.'),
  async execute(interaction, ctx) {
    const guild = interaction.guild!;
    const [guildRow, settings] = await Promise.all([
      ctx.client.services.db.guild.findUnique({ where: { id: guild.id } }),
      ctx.client.services.db.guildSettings.findUnique({ where: { guildId: guild.id } }),
    ]);

    const textChannels = guild.channels.cache.filter(
      (c) => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement
    ).size;
    const voiceChannels = guild.channels.cache.filter(
      (c) => c.type === ChannelType.GuildVoice
    ).size;

    const embed = EmbedFactory.create({
      title: `Server Info — ${guild.name}`,
      description: `Server ID: \`${guild.id}\``,
      thumbnailUrl: guild.iconURL({ size: 256 }) ?? undefined,
    }).addFields(
      { name: 'Owner', value: `<@${guild.ownerId}>`, inline: true },
      { name: 'Members', value: `\`${guild.memberCount}\``, inline: true },
      {
        name: 'Created',
        value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:D>`,
        inline: true,
      },
      { name: 'Channels', value: `Text: \`${textChannels}\` • Voice: \`${voiceChannels}\``, inline: true },
      { name: 'Roles', value: `\`${guild.roles.cache.size}\``, inline: true },
      { name: 'Boost Level', value: `Tier \`${guild.premiumTier}\` (${guild.premiumSubscriptionCount ?? 0} boosts)`, inline: true },
      { name: 'INFA QT Timezone', value: `\`${guildRow?.timezone ?? 'Asia/Kolkata'}\``, inline: true },
      {
        name: 'Manager Roles',
        value: `\`${settings?.managerRoleIds.length ?? 0}\` configured`,
        inline: true,
      },
      {
        name: 'AutoMod',
        value: settings?.automodEnabled ? '`Enabled`' : '`Disabled`',
        inline: true,
      }
    );

    await interaction.reply({ embeds: [embed] });
  },
};
