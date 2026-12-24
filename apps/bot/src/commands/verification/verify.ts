import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const verifyCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('verify')
    .setDescription('Submit a follow/subscription verification screenshot')
    .addStringOption((o) => o.setName('campaign_id').setDescription('Verification campaign ID').setRequired(true))
    .addAttachmentOption((o) => o.setName('screenshot').setDescription('Screenshot image (PNG/JPG/WEBP)').setRequired(true)),
  requiredAction: 'SS_VERIFY_SUBMIT',

  async execute(interaction, { client }) {
    if (!interaction.guildId || !interaction.guild) return;
    const campaignId = interaction.options.getString('campaign_id', true);
    const attachment = interaction.options.getAttachment('screenshot', true);

    if (!attachment.contentType?.startsWith('image/')) {
      await interaction.reply({ embeds: [EmbedFactory.error('Invalid File', 'Please upload an image file (PNG, JPG, or WEBP).')], ephemeral: true });
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    const resp = await fetch(attachment.url);
    if (!resp.ok) {
      await interaction.editReply({ embeds: [EmbedFactory.error('Download Failed', 'Could not download screenshot from Discord.')] });
      return;
    }
    const buf = Buffer.from(await resp.arrayBuffer());

    const { submission, campaign, evaluation } = await client.services.socialVerify.submitScreenshot({
      guildId: interaction.guildId,
      campaignId,
      userId: interaction.user.id,
      imageUrl: attachment.url,
      imageBuffer: buf,
      contentType: attachment.contentType,
    });

    let roleMsg = '';
    if (evaluation.decision === 'APPROVED') {
      try {
        const member = await interaction.guild.members.fetch(interaction.user.id);
        await member.roles.add(campaign.rewardRoleId);
        await client.services.db.verificationSubmission.update({
          where: { id: submission.id },
          data: { roleAssigned: true },
        });
        roleMsg = `\nReward role <@&${campaign.rewardRoleId}> has been assigned.`;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Missing role permissions';
        await client.services.db.verificationSubmission.update({
          where: { id: submission.id },
          data: { roleAssigned: false, roleError: msg },
        });
        roleMsg = `\nApproved, but automatic role assignment failed (${msg}). Staff have been notified.`;
      }
    }

    const tone =
      evaluation.decision === 'APPROVED'
        ? 'success'
        : evaluation.decision === 'REJECTED'
          ? 'danger'
          : 'warning';

    const embed = EmbedFactory.create({
      title: `Verification: ${evaluation.decision.replace('_', ' ')}`,
      description: `${evaluation.reasons.join('\n')}${roleMsg}\n\nSubmission ID: \`${submission.id}\``,
      tone,
    });
    await interaction.editReply({ embeds: [embed] });
  },
};

export const verificationStatusCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('verification-status')
    .setDescription('Check your screenshot verification submissions'),

  async execute(interaction, { client }) {
    if (!interaction.guildId) return;
    const rows = await client.services.db.verificationSubmission.findMany({
      where: { guildId: interaction.guildId, userId: interaction.user.id },
      include: { campaign: true },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    if (rows.length === 0) {
      await interaction.reply({ embeds: [EmbedFactory.info('Verification Status', 'You have no verification submissions in this server yet.')], ephemeral: true });
      return;
    }

    const lines = rows.map(
      (r) => `\`${r.status}\` — **${r.campaign.name}** (${r.campaign.platform})${r.roleAssigned ? ' • Role Granted' : ''} • \`${r.id}\``
    );
    await interaction.reply({ embeds: [EmbedFactory.info('Your Verification Submissions', lines.join('\n'))], ephemeral: true });
  },
};

export const verificationSetupCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('verification-setup')
    .setDescription('Create or manage SS verification campaigns')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a verification campaign')
        .addStringOption((o) => o.setName('name').setDescription('Campaign name').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('platform')
            .setDescription('Target platform')
            .setRequired(true)
            .addChoices(
              { name: 'Instagram Follow', value: 'INSTAGRAM' },
              { name: 'YouTube Subscribe', value: 'YOUTUBE' },
              { name: 'Custom Screenshot', value: 'CUSTOM' }
            )
        )
        .addStringOption((o) => o.setName('target').setDescription('Target account / handle').setRequired(true))
        .addRoleOption((o) => o.setName('reward_role').setDescription('Role granted upon approval').setRequired(true))
        .addStringOption((o) => o.setName('requirements').setDescription('Optional custom requirements'))
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List all verification campaigns')),
  requiredAction: 'SS_VERIFY_SETUP',

  async execute(interaction, { client }) {
    if (!interaction.guildId) return;
    const sub = interaction.options.getSubcommand();
    if (sub === 'create') {
      const campaign = await client.services.socialVerify.createCampaign(interaction.guildId, interaction.user.id, {
        name: interaction.options.getString('name', true),
        platform: interaction.options.getString('platform', true),
        targetAccount: interaction.options.getString('target', true),
        rewardRoleId: interaction.options.getRole('reward_role', true).id,
        requirements: interaction.options.getString('requirements') ?? undefined,
        channelId: interaction.channelId,
      });
      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Verification Campaign Created',
            `**${campaign.name}** (${campaign.platform})\nTarget: \`${campaign.targetAccount}\`\nReward Role: <@&${campaign.rewardRoleId}>\nCampaign ID: \`${campaign.id}\``
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const list = await client.services.socialVerify.listCampaigns(interaction.guildId);
    const body =
      list.length === 0
        ? 'No verification campaigns created yet.'
        : list
            .map(
              (c) => `\`${c.id}\` — **${c.name}** (${c.platform} • ${c.targetAccount}) → <@&${c.rewardRoleId}> [${c.active ? 'ACTIVE' : 'PAUSED'}]`
            )
            .join('\n');
    await interaction.reply({ embeds: [EmbedFactory.info('Verification Campaigns', body)], ephemeral: true });
  },
};
