import {
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from 'discord.js';
import type { ModuleKey } from '@infa-qt/shared';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export const logsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('logs')
    .setDescription('Configure server log channels and inspect recent INFA QT activity logs.')
    .addSubcommand((sub) =>
      sub
        .setName('configure')
        .setDescription('Bind Discord channels for moderation, scrim, IDP, or report logs.')
        .addChannelOption((o) =>
          o.setName('mod_log').setDescription('Moderation & AutoMod log channel').addChannelTypes(ChannelType.GuildText)
        )
        .addChannelOption((o) =>
          o.setName('scrim_log').setDescription('Scrim & slotlist log channel').addChannelTypes(ChannelType.GuildText)
        )
        .addChannelOption((o) =>
          o.setName('idp_log').setDescription('Staff IDP audit log channel (no passwords)').addChannelTypes(ChannelType.GuildText)
        )
        .addChannelOption((o) =>
          o.setName('report_channel').setDescription('Staff channel for player/team reports').addChannelTypes(ChannelType.GuildText)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('recent')
        .setDescription('View recent server audit and activity logs.')
        .addStringOption((o) =>
          o
            .setName('module')
            .setDescription('Optional module filter')
            .addChoices(
              { name: 'Scrims', value: 'scrims' },
              { name: 'Tournaments', value: 'tournaments' },
              { name: 'Reports', value: 'reports' },
              { name: 'Moderation', value: 'moderation' },
              { name: 'Settings', value: 'settings' },
              { name: 'IDP', value: 'idp' }
            )
        )
        .addIntegerOption((o) =>
          o.setName('limit').setDescription('Number of log entries (1-20)').setMinValue(1).setMaxValue(20)
        )
    ),

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    await ctx.client.services.permissions.assertCanPerform(
      {
        guildId,
        userId: interaction.user.id,
        roleIds: getRoles(interaction),
        isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
        discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
      },
      'SERVER_SETUP'
    );

    if (sub === 'configure') {
      const modLog = interaction.options.getChannel('mod_log');
      const scrimLog = interaction.options.getChannel('scrim_log');
      const idpLog = interaction.options.getChannel('idp_log');
      const reportCh = interaction.options.getChannel('report_channel');

      const updated = await ctx.client.services.db.guildSettings.upsert({
        where: { guildId },
        create: {
          guildId,
          modLogChannelId: modLog?.id,
          scrimLogChannelId: scrimLog?.id,
          idpLogChannelId: idpLog?.id,
          reportChannelId: reportCh?.id,
        },
        update: {
          ...(modLog ? { modLogChannelId: modLog.id } : {}),
          ...(scrimLog ? { scrimLogChannelId: scrimLog.id } : {}),
          ...(idpLog ? { idpLogChannelId: idpLog.id } : {}),
          ...(reportCh ? { reportChannelId: reportCh.id } : {}),
        },
      });

      await ctx.client.services.audit.log({
        guildId,
        actorId: interaction.user.id,
        action: 'LOG_CHANNELS_UPDATED',
        module: 'settings',
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success('Log Channels Updated').addFields(
            { name: 'Mod Log', value: updated.modLogChannelId ? `<#${updated.modLogChannelId}>` : '`Not set`', inline: true },
            { name: 'Scrim Log', value: updated.scrimLogChannelId ? `<#${updated.scrimLogChannelId}>` : '`Not set`', inline: true },
            { name: 'IDP Log', value: updated.idpLogChannelId ? `<#${updated.idpLogChannelId}>` : '`Not set`', inline: true },
            { name: 'Reports', value: updated.reportChannelId ? `<#${updated.reportChannelId}>` : '`Not set`', inline: true }
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const moduleFilter = interaction.options.getString('module') as ModuleKey | null;
    const limit = interaction.options.getInteger('limit') ?? 10;

    const logs = await ctx.client.services.db.auditLog.findMany({
      where: {
        guildId,
        ...(moduleFilter ? { module: moduleFilter } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    const lines =
      logs.length > 0
        ? logs.map(
            (l) =>
              `• \`${l.action}\` [${l.module}] by <@${l.actorId}> (<t:${Math.floor(l.createdAt.getTime() / 1000)}:R>)`
          )
        : ['No activity logs recorded yet.'];

    await interaction.reply({
      embeds: [EmbedFactory.info('Server Activity Logs', lines.join('\n'))],
      ephemeral: true,
    });
  },
};
