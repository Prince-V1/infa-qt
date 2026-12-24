import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import type { ReportStatus } from '@infa-qt/db';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

async function assertMod(interaction: ChatInputCommandInteraction, ctx: CommandContext) {
  await ctx.client.services.permissions.assertCanPerform(
    {
      guildId: interaction.guildId!,
      userId: interaction.user.id,
      roleIds: getRoles(interaction),
      isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
      discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
    },
    'REPORT_MODERATE'
  );
}

export const reportCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('report')
    .setDescription('Confidential player and team esports report management.')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Submit a player or team rule-violation report with evidence.')
        .addStringOption((o) =>
          o
            .setName('target_type')
            .setDescription('Report subject type')
            .setRequired(true)
            .addChoices(
              { name: 'Player', value: 'PLAYER' },
              { name: 'Team', value: 'TEAM' }
            )
        )
        .addStringOption((o) =>
          o.setName('target').setDescription('Player IGN/ID or Team Name').setRequired(true)
        )
        .addStringOption((o) =>
          o.setName('reason').setDescription('Detailed description of violation').setRequired(true)
        )
        .addAttachmentOption((o) => o.setName('evidence').setDescription('Optional screenshot/clip evidence'))
        .addStringOption((o) => o.setName('evidence_url').setDescription('Optional evidence URL'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('List server reports (Staff only).')
        .addStringOption((o) =>
          o
            .setName('status')
            .setDescription('Filter by status')
            .addChoices(
              { name: 'Open', value: 'OPEN' },
              { name: 'Investigating', value: 'INVESTIGATING' },
              { name: 'Resolved', value: 'RESOLVED' },
              { name: 'Dismissed', value: 'DISMISSED' }
            )
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription('Inspect full report details and evidence (Staff only).')
        .addStringOption((o) => o.setName('report_id').setDescription('Report ID or Code (e.g. RPT-123456)').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('resolve')
        .setDescription('Update investigation status or resolve a report (Staff only).')
        .addStringOption((o) => o.setName('report_id').setDescription('Report ID or Code').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('decision')
            .setDescription('New status')
            .setRequired(true)
            .addChoices(
              { name: 'Investigating', value: 'INVESTIGATING' },
              { name: 'Resolved', value: 'RESOLVED' },
              { name: 'Dismissed', value: 'DISMISSED' }
            )
        )
        .addStringOption((o) => o.setName('note').setDescription('Investigation/resolution note').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub.setName('stats').setDescription('View server report moderation statistics (Staff only).')
    )
    .addSubcommand((sub) =>
      sub
        .setName('history')
        .setDescription('View investigation audit timeline for a specific report (Staff only).')
        .addStringOption((o) => o.setName('report_id').setDescription('Report ID or Code').setRequired(true))
    ),

  async execute(interaction, ctx) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'create') {
      const targetType = interaction.options.getString('target_type', true) as 'PLAYER' | 'TEAM';
      const targetRef = interaction.options.getString('target', true);
      const reason = interaction.options.getString('reason', true);
      const attachment = interaction.options.getAttachment('evidence');
      const urlOption = interaction.options.getString('evidence_url');

      const evidenceUrls: string[] = [];
      if (attachment?.url) evidenceUrls.push(attachment.url);
      if (urlOption) evidenceUrls.push(urlOption);

      const report = await ctx.client.services.reports.createReport({
        guildId,
        reporterId: interaction.user.id,
        targetType,
        targetRef,
        reason,
        evidenceUrls,
      });

      const settings = await ctx.client.services.db.guildSettings.findUnique({ where: { guildId } });
      let privateChannel: TextChannel | null = null;

      if (settings?.reportCategoryId && interaction.guild) {
        const cat =
          interaction.guild.channels.cache.get(settings.reportCategoryId) ??
          (await interaction.guild.channels.fetch(settings.reportCategoryId).catch(() => null));
        if (cat && cat.type === ChannelType.GuildCategory) {
          const me =
            interaction.guild.members.me ?? (await interaction.guild.members.fetchMe().catch(() => null));
          const staffRoleIds = Array.from(
            new Set([
              ...(settings.adminRoleIds ?? []),
              ...(settings.managerRoleIds ?? []),
              ...(settings.moderatorRoleIds ?? []),
            ])
          ).filter((id) => interaction.guild!.roles.cache.has(id));

          const chName = `report-${report.reportCode.toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 90);
          privateChannel = (await interaction.guild.channels
            .create({
              name: chName,
              type: ChannelType.GuildText,
              parent: cat.id,
              topic: `Private report ${report.reportCode} by ${interaction.user.id}`,
              permissionOverwrites: [
                { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
                {
                  id: interaction.user.id,
                  allow: [
                    PermissionFlagsBits.ViewChannel,
                    PermissionFlagsBits.SendMessages,
                    PermissionFlagsBits.AttachFiles,
                    PermissionFlagsBits.ReadMessageHistory,
                  ],
                },
                ...(me
                  ? [
                      {
                        id: me.id,
                        allow: [
                          PermissionFlagsBits.ViewChannel,
                          PermissionFlagsBits.SendMessages,
                          PermissionFlagsBits.EmbedLinks,
                          PermissionFlagsBits.AttachFiles,
                          PermissionFlagsBits.ManageChannels,
                          PermissionFlagsBits.ReadMessageHistory,
                        ],
                      },
                    ]
                  : []),
                ...staffRoleIds.map((rid) => ({
                  id: rid,
                  allow: [
                    PermissionFlagsBits.ViewChannel,
                    PermissionFlagsBits.SendMessages,
                    PermissionFlagsBits.AttachFiles,
                    PermissionFlagsBits.ReadMessageHistory,
                  ],
                })),
              ],
              reason: `Private report channel for ${report.reportCode} by ${interaction.user.id}`,
            })
            .catch(() => null)) as TextChannel | null;

          if (privateChannel) {
            const reportEmbed = EmbedFactory.warning(
              `Private Report — ${report.reportCode}`,
              `**Target:** [${report.targetType}] ${report.targetRef}\n**Reason:** ${report.reason}`
            ).addFields(
              { name: 'Reporter', value: `<@${report.reporterId}>`, inline: true },
              { name: 'Report ID', value: `\`${report.id}\``, inline: true },
              {
                name: 'Evidence',
                value: evidenceUrls.length > 0 ? evidenceUrls.join('\n') : 'None attached',
                inline: false,
              }
            );
            const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder()
                .setCustomId(`report:close:${report.id}:${report.reporterId}`)
                .setLabel('Close Report')
                .setStyle(ButtonStyle.Secondary),
              new ButtonBuilder()
                .setCustomId(`report:delete:${report.id}`)
                .setLabel('Delete Channel')
                .setStyle(ButtonStyle.Danger)
            );
            const mentions = [`<@${report.reporterId}>`, ...staffRoleIds.map((id) => `<@&${id}>`)].join(' ');
            await privateChannel
              .send({ content: mentions, embeds: [reportEmbed], components: [row] })
              .catch(() => undefined);
          }
        }
      }

      if (settings?.reportChannelId) {
        const ch = await ctx.client.channels.fetch(settings.reportChannelId).catch(() => null);
        if (ch?.isTextBased() && 'send' in ch) {
          const staffEmbed = EmbedFactory.warning(
            `New Report — ${report.reportCode}`,
            `**Target:** [${report.targetType}] ${report.targetRef}\n**Reason:** ${report.reason}` +
              (privateChannel ? `\n**Channel:** <#${privateChannel.id}>` : '')
          ).addFields(
            { name: 'Reporter', value: `<@${report.reporterId}>`, inline: true },
            { name: 'Evidence', value: evidenceUrls.length > 0 ? evidenceUrls.join('\n') : 'None attached', inline: false }
          );
          await (ch as TextChannel).send({ embeds: [staffEmbed] }).catch(() => undefined);
        }
      }

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Report Submitted',
            `Your confidential report has been logged under code \`${report.reportCode}\` (\`${report.id}\`).` +
              (privateChannel
                ? `\nA private channel has been opened for you and staff: <#${privateChannel.id}>.`
                : ' Authorised moderators will review it shortly.')
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    // All remaining subcommands are restricted to authorised staff
    await assertMod(interaction, ctx);

    if (sub === 'list') {
      const status = (interaction.options.getString('status') ?? undefined) as ReportStatus | undefined;
      const items = await ctx.client.services.reports.listReports(guildId, status);
      const lines =
        items.length > 0
          ? items.map(
              (r) =>
                `• \`${r.reportCode}\` [${r.status}] **${r.targetType}**: ${r.targetRef} — <@${r.reporterId}>`
            )
          : ['No reports found matching this filter.'];

      await interaction.reply({
        embeds: [EmbedFactory.info('Server Reports', lines.join('\n'))],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'view') {
      const idOrCode = interaction.options.getString('report_id', true);
      const r = await ctx.client.services.reports.getReport(guildId, idOrCode);
      const embed = EmbedFactory.info(`Report ${r.reportCode}`, r.reason).addFields(
        { name: 'Status', value: `\`${r.status}\``, inline: true },
        { name: 'Target', value: `[${r.targetType}] ${r.targetRef}`, inline: true },
        { name: 'Reporter', value: `<@${r.reporterId}>`, inline: true },
        {
          name: 'Assigned Mod',
          value: r.assignedModId ? `<@${r.assignedModId}>` : '`Unassigned`',
          inline: true,
        },
        {
          name: 'Evidence',
          value: r.evidenceUrls.length > 0 ? r.evidenceUrls.join('\n') : 'None',
          inline: false,
        }
      );
      if (r.resolutionNote) {
        embed.addFields({ name: 'Resolution Note', value: r.resolutionNote, inline: false });
      }
      await interaction.reply({ embeds: [embed], ephemeral: true });
      return;
    }

    if (sub === 'resolve') {
      const idOrCode = interaction.options.getString('report_id', true);
      const decision = interaction.options.getString('decision', true) as
        | 'INVESTIGATING'
        | 'RESOLVED'
        | 'DISMISSED';
      const note = interaction.options.getString('note', true);

      const updated = await ctx.client.services.reports.resolveReport({
        guildId,
        idOrCode,
        moderatorId: interaction.user.id,
        status: decision,
        resolutionNote: note,
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            `Report ${updated.reportCode} Updated`,
            `Status set to \`${updated.status}\`.\nNote: ${note}`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'stats') {
      const s = await ctx.client.services.reports.getStats(guildId);
      await interaction.reply({
        embeds: [
          EmbedFactory.info('Report Moderation Statistics').addFields(
            { name: 'Total', value: `\`${s.total}\``, inline: true },
            { name: 'Open', value: `\`${s.open}\``, inline: true },
            { name: 'Investigating', value: `\`${s.investigating}\``, inline: true },
            { name: 'Resolved', value: `\`${s.resolved}\``, inline: true },
            { name: 'Dismissed', value: `\`${s.dismissed}\``, inline: true }
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'history') {
      const idOrCode = interaction.options.getString('report_id', true);
      const r = await ctx.client.services.reports.getReport(guildId, idOrCode);
      const hist = Array.isArray(r.history)
        ? (r.history as Array<{ at: string; actorId: string; action: string; note?: string }>)
        : [];
      const body =
        hist.length > 0
          ? hist
              .map(
                (h) =>
                  `• \`${h.action}\` by <@${h.actorId}> (<t:${Math.floor(new Date(h.at).getTime() / 1000)}:R>)${h.note ? `\n  _${h.note}_` : ''}`
              )
              .join('\n')
          : 'No history recorded.';

      await interaction.reply({
        embeds: [EmbedFactory.info(`Investigation History — ${r.reportCode}`, body)],
        ephemeral: true,
      });
    }
  },
};
