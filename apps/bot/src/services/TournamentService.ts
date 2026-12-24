import type { Prisma, PrismaClient, Tournament, TournamentStatus } from '@infa-qt/db';
import {
  BGMI_OFFICIAL_10PT_PRESET,
  BUILTIN_SCORING_PRESETS,
  ConflictError,
  CreateTournamentInputSchema,
  NotFoundError,
  PlayerRosterSchema,
  ScoringRulesSchema,
  TeamNameSchema,
  ValidationError,
  type ScoringRulesConfig,
  type TieBreakerKey,
} from '@infa-qt/shared';
import type { AuditService } from './AuditService.js';
import { normalizeTeamName, type RosterPlayerInput } from './ScrimService.js';

export interface TeamStandingRow {
  rank: number;
  teamId: string;
  teamName: string;
  iglDiscordId: string;
  groupNumber: number | null;
  matchesPlayed: number;
  wwcd: number;
  placementPoints: number;
  finishPoints: number;
  adjustmentPoints: number;
  totalPoints: number;
  bestMatchPoints: number;
  latestMatchPlacement: number;
}

export function resolveScoringRules(
  customRules?: Prisma.JsonValue | null,
  preset?: { name: string; finishPointValue: number; placementPoints: Prisma.JsonValue; tieBreakers: Prisma.JsonValue } | null
): ScoringRulesConfig {
  if (customRules) {
    const parsed = ScoringRulesSchema.safeParse(customRules);
    if (parsed.success) return parsed.data;
  }
  if (preset) {
    const parsed = ScoringRulesSchema.safeParse({
      name: preset.name,
      finishPointValue: preset.finishPointValue,
      placementPoints: preset.placementPoints,
      tieBreakers: preset.tieBreakers,
    });
    if (parsed.success) return parsed.data;
  }
  return BGMI_OFFICIAL_10PT_PRESET;
}

export function computeMatchScore(
  placement: number,
  finishes: number,
  rules: ScoringRulesConfig,
  adjustmentPoints = 0
): { placementPoints: number; finishPoints: number; totalPoints: number } {
  if (placement < 1 || finishes < 0) {
    throw new ValidationError('Placement must be >= 1 and finishes must be >= 0.');
  }
  const placementPoints = rules.placementPoints[placement] ?? 0;
  const finishPoints = finishes * rules.finishPointValue;
  const totalPoints = placementPoints + finishPoints + adjustmentPoints;
  return { placementPoints, finishPoints, totalPoints };
}

export function compareStandings(
  a: Omit<TeamStandingRow, 'rank'>,
  b: Omit<TeamStandingRow, 'rank'>,
  tieBreakers: TieBreakerKey[]
): number {
  for (const tb of tieBreakers) {
    let diff = 0;
    switch (tb) {
      case 'TOTAL_POINTS':
        diff = b.totalPoints - a.totalPoints;
        break;
      case 'WWCD':
        diff = b.wwcd - a.wwcd;
        break;
      case 'PLACEMENT_POINTS':
        diff = b.placementPoints - a.placementPoints;
        break;
      case 'FINISH_POINTS':
        diff = b.finishPoints - a.finishPoints;
        break;
      case 'BEST_MATCH_POINTS':
        diff = b.bestMatchPoints - a.bestMatchPoints;
        break;
      case 'LATEST_MATCH_PLACEMENT':
        // Lower placement number is better (1st beats 2nd)
        diff = a.latestMatchPlacement - b.latestMatchPlacement;
        break;
    }
    if (diff !== 0) return diff;
  }
  return a.teamName.localeCompare(b.teamName);
}

