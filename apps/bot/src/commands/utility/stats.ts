import { SlashCommandBuilder } from 'discord.js';
import type { PrismaClient } from '@infa-qt/db';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export interface GuildEsportsStats {
  totalScrims: number;
  openScrims: number;
  scrimRegistrations: number;
  totalTournaments: number;
  registeredTeams: number;
  openReports: number;
  globalGuilds: number;
}

export async function fetchGuildEsportsStats(
  db: PrismaClient,
  guildId: string
): Promise<GuildEsportsStats> {
  const [
    totalScrims,
    openScrims,
    scrimRegistrations,
    totalTournaments,
    registeredTeams,
    openReports,
    globalGuilds,
  ] = await Promise.all([
    db.scrim.count({ where: { guildId } }),
    db.scrim.count({ where: { guildId, status: 'OPEN' } }),
    db.scrimRegistration.count({ where: { guildId, status: 'CONFIRMED' } }),
    db.tournament.count({ where: { guildId } }),
    db.team.count({ where: { guildId } }),
    db.report.count({ where: { guildId, status: { in: ['OPEN', 'INVESTIGATING'] } } }),
    db.guild.count({ where: { active: true } }),
  ]);

  return {
    totalScrims,
    openScrims,
    scrimRegistrations,
    totalTournaments,
    registeredTeams,
    openReports,
    globalGuilds,
  };
}

export const statsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('stats')
    .setDescription('View live INFA QT esports operations statistics for this server.'),
  async execute(interaction, ctx) {
    const guildId = interaction.guildId!;
    const stats = await fetchGuildEsportsStats(ctx.client.services.db, guildId);

    const embed = EmbedFactory.info(
      `Esports Stats — ${interaction.guild!.name}`,
      'Live telemetry queried directly from PostgreSQL.'
    ).addFields(
      { name: 'Total Scrims', value: `\`${stats.totalScrims}\``, inline: true },
      { name: 'Open Scrims', value: `\`${stats.openScrims}\``, inline: true },
      { name: 'Confirmed Scrim Teams', value: `\`${stats.scrimRegistrations}\``, inline: true },
      { name: 'Tournaments', value: `\`${stats.totalTournaments}\``, inline: true },
      { name: 'Team Profiles', value: `\`${stats.registeredTeams}\``, inline: true },
      { name: 'Active Reports', value: `\`${stats.openReports}\``, inline: true },
      { name: 'Active Servers (Global)', value: `\`${stats.globalGuilds}\``, inline: true },
      { name: 'Loaded Commands', value: `\`${ctx.client.commands.size}\``, inline: true },
      { name: 'Feature Access', value: '`100% Free`', inline: true }
    );

    await interaction.reply({ embeds: [embed] });
  },
};
