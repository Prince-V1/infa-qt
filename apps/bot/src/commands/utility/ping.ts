import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const pingCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check INFA QT gateway latency, uptime, and database health.'),
  async execute(interaction, ctx) {
    const start = Date.now();
    await ctx.client.services.db.$queryRaw`SELECT 1`;
    const dbMs = Date.now() - start;
    const wsPing = Math.max(0, Math.round(interaction.client.ws.ping));

    const embed = EmbedFactory.info('INFA QT System Status')
      .addFields(
        { name: 'Gateway Latency', value: `\`${wsPing} ms\``, inline: true },
        { name: 'Database RTT', value: `\`${dbMs} ms\``, inline: true },
        {
          name: 'Uptime',
          value: `\`${Math.floor(process.uptime())}s\``,
          inline: true,
        }
      );

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};
