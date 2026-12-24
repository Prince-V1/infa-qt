import {
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from 'discord.js';
import { BUILTIN_SCORING_PRESETS } from '@infa-qt/shared';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import { buildStandingsEmbed } from '../../embeds/TournamentEmbedBuilder.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

async function assertTournamentAdmin(interaction: ChatInputCommandInteraction, ctx: CommandContext) {
  await ctx.client.services.permissions.assertCanPerform(
    {
      guildId: interaction.guildId!,
      userId: interaction.user.id,
      roleIds: getRoles(interaction),
      isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
      discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
    },
    'TOURNAMENT_MANAGE'
  );
}

export const tournamentCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('tournament')
    .setDescription('Multi-group BGMI tournament orchestration, scoring, and standings.')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a new BGMI tournament with configurable scoring rules.')
        .addStringOption((o) => o.setName('name').setDescription('Tournament name').setRequired(true))
        .addIntegerOption((o) => o.setName('max_teams').setDescription('Maximum teams').setRequired(true).setMinValue(2).setMaxValue(512))
        .addIntegerOption((o) => o.setName('groups').setDescription('Number of groups (default 1)').setMinValue(1).setMaxValue(32))
        .addStringOption((o) =>
          o
            .setName('scoring_preset')
            .setDescription('BGMI scoring preset')
            .addChoices(
              { name: 'BGMI Official 10-Point', value: 'bgmi_10pt' },
              { name: 'BGMI Classic 15-Point', value: 'bgmi_15pt' }
            )
        )
        .addChannelOption((o) =>
          o.setName('announcement_channel').setDescription('Channel for tournament updates').addChannelTypes(ChannelType.GuildText)
        )
        .addStringOption((o) => o.setName('reg_closes_at').setDescription('Optional ISO registration close timestamp'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('manage')
        .setDescription('Advance tournament state or schedule matches.')
        .addStringOption((o) => o.setName('tournament_id').setDescription('Tournament').setRequired(true).setAutocomplete(true))
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('Action to run')
            .setRequired(true)
            .addChoices(
              { name: 'Open Registration', value: 'open' },
              { name: 'Close Registration', value: 'close' },
              { name: 'Start Tournament (Ongoing)', value: 'ongoing' },
              { name: 'Mark Completed', value: 'complete' },
              { name: 'Schedule Match', value: 'schedule_match' }
            )
        )
        .addIntegerOption((o) => o.setName('group').setDescription('Group number (for match scheduling)').setMinValue(1).setMaxValue(32))
        .addIntegerOption((o) => o.setName('match_number').setDescription('Match number').setMinValue(1).setMaxValue(50))
        .addStringOption((o) => o.setName('map_name').setDescription('Map name (Erangel, Miramar, Sanhok, Vikendi)'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('register')
        .setDescription('Register a team for a tournament.')
        .addStringOption((o) => o.setName('tournament_id').setDescription('Tournament').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('team_name').setDescription('Team name').setRequired(true))
        .addStringOption((o) => o.setName('roster').setDescription('Comma-separated player IGNs').setRequired(true))
        .addUserOption((o) => o.setName('igl').setDescription('IGL user (defaults to you)'))
        .addIntegerOption((o) => o.setName('group').setDescription('Preferred group number').setMinValue(1).setMaxValue(32))
    )
    .addSubcommand((sub) =>
      sub
        .setName('teams')
        .setDescription('List registered teams for a tournament.')
        .addStringOption((o) => o.setName('tournament_id').setDescription('Tournament').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('group').setDescription('Filter by group number').setMinValue(1).setMaxValue(32))
    )
    .addSubcommand((sub) =>
      sub
        .setName('results')
        .setDescription('Submit or update match placement and finishes for a team.')
        .addStringOption((o) => o.setName('tournament_id').setDescription('Tournament').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('group').setDescription('Group number').setRequired(true).setMinValue(1).setMaxValue(32))
        .addIntegerOption((o) => o.setName('match_number').setDescription('Match number').setRequired(true).setMinValue(1).setMaxValue(50))
        .addStringOption((o) => o.setName('team').setDescription('Team name').setRequired(true))
        .addIntegerOption((o) => o.setName('placement').setDescription('Match rank (1-25)').setRequired(true).setMinValue(1).setMaxValue(32))
        .addIntegerOption((o) => o.setName('finishes').setDescription('Team finishes').setRequired(true).setMinValue(0).setMaxValue(99))
    )
    .addSubcommand((sub) =>
      sub
        .setName('standings')
        .setDescription('Display overall or group standings with tie-breakers.')
        .addStringOption((o) => o.setName('tournament_id').setDescription('Tournament').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('group').setDescription('Group number (omit for overall)').setMinValue(1).setMaxValue(32))
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('Delete a tournament and all its data.')
        .addStringOption((o) => o.setName('tournament_id').setDescription('Tournament').setRequired(true).setAutocomplete(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('settings')
        .setDescription('Configure custom BGMI finish & placement point rules for a tournament.')
        .addStringOption((o) => o.setName('tournament_id').setDescription('Tournament').setRequired(true).setAutocomplete(true))
        .addNumberOption((o) => o.setName('finish_points').setDescription('Points per finish (e.g. 1 or 1.5)').setRequired(true).setMinValue(0).setMaxValue(10))
        .addStringOption((o) =>
          o
            .setName('placement_json')
            .setDescription('JSON map of rank->points, e.g. {"1":10,"2":6,"3":5}')
            .setRequired(true)
        )
        .addStringOption((o) => o.setName('rules_name').setDescription('Custom ruleset display name'))
    ),

  async autocomplete(interaction, ctx) {
    if (!interaction.guildId) return;
    const focused = interaction.options.getFocused().toLowerCase();
    const list = await ctx.client.services.db.tournament.findMany({
      where: { guildId: interaction.guildId },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    await interaction.respond(
      list
        .filter((t) => t.name.toLowerCase().includes(focused) || t.id.includes(focused))
        .slice(0, 25)
        .map((t) => ({ name: `${t.name} [${t.status}]`, value: t.id }))
    );
  },

  async execute(interaction, ctx) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'create') {
      await assertTournamentAdmin(interaction, ctx);
      const presetKey = interaction.options.getString('scoring_preset') ?? 'bgmi_10pt';
      const regCloseStr = interaction.options.getString('reg_closes_at');
      const regClosesAt = regCloseStr ? new Date(regCloseStr) : undefined;
      if (regClosesAt && Number.isNaN(regClosesAt.getTime())) {
        await interaction.reply({
          embeds: [EmbedFactory.error('Invalid Date', 'Provide a valid ISO timestamp for `reg_closes_at`.')],
          ephemeral: true,
        });
        return;
      }

      const tournament = await ctx.client.services.tournaments.createTournament(
        {
          guildId,
          name: interaction.options.getString('name', true),
          maxTeams: interaction.options.getInteger('max_teams', true),
          groupCount: interaction.options.getInteger('groups') ?? 1,
          regClosesAt,
          announcementChannelId: interaction.options.getChannel('announcement_channel')?.id,
          createdBy: interaction.user.id,
        },
        presetKey
      );

      await interaction.reply({
        embeds: [
          EmbedFactory.success('Tournament Created', `**${tournament.name}** (\`${tournament.id}\`) is **OPEN**.`)
            .addFields(
              { name: 'Max Teams', value: String(tournament.maxTeams), inline: true },
              { name: 'Groups', value: String(tournament.groupCount), inline: true },
              { name: 'Scoring', value: BUILTIN_SCORING_PRESETS[presetKey]?.name ?? 'Custom', inline: true }
            ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'manage') {
      await assertTournamentAdmin(interaction, ctx);
      const tournamentId = interaction.options.getString('tournament_id', true);
      const action = interaction.options.getString('action', true);

      if (action === 'schedule_match') {
        const group = interaction.options.getInteger('group') ?? 1;
        const matchNumber = interaction.options.getInteger('match_number') ?? 1;
        const mapName = interaction.options.getString('map_name') ?? undefined;
        const match = await ctx.client.services.tournaments.scheduleMatch({
          guildId,
          tournamentId,
          groupNumber: group,
          matchNumber,
          mapName,
          actorId: interaction.user.id,
        });
        await interaction.reply({
          embeds: [EmbedFactory.success('Match Scheduled', `Match #${match.matchNumber} in Group ${group}${mapName ? ` (${mapName})` : ''} scheduled.`)],
          ephemeral: true,
        });
        return;
      }

      const mapStatus = {
        open: 'OPEN',
        close: 'CLOSED',
        ongoing: 'ONGOING',
        complete: 'COMPLETED',
      } as const;
      const updated = await ctx.client.services.tournaments.updateStatus(
        guildId,
        tournamentId,
        mapStatus[action as keyof typeof mapStatus],
        interaction.user.id
      );
      await interaction.reply({
        embeds: [EmbedFactory.success('Tournament Updated', `**${updated.name}** status is now \`${updated.status}\`.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'register') {
      const tournamentId = interaction.options.getString('tournament_id', true);
      const igl = interaction.options.getUser('igl') ?? interaction.user;
      const roster = interaction.options
        .getString('roster', true)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((ign, idx) => ({ ign, ...(idx === 0 ? { discordId: igl.id } : {}) }));

      const team = await ctx.client.services.tournaments.registerTeam({
        guildId,
        tournamentId,
        teamName: interaction.options.getString('team_name', true),
        iglDiscordId: igl.id,
        roster,
        registeredBy: interaction.user.id,
        groupNumber: interaction.options.getInteger('group') ?? undefined,
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success('Team Registered', `**${team.teamName}** registered!`)
            .addFields(
              { name: 'Slot', value: `#${team.slotNumber}`, inline: true },
              { name: 'Group', value: team.group?.name ?? 'Unassigned', inline: true },
              { name: 'IGL', value: `<@${team.iglDiscordId}>`, inline: true }
            ),
        ],
      });
      return;
    }

    if (sub === 'teams') {
      const tournamentId = interaction.options.getString('tournament_id', true);
      const groupFilter = interaction.options.getInteger('group');
      const teams = await ctx.client.services.db.tournamentTeam.findMany({
        where: {
          tournamentId,
          ...(groupFilter ? { group: { groupNumber: groupFilter } } : {}),
        },
        include: { group: true },
        orderBy: { slotNumber: 'asc' },
      });

      const lines =
        teams.length > 0
          ? teams.slice(0, 40).map((t) => `\`#${String(t.slotNumber ?? 0).padStart(2, '0')}\` **${t.teamName}** (${t.group?.name ?? '-'}) — <@${t.iglDiscordId}>`)
          : ['No teams registered yet.'];

      await interaction.reply({
        embeds: [EmbedFactory.info('Tournament Teams', lines.join('\n'))],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'results') {
      await assertTournamentAdmin(interaction, ctx);
      const tournamentId = interaction.options.getString('tournament_id', true);
      const { result, team } = await ctx.client.services.tournaments.submitMatchResult({
        guildId,
        tournamentId,
        groupNumber: interaction.options.getInteger('group', true),
        matchNumber: interaction.options.getInteger('match_number', true),
        teamNameOrId: interaction.options.getString('team', true),
        placement: interaction.options.getInteger('placement', true),
        finishes: interaction.options.getInteger('finishes', true),
        actorId: interaction.user.id,
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success('Result Recorded', `**${team.teamName}** — Rank #${result.placement}, ${result.finishes} finishes = **${result.totalPoints} pts** (${result.placementPoints} plac + ${result.finishPoints} fin).`),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'standings') {
      const tournamentId = interaction.options.getString('tournament_id', true);
      const group = interaction.options.getInteger('group') ?? undefined;
      const { tournament, rules, standings } = await ctx.client.services.tournaments.getStandings(
        guildId,
        tournamentId,
        group
      );
      await interaction.reply({
        embeds: [buildStandingsEmbed(tournament, rules, standings, group)],
      });
      return;
    }

    if (sub === 'delete') {
      await assertTournamentAdmin(interaction, ctx);
      const tournamentId = interaction.options.getString('tournament_id', true);
      await ctx.client.services.tournaments.deleteTournament(guildId, tournamentId, interaction.user.id);
      await interaction.reply({
        embeds: [EmbedFactory.success('Tournament Deleted', `Tournament \`${tournamentId}\` removed.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'settings') {
      await assertTournamentAdmin(interaction, ctx);
      const tournamentId = interaction.options.getString('tournament_id', true);
      const finishPointValue = interaction.options.getNumber('finish_points', true);
      const placementRaw = interaction.options.getString('placement_json', true);
      const rulesName = interaction.options.getString('rules_name') ?? 'Custom BGMI Format';

      let placementPoints: Record<string, number>;
      try {
        placementPoints = JSON.parse(placementRaw) as Record<string, number>;
      } catch {
        await interaction.reply({
          embeds: [EmbedFactory.error('Invalid JSON', 'Provide valid JSON for `placement_json`, e.g. `{"1":10,"2":6,"3":5}`.')],
          ephemeral: true,
        });
        return;
      }

      await ctx.client.services.tournaments.updateScoringRules(
        guildId,
        tournamentId,
        {
          name: rulesName,
          finishPointValue,
          placementPoints,
          tieBreakers: BUILTIN_SCORING_PRESETS.bgmi_10pt!.tieBreakers,
        },
        interaction.user.id
      );

      await interaction.reply({
        embeds: [EmbedFactory.success('Scoring Rules Updated', `Updated tournament scoring to **${rulesName}** (${finishPointValue} pt/finish).`)],
        ephemeral: true,
      });
    }
  },
};
