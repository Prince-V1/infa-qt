import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const ssSetupCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('ss-setup')
    .setDescription('Create SS Verify role + category with how・to・verify, verify・here, and confirmed・teams'),
  requiredAction: 'SERVER_SETUP',

  async execute(interaction, { client }) {
    if (!interaction.guild) return;
    await interaction.deferReply({ ephemeral: true });
    try {
      const res = await client.services.ssChannelVerify.setup(interaction.guild, interaction.user.id);
      await interaction.editReply({
        embeds: [
          EmbedFactory.success(
            'SS Verification System Ready',
            `Role Created/Linked: <@&${res.roleId}>\n` +
              `Category: <#${res.categoryId}>\n\n` +
              `• Guide (locked): <#${res.howToVerifyChannelId}>\n` +
              `• Upload 4 SS here: <#${res.verifyHereChannelId}>\n` +
              `• Team confirmation (only <@&${res.roleId}>): <#${res.confirmedTeamsChannelId}>\n\n` +
              `Users get <@&${res.roleId}> automatically after **4 unique screenshots**, then write their team name in <#${res.confirmedTeamsChannelId}> to receive ✅.`
          ),
        ],
      });
    } catch (err) {
      await interaction.editReply({
        embeds: [EmbedFactory.error('SS Setup Failed', err instanceof Error ? err.message : 'Failed to set up SS verification.')],
      });
    }
  },
};
