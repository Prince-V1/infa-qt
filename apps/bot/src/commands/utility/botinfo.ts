import { SlashCommandBuilder, version as discordJsVersion } from 'discord.js';
import { BRAND } from '@infa-qt/shared';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function formatUptime(secondsTotal: number): string {
  const secs = Math.floor(secondsTotal);
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return `${d}d ${h}h ${m}m ${s}s`;
}

export const botinfoCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('botinfo')
    .setDescription('View INFA QT platform specifications, runtime health, and free-access policy.'),
  async execute(interaction, ctx) {
    const start = Date.now();
    let dbOk = true;
    try {
      await ctx.client.services.db.$queryRaw`SELECT 1`;
    } catch {
      dbOk = false;
    }
    const dbRtt = Date.now() - start;
    const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

    const embed = EmbedFactory.create({
      title: `${BRAND.NAME} — Platform Information`,
      description: `${BRAND.TAGLINE}. Every scrim, tournament, OCR, points table, IDP, and dashboard feature is **100% Free**.`,
      thumbnailUrl: interaction.client.user.displayAvatarURL({ size: 256 }),
    }).addFields(
      { name: 'Version', value: `\`v${BRAND.VERSION}\``, inline: true },
      { name: 'Primary Game', value: `\`${BRAND.PRIMARY_GAME}\``, inline: true },
      { name: 'License / Cost', value: '`100% Free (No Paywalls)`', inline: true },
      { name: 'Servers', value: `\`${interaction.client.guilds.cache.size}\``, inline: true },
      { name: 'Slash Commands', value: `\`${ctx.client.commands.size}\``, inline: true },
      { name: 'Database', value: dbOk ? `\`Healthy (${dbRtt}ms)\`` : '`Unreachable`', inline: true },
      { name: 'Uptime', value: `\`${formatUptime(process.uptime())}\``, inline: true },
      { name: 'Memory (RSS)', value: `\`${rssMb} MB\``, inline: true },
      { name: 'Runtime', value: `Node \`${process.version}\` • discord.js \`v${discordJsVersion}\``, inline: true }
    );

    await interaction.reply({ embeds: [embed] });
  },
};
