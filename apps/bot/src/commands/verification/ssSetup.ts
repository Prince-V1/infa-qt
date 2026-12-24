import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import {
  formatTargetsList,
  parseTargetInput,
  type SsVerifyTarget,
} from '../../services/SsChannelVerifyService.js';

export const ssSetupCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('ss-setup')
    .setDescription('Set up @SS Verify + 3 channels with strict OCR Instagram/YouTube verification')
    .addStringOption((o) =>
      o
        .setName('target1')
        .setDescription('Account 1 handle (e.g. infaw_esports, or yt:ChannelName for YouTube)')
        .setRequired(false)
    )
    .addStringOption((o) =>
      o
        .setName('target2')
        .setDescription('Account 2 handle (optional, prefix yt: for YouTube)')
        .setRequired(false)
    )
    .addStringOption((o) =>
      o
        .setName('target3')
        .setDescription('Account 3 handle (optional, prefix yt: for YouTube)')
        .setRequired(false)
    )
    .addStringOption((o) =>
      o
        .setName('target4')
        .setDescription('Account 4 handle (optional, prefix yt: for YouTube)')
        .setRequired(false)
    ),
  requiredAction: 'SERVER_SETUP',

  async execute(interaction, { client }) {
    if (!interaction.guild) return;
    await interaction.deferReply({ ephemeral: true });
    try {
      const parsedTargets: SsVerifyTarget[] = [];
      for (const optName of ['target1', 'target2', 'target3', 'target4']) {
        const raw = interaction.options.getString(optName);
        if (!raw) continue;
        const parsed = parseTargetInput(raw);
        if (!parsed) {
          await interaction.editReply({
            embeds: [
              EmbedFactory.error(
                'Invalid Account Handle',
                `Could not parse \`${raw}\`. Use an Instagram username like \`infaw_esports\` or \`yt:ChannelName\` for YouTube.`
              ),
            ],
          });
          return;
        }
        parsedTargets.push(parsed);
      }

      const res = await client.services.ssChannelVerify.setup(
        interaction.guild,
        interaction.user.id,
        parsedTargets.length > 0 ? parsedTargets : undefined
      );

      const aiStatus =
        client.env.GEMINI_API_KEY || client.env.AI_VISION_API_KEY || client.env.OPENAI_API_KEY
          ? 'Local OCR + AI Vision'
          : 'Local OCR (free, no AI key required)';

      await interaction.editReply({
        embeds: [
          EmbedFactory.success(
            'SS Verification System Ready',
            `Role: <@&${res.roleId}>\n` +
              `Category: <#${res.categoryId}>\n` +
              `Engine: **${aiStatus}**\n\n` +
              `• Guide (locked): <#${res.howToVerifyChannelId}>\n` +
              `• Upload SS here: <#${res.verifyHereChannelId}>\n` +
              `• Team confirmation (only <@&${res.roleId}>): <#${res.confirmedTeamsChannelId}>\n\n` +
              `**Required Accounts (${res.targets.length}):**\n${formatTargetsList(res.targets)}` +
              (res.targets.length === 0
                ? `\n\nRe-run \`/ss-setup target1:handle1 target2:handle2 ...\` to activate strict checking.`
                : `\n\nWrong accounts, unfollowed pages, and duplicates are automatically rejected.`)
          ),
        ],
      });
    } catch (err) {
      await interaction.editReply({
        embeds: [
          EmbedFactory.error(
            'SS Setup Failed',
            err instanceof Error ? err.message : 'Failed to set up SS verification.'
          ),
        ],
      });
    }
  },
};
