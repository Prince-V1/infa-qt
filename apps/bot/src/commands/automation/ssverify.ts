import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export const ssverifyCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('ssverify')
    .setDescription('AI-assisted BGMI match screenshot verification and moderator review.')
    .addSubcommand((sub) =>
      sub
        .setName('submit')
        .setDescription('Submit a match result screenshot for AI extraction and validation.')
        .addStringOption((o) =>
          o
            .setName('context_type')
            .setDescription('Scrim or Tournament')
            .setRequired(true)
            .addChoices(
              { name: 'Tournament', value: 'TOURNAMENT' },
              { name: 'Scrim', value: 'SCRIM' }
            )
        )
        .addStringOption((o) => o.setName('context_id').setDescription('Scrim or Tournament ID').setRequired(true))
        .addAttachmentOption((o) => o.setName('screenshot').setDescription('Match scoreboard image').setRequired(true))
        .addStringOption((o) => o.setName('match_id').setDescription('Optional match ID'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('review')
        .setDescription('Approve or reject a submitted screenshot verification.')
        .addStringOption((o) => o.setName('verification_id').setDescription('Verification ID').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('decision')
            .setDescription('Approve or Reject')
            .setRequired(true)
            .addChoices({ name: 'Approve', value: 'APPROVED' }, { name: 'Reject', value: 'REJECTED' })
        )
        .addStringOption((o) => o.setName('notes').setDescription('Review notes'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('List recent screenshot verification reports.')
        .addStringOption((o) =>
          o
            .setName('status')
            .setDescription('Filter by status')
            .addChoices(
              { name: 'Pending Review', value: 'PENDING_REVIEW' },
              { name: 'Approved', value: 'APPROVED' },
              { name: 'Rejected', value: 'REJECTED' }
            )
        )
    ),

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'submit') {
      await interaction.deferReply({ ephemeral: false });
      const attachment = interaction.options.getAttachment('screenshot', true);
      if (attachment.contentType && !attachment.contentType.startsWith('image/')) {
        await interaction.editReply({
          embeds: [EmbedFactory.error('Invalid Attachment', 'Please upload a valid PNG/JPG/WEBP screenshot.')],
        });
        return;
      }

      let imageBuffer: Buffer | undefined;
      try {
        const res = await fetch(attachment.url);
        if (res.ok) {
          imageBuffer = Buffer.from(await res.arrayBuffer());
        }
      } catch {
        // Proceed with URL-based verification if download skipped
      }

      const result = await ctx.client.services.ssverify.submitVerification({
        guildId,
        contextType: interaction.options.getString('context_type', true) as 'SCRIM' | 'TOURNAMENT',
        contextId: interaction.options.getString('context_id', true),
        matchId: interaction.options.getString('match_id') ?? undefined,
        submittedBy: interaction.user.id,
        imageUrl: attachment.url,
        imageBuffer,
      });

      const rowPreview =
        result.rows.length > 0
          ? result.rows
              .slice(0, 12)
              .map(
                (r) =>
                  `• \`#${r.placement ?? '?'}\` **${r.matchedTeamName ?? r.rawTeamName}** (${r.finishes ?? '?'} fin) — OCR ${r.rowConfidence}%${r.matchedTeamName ? '' : ' [UNMATCHED]'}`
              )
              .join('\n')
          : '*No readable rows extracted.*';

      const anomalyPreview =
        result.anomalies.length > 0
          ? result.anomalies.map((a) => `• **[${a.severity}]** ${a.message}`).join('\n').slice(0, 1000)
          : 'None detected.';

      const embed = EmbedFactory.create({
        title: 'Screenshot Verification Report',
        description: `Verification ID: \`${result.verification.id}\`\nStatus: **PENDING_REVIEW** (AI never auto-approves results)`,
        tone: result.requiresManualReview ? 'warning' : 'brand',
        thumbnailUrl: attachment.url,
      }).addFields(
        { name: 'AI Confidence', value: `\`${result.verification.confidenceScore}%\``, inline: true },
        { name: 'Provider', value: `\`${result.verification.provider}\``, inline: true },
        { name: 'Submitted By', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Extracted Scoreboard', value: rowPreview.slice(0, 1024) },
        { name: 'Flags & Anomalies', value: anomalyPreview }
      );

      const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`ssverify:approve:${result.verification.id}`)
          .setLabel('Approve Result')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`ssverify:reject:${result.verification.id}`)
          .setLabel('Reject Result')
          .setStyle(ButtonStyle.Danger)
      );

      await interaction.editReply({ embeds: [embed], components: [actionRow] });
      return;
    }

    if (sub === 'review') {
      await ctx.client.services.permissions.assertCanPerform(
        {
          guildId,
          userId: interaction.user.id,
          roleIds: getRoles(interaction),
          isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
          discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
        },
        'SS_VERIFY_REVIEW'
      );

      const decision = interaction.options.getString('decision', true) as 'APPROVED' | 'REJECTED';
      const updated = await ctx.client.services.ssverify.reviewVerification({
        guildId,
        verificationId: interaction.options.getString('verification_id', true),
        decision,
        reviewerId: interaction.user.id,
        notes: interaction.options.getString('notes') ?? undefined,
      });

      await interaction.reply({
        embeds: [
          decision === 'APPROVED'
            ? EmbedFactory.success('Verification Approved', `Report \`${updated.id}\` marked **APPROVED**.`)
            : EmbedFactory.warning('Verification Rejected', `Report \`${updated.id}\` marked **REJECTED**.`),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'list') {
      const status = interaction.options.getString('status') as
        | 'PENDING_REVIEW'
        | 'APPROVED'
        | 'REJECTED'
        | null;
      const list = await ctx.client.services.ssverify.listVerifications(guildId, status ?? undefined);
      const lines =
        list.length > 0
          ? list.map(
              (v) =>
                `• \`${v.id}\` — **${v.status}** • Confidence \`${v.confidenceScore}%\` • <@${v.submittedBy}>`
            )
          : ['No screenshot verifications found.'];
      await interaction.reply({
        embeds: [EmbedFactory.info('Screenshot Verification Queue', lines.join('\n'))],
        ephemeral: true,
      });
    }
  },
};
