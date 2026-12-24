import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

let cachedDbMs: number | null = null;
let cachedDbAt = 0;

export const pingCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check INFA QT gateway latency, uptime, and database health.'),
  async execute(interaction, ctx) {
    const start = Date.now();
    const wsPing = Math.max(0, Math.round(interaction.client.ws.ping));
    const dbFresh = Date.now() - cachedDbAt < 30_000 && cachedDbMs !== null;

    // Reply instantly without blocking on a remote database roundtrip
    const embed = EmbedFactory.info('INFA QT System Status').addFields(
      { name: 'Gateway Latency', value: `\`${wsPing} ms\``, inline: true },
      { name: 'Database RTT', value: dbFresh ? `\`${cachedDbMs} ms\`` : '`Checking...`', inline: true },
      { name: 'Uptime', value: `\`${Math.floor(process.uptime())}s\``, inline: true }
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });

    // Refresh DB latency measurement in the background
    if (!dbFresh) {
      const dbStart = Date.now();
      ctx.client.services.db.$queryRaw`SELECT 1`
        .then(async () => {
          cachedDbMs = Date.now() - dbStart;
          cachedDbAt = Date.now();
          const replyMs = Date.now() - start;
          const updated = EmbedFactory.info('INFA QT System Status').addFields(
            { name: 'Gateway Latency', value: `\`${wsPing} ms\``, inline: true },
            { name: 'Database RTT', value: `\`${cachedDbMs} ms\``, inline: true },
            { name: 'Reply Speed', value: `\`${replyMs} ms\``, inline: true },
            { name: 'Uptime', value: `\`${Math.floor(process.uptime())}s\``, inline: true }
          );
          await interaction.editReply({ embeds: [updated] }).catch(() => undefined);
        })
        .catch(() => undefined);
    }
  },
};