export class TournamentService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService
  ) {}

  public async createTournament(rawInput: unknown, presetKey?: string): Promise<Tournament> {
    const parsed = CreateTournamentInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
      );
    }

    const input = parsed.data;
    const presetConfig =
      input.scoringRules ??
      (presetKey && BUILTIN_SCORING_PRESETS[presetKey]) ??
      BGMI_OFFICIAL_10PT_PRESET;

    const perGroupMax = Math.ceil(input.maxTeams / input.groupCount);

    const tournament = await this.db.$transaction(async (tx) => {
      const created = await tx.tournament.create({
        data: {
          guildId: input.guildId,
          name: input.name,
          maxTeams: input.maxTeams,
          groupCount: input.groupCount,
          regClosesAt: input.regClosesAt,
          announcementChannelId: input.announcementChannelId,
          customScoringRules: presetConfig as unknown as Prisma.InputJsonValue,
          status: 'OPEN',
          createdBy: input.createdBy,
        },
      });

      const groups: Prisma.TournamentGroupCreateManyInput[] = [];
      for (let g = 1; g <= input.groupCount; g++) {
        groups.push({
          tournamentId: created.id,
          name: `Group ${String.fromCharCode(64 + ((g - 1) % 26) + 1)}${g > 26 ? g : ''}`,
          groupNumber: g,
          maxTeams: perGroupMax,
        });
      }
      await tx.tournamentGroup.createMany({ data: groups });

      if (input.regClosesAt) {
        await tx.scheduledJob.create({
          data: {
            guildId: input.guildId,
            jobType: 'TOURNAMENT_CLOSE',
            targetId: created.id,
            runAt: input.regClosesAt,
          },
        });
      }

      return created;
    });

    await this.audit.log({
      guildId: input.guildId,
      actorId: input.createdBy,
      action: 'TOURNAMENT_CREATED',
      module: 'tournaments',
      targetId: tournament.id,
      metadata: { name: tournament.name, maxTeams: tournament.maxTeams, groups: tournament.groupCount },
    });

    return tournament;
  }

  public async registerTeam(params: {
    guildId: string;
    tournamentId: string;
    teamName: string;
    iglDiscordId: string;
    roster: RosterPlayerInput[];
    registeredBy: string;
    groupNumber?: number;
  }) {
    const cleanTeamName = TeamNameSchema.parse(params.teamName);
    const roster = PlayerRosterSchema.parse(params.roster);
    const normalized = normalizeTeamName(cleanTeamName);

    const team = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Tournament" WHERE id = ${params.tournamentId} FOR UPDATE`;

      const tournament = await tx.tournament.findUnique({
        where: { id: params.tournamentId },
        include: {
          groups: {
            orderBy: { groupNumber: 'asc' },
            include: { _count: { select: { teams: true } } },
          },
        },
      });

      if (!tournament || tournament.guildId !== params.guildId) {
        throw new NotFoundError('Tournament not found.');
      }
      if (tournament.status !== 'OPEN') {
        throw new ConflictError(`Tournament registration is ${tournament.status}.`);
      }
      if (tournament.regClosesAt && new Date() > tournament.regClosesAt) {
        throw new ConflictError('Tournament registration window has closed.');
      }

      const confirmedCount = await tx.tournamentTeam.count({
        where: { tournamentId: params.tournamentId, status: 'CONFIRMED' },
      });
      if (confirmedCount >= tournament.maxTeams) {
        throw new ConflictError('Tournament has reached its maximum team capacity.');
      }

      const dup = await tx.tournamentTeam.findFirst({
        where: {
          tournamentId: params.tournamentId,
          OR: [{ normalizedTeamName: normalized }, { iglDiscordId: params.iglDiscordId }],
        },
      });
      if (dup) {
        throw new ConflictError('Team or IGL is already registered in this tournament.');
      }

      let targetGroup = params.groupNumber
        ? tournament.groups.find((g) => g.groupNumber === params.groupNumber)
        : tournament.groups.find((g) => g._count.teams < g.maxTeams) ?? tournament.groups[0];

      if (!targetGroup) {
        throw new NotFoundError('Target tournament group not found.');
      }

      const slotNumber = confirmedCount + 1;
      return tx.tournamentTeam.create({
        data: {
          tournamentId: params.tournamentId,
          groupId: targetGroup.id,
          slotNumber,
          teamName: cleanTeamName,
          normalizedTeamName: normalized,
          iglDiscordId: params.iglDiscordId,
          roster: roster as unknown as Prisma.InputJsonValue,
          registeredBy: params.registeredBy,
          status: 'CONFIRMED',
        },
        include: { group: true },
      });
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.registeredBy,
      action: 'TOURNAMENT_TEAM_REGISTERED',
      module: 'tournaments',
      targetId: params.tournamentId,
      metadata: { teamName: cleanTeamName, iglDiscordId: params.iglDiscordId },
    });

    return team;
  }

  public async scheduleMatch(params: {
    guildId: string;
    tournamentId: string;
    groupNumber: number;
    matchNumber: number;
    mapName?: string;
    scheduledAt?: Date;
    actorId: string;
  }) {
    const tournament = await this.db.tournament.findUnique({
      where: { id: params.tournamentId },
      include: { groups: true },
    });
    if (!tournament || tournament.guildId !== params.guildId) {
      throw new NotFoundError('Tournament not found.');
    }

    const group = tournament.groups.find((g) => g.groupNumber === params.groupNumber);
    if (!group) {
      throw new NotFoundError(`Group ${params.groupNumber} not found.`);
    }

    const match = await this.db.tournamentMatch.upsert({
      where: {
        tournamentId_groupId_matchNumber: {
          tournamentId: params.tournamentId,
          groupId: group.id,
          matchNumber: params.matchNumber,
        },
      },
      create: {
        tournamentId: params.tournamentId,
        groupId: group.id,
        matchNumber: params.matchNumber,
        mapName: params.mapName,
        scheduledAt: params.scheduledAt,
      },
      update: {
        mapName: params.mapName,
        scheduledAt: params.scheduledAt,
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'TOURNAMENT_MATCH_SCHEDULED',
      module: 'tournaments',
      targetId: match.id,
      metadata: { matchNumber: params.matchNumber, groupNumber: params.groupNumber },
    });

    return match;
  }

  public async submitMatchResult(params: {
    guildId: string;
    tournamentId: string;
    groupNumber: number;
    matchNumber: number;
    teamNameOrId: string;
    placement: number;
    finishes: number;
    adjustmentPoints?: number;
    adjustmentReason?: string;
    actorId: string;
    source?: 'MANUAL' | 'AI_OCR' | 'PT_MAKER';
  }) {
    const tournament = await this.db.tournament.findUnique({
      where: { id: params.tournamentId },
      include: { scoringPreset: true, groups: true },
    });
    if (!tournament || tournament.guildId !== params.guildId) {
      throw new NotFoundError('Tournament not found.');
    }

    const rules = resolveScoringRules(tournament.customScoringRules, tournament.scoringPreset);
    const scores = computeMatchScore(
      params.placement,
      params.finishes,
      rules,
      params.adjustmentPoints ?? 0
    );

    const group = tournament.groups.find((g) => g.groupNumber === params.groupNumber);
    if (!group) {
      throw new NotFoundError(`Group ${params.groupNumber} not found.`);
    }

    const normalizedTarget = normalizeTeamName(params.teamNameOrId);
    const team = await this.db.tournamentTeam.findFirst({
      where: {
        tournamentId: params.tournamentId,
        OR: [{ id: params.teamNameOrId }, { normalizedTeamName: normalizedTarget }],
      },
    });
    if (!team) {
      throw new NotFoundError(`Team "${params.teamNameOrId}" is not registered in this tournament.`);
    }

    const match = await this.db.tournamentMatch.upsert({
      where: {
        tournamentId_groupId_matchNumber: {
          tournamentId: params.tournamentId,
          groupId: group.id,
          matchNumber: params.matchNumber,
        },
      },
      create: {
        tournamentId: params.tournamentId,
        groupId: group.id,
        matchNumber: params.matchNumber,
        status: 'COMPLETED',
      },
      update: { status: 'COMPLETED' },
    });

    const result = await this.db.matchResult.upsert({
      where: {
        matchId_teamId: { matchId: match.id, teamId: team.id },
      },
      create: {
        matchId: match.id,
        teamId: team.id,
        placement: params.placement,
        finishes: params.finishes,
        placementPoints: scores.placementPoints,
        finishPoints: scores.finishPoints,
        totalPoints: scores.totalPoints,
        adjustmentPoints: params.adjustmentPoints ?? 0,
        adjustmentReason: params.adjustmentReason,
        verifiedBy: params.actorId,
        source: params.source ?? 'MANUAL',
      },
      update: {
        placement: params.placement,
        finishes: params.finishes,
        placementPoints: scores.placementPoints,
        finishPoints: scores.finishPoints,
        totalPoints: scores.totalPoints,
        adjustmentPoints: params.adjustmentPoints ?? 0,
        adjustmentReason: params.adjustmentReason,
        verifiedBy: params.actorId,
        source: params.source ?? 'MANUAL',
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'TOURNAMENT_RESULT_SUBMITTED',
      module: 'tournaments',
      targetId: tournament.id,
      metadata: {
        matchNumber: params.matchNumber,
        teamName: team.teamName,
        placement: params.placement,
        finishes: params.finishes,
        totalPoints: scores.totalPoints,
      },
    });

    return { result, team, rules };
  }

  public async getStandings(
    guildId: string,
    tournamentId: string,
    groupNumber?: number
  ): Promise<{ tournament: Tournament; rules: ScoringRulesConfig; standings: TeamStandingRow[] }> {
    const tournament = await this.db.tournament.findUnique({
      where: { id: tournamentId },
      include: {
        scoringPreset: true,
        groups: true,
        teams: {
          where: { status: 'CONFIRMED' },
          include: {
            group: true,
            results: {
              include: { match: true },
              orderBy: { match: { matchNumber: 'asc' } },
            },
          },
        },
      },
    });

    if (!tournament || tournament.guildId !== guildId) {
      throw new NotFoundError('Tournament not found.');
    }

    const rules = resolveScoringRules(tournament.customScoringRules, tournament.scoringPreset);
    const filteredTeams =
      groupNumber !== undefined
        ? tournament.teams.filter((t) => t.group?.groupNumber === groupNumber)
        : tournament.teams;

    const rows: Array<Omit<TeamStandingRow, 'rank'>> = filteredTeams.map((team) => {
      let wwcd = 0;
      let placementPoints = 0;
      let finishPoints = 0;
      let adjustmentPoints = 0;
      let totalPoints = 0;
      let bestMatchPoints = 0;
      let latestMatchPlacement = 999;

      for (const res of team.results) {
        if (res.placement === 1) wwcd++;
        placementPoints += res.placementPoints;
        finishPoints += res.finishPoints;
        adjustmentPoints += res.adjustmentPoints;
        totalPoints += res.totalPoints;
        if (res.totalPoints > bestMatchPoints) bestMatchPoints = res.totalPoints;
        latestMatchPlacement = res.placement;
      }

      return {
        teamId: team.id,
        teamName: team.teamName,
        iglDiscordId: team.iglDiscordId,
        groupNumber: team.group?.groupNumber ?? null,
        matchesPlayed: team.results.length,
        wwcd,
        placementPoints,
        finishPoints,
        adjustmentPoints,
        totalPoints,
        bestMatchPoints,
        latestMatchPlacement,
      };
    });

    rows.sort((a, b) => compareStandings(a, b, rules.tieBreakers));

    const standings: TeamStandingRow[] = rows.map((row, idx) => ({
      rank: idx + 1,
      ...row,
    }));

    return { tournament, rules, standings };
  }

  public async updateStatus(
    guildId: string,
    tournamentId: string,
    status: TournamentStatus,
    actorId: string
  ) {
    const tournament = await this.db.tournament.findUnique({ where: { id: tournamentId } });
    if (!tournament || tournament.guildId !== guildId) {
      throw new NotFoundError('Tournament not found.');
    }

    const updated = await this.db.tournament.update({
      where: { id: tournamentId },
      data: { status },
    });

    await this.audit.log({
      guildId,
      actorId,
      action: `TOURNAMENT_STATUS_${status}`,
      module: 'tournaments',
      targetId: tournamentId,
    });

    return updated;
  }

  public async updateScoringRules(
    guildId: string,
    tournamentId: string,
    rawRules: unknown,
    actorId: string
  ) {
    const rules = ScoringRulesSchema.parse(rawRules);
    const tournament = await this.db.tournament.findUnique({ where: { id: tournamentId } });
    if (!tournament || tournament.guildId !== guildId) {
      throw new NotFoundError('Tournament not found.');
    }

    const updated = await this.db.tournament.update({
      where: { id: tournamentId },
      data: { customScoringRules: rules as unknown as Prisma.InputJsonValue },
    });

    await this.audit.log({
      guildId,
      actorId,
      action: 'TOURNAMENT_SCORING_UPDATED',
      module: 'tournaments',
      targetId: tournamentId,
      metadata: { rulesName: rules.name, finishPointValue: rules.finishPointValue },
    });

    return updated;
  }

  public async deleteTournament(guildId: string, tournamentId: string, actorId: string) {
    const tournament = await this.db.tournament.findUnique({ where: { id: tournamentId } });
    if (!tournament || tournament.guildId !== guildId) {
      throw new NotFoundError('Tournament not found.');
    }

    await this.db.tournament.delete({ where: { id: tournamentId } });
    await this.audit.log({
      guildId,
      actorId,
      action: 'TOURNAMENT_DELETED',
      module: 'tournaments',
      targetId: tournamentId,
      metadata: { name: tournament.name },
    });
  }
}
