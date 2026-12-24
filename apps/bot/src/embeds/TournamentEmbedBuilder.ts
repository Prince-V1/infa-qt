import type { EmbedBuilder } from 'discord.js';
import type { Tournament } from '@infa-qt/db';
import type { ScoringRulesConfig } from '@infa-qt/shared';
import type { TeamStandingRow } from '../services/TournamentService.js';
import { EmbedFactory } from './EmbedFactory.js';

export function buildStandingsEmbed(
  tournament: Tournament,
  rules: ScoringRulesConfig,
  standings: TeamStandingRow[],
  groupNumber?: number
): EmbedBuilder {
  const titleSuffix = groupNumber ? `Group ${groupNumber}` : 'Overall Standings';
  const header = 'RK  TEAM                MP  WWCD  PLAC  FIN   TOT';
  const divider = '--------------------------------------------------';

  const rows = standings.slice(0, 25).map((s) => {
    const rk = String(s.rank).padStart(2, '0');
    const name = s.teamName.slice(0, 18).padEnd(18, ' ');
    const mp = String(s.matchesPlayed).padStart(2, ' ');
    const wwcd = String(s.wwcd).padStart(4, ' ');
    const plac = String(s.placementPoints).padStart(4, ' ');
    const fin = String(s.finishPoints).padStart(3, ' ');
    const tot = String(s.totalPoints).padStart(5, ' ');
    return `${rk}  ${name}  ${mp}  ${wwcd}  ${plac}  ${fin}  ${tot}`;
  });

  const tableBlock =
    rows.length > 0
      ? `\`\`\`\n${header}\n${divider}\n${rows.join('\n')}\n\`\`\``
      : '*No confirmed teams or results recorded yet.*';

  return EmbedFactory.info(`${tournament.name} — ${titleSuffix}`, tableBlock).addFields(
    { name: 'Scoring Format', value: `${rules.name} (${rules.finishPointValue} pt/finish)`, inline: true },
    { name: 'Teams Ranked', value: String(standings.length), inline: true },
    { name: 'Status', value: `\`${tournament.status}\``, inline: true }
  );
}
