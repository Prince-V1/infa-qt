import {
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory, type EmbedTone } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export const embedCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('embed')
    .setDescription('Publish a clean INFA QT announcement embed to any channel.')
    .addChannelOption((o) =>
      o.setName('channel').setDescription('Target text channel').addChannelTypes(ChannelType.GuildText).setRequired(true)
    )
    .addStringOption((o) => o.setName('title').setDescription('Announcement title').setRequired(true))
    .addStringOption((o) => o.setName('description').setDescription('Announcement body').setRequired(true))
    .addStringOption((o) =>
      o
        .setName('tone')
        .setDescription('Accent tone')
        .addChoices(
          { name: 'INFA Orange', value: 'brand' },
          { name: 'Success Green', value: 'success' },
          { name: 'Warning Amber', value: 'warning' },
          { name: 'Alert Red', value: 'danger' },
          { name: 'Obsidian Neutral', value: 'neutral' }
        )
    )
    .addStringOption((o) => o.setName('footer').setDescription('Optional custom footer suffix'))
    .addRoleOption((o) => o.setName('ping_role').setDescription('Optional role to mention')),

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    await ctx.client.services.permissions.assertCanPerform(
      {
        guildId,
        userId: interaction.user.id,
        roleIds: getRoles(interaction),
        isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
        discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
      },
      'SCRIM_MANAGE'
    );

    const channel = interaction.options.getChannel('channel', true) as TextChannel;
    const tone = (interaction.options.getString('tone') ?? 'brand') as EmbedTone;
    const pingRole = interaction.options.getRole('ping_role');

    const embed = EmbedFactory.create({
      title: interaction.options.getString('title', true),
      description: interaction.options.getString('description', true),
      tone,
      footerSuffix: interaction.options.getString('footer') ?? undefined,
    });

    await channel.send({
      content: pingRole ? `<@&${pingRole.id}>` : undefined,
      embeds: [embed],
    });

    await ctx.client.services.audit.log({
      guildId,
      actorId: interaction.user.id,
      action: 'ANNOUNCEMENT_EMBED_SENT',
      module: 'settings',
      targetId: channel.id,
    });

    await interaction.reply({
      embeds: [EmbedFactory.success('Embed Published', `Announcement sent to <#${channel.id}>.`)],
      ephemeral: true,
    });
  },
};
