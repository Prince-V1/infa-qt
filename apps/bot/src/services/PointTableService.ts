import type { Prisma, PrismaClient } from '@infa-qt/db';
import {
  BGMI_OFFICIAL_10PT_PRESET,
  BUILTIN_SCORING_PRESETS,
  NotFoundError,
  ScoringRulesSchema,
  TeamNameSchema,
  ValidationError,
  type ScoringRulesConfig,
} from '@infa-qt/shared';
import type { AuditService } from './AuditService.js';
import { normalizeTeamName } from './ScrimService.js';
import {
  compareStandings,
  computeMatchScore,
  resolveScoringRules,
} from './TournamentService.js';

export interface MatchScoreItem {
  matchNumber: number;
  placement: number;
  finishes: number;
  placementPoints: number;
  finishPoints: number;
  totalPoints: number;
}

export class PointTableService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService
  ) {}

  public async createTable(params: {
    guildId: string;
    title: string;
    createdBy: string;
    tournamentId?: string;
    presetKey?: string;
    customRules?: ScoringRulesConfig;
  }) {
    if (!params.title.trim()) {
      throw new ValidationError('Points table title is required.');
    }

    const rules =
      params.customRules ??
      (params.presetKey ? BUILTIN_SCORING_PRESETS[params.presetKey] : undefined) ??
      BGMI_OFFICIAL_10PT_PRESET;

    ScoringRulesSchema.parse(rules);

    const table = await this.db.pointsTable.create({
      data: {
        guildId: params.guildId,
        title: params.title.trim(),
        tournamentId: params.tournamentId,
        customScoringRules: rules as unknown as Prisma.InputJsonValue,
        createdBy: params.createdBy,
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.createdBy,
      action: 'PT_TABLE_CREATED',
      module: 'ptmaker',
      targetId: table.id,
      metadata: { title: table.title },
    });

    return table;
  }

  public async recordTeamMatchScore(params: {
    guildId: string;
    pointsTableId: string;
    teamName: string;
    matchNumber: number;
    placement: number;
    finishes: number;
    actorId: string;
  }) {
    const cleanName = TeamNameSchema.parse(params.teamName);
    const normalized = normalizeTeamName(cleanName);

    const table = await this.db.pointsTable.findUnique({
      where: { id: params.pointsTableId },
      include: { scoringPreset: true },
    });
    if (!table || table.guildId !== params.guildId) {
      throw new NotFoundError('Points table not found.');
    }

    const rules = resolveScoringRules(table.customScoringRules, table.scoringPreset);
    const score = computeMatchScore(params.placement, params.finishes, rules);

    const entry = await this.db.pointsTableEntry.findUnique({
      where: {
        pointsTableId_normalizedTeamName: {
          pointsTableId: params.pointsTableId,
          normalizedTeamName: normalized,
        },
      },
    });

    const existingMatches = Array.isArray(entry?.matchScores)
      ? ([...(entry.matchScores as unknown as MatchScoreItem[])])
      : [];

    const idx = existingMatches.findIndex((m) => m.matchNumber === params.matchNumber);
    const newItem: MatchScoreItem = {
      matchNumber: params.matchNumber,
      placement: params.placement,
      finishes: params.finishes,
      ...score,
    };

    if (idx >= 0) {
      existingMatches[idx] = newItem;
    } else {
      existingMatches.push(newItem);
    }
    existingMatches.sort((a, b) => a.matchNumber - b.matchNumber);

    const totalPlacementPoints = existingMatches.reduce((acc, m) => acc + m.placementPoints, 0);
    const totalFinishPoints = existingMatches.reduce((acc, m) => acc + m.finishPoints, 0);
    const wwcdCount = existingMatches.filter((m) => m.placement === 1).length;
    const bestMatchPoints = existingMatches.reduce((max, m) => Math.max(max, m.totalPoints), 0);
    const latestPlacement = existingMatches[existingMatches.length - 1]?.placement ?? null;
    const adjustmentPoints = entry?.adjustmentPoints ?? 0;
    const totalPoints = totalPlacementPoints + totalFinishPoints + adjustmentPoints;

    await this.db.pointsTableEntry.upsert({
      where: {
        pointsTableId_normalizedTeamName: {
          pointsTableId: params.pointsTableId,
          normalizedTeamName: normalized,
        },
      },
      create: {
        pointsTableId: params.pointsTableId,
        teamName: cleanName,
        normalizedTeamName: normalized,
        matchScores: existingMatches as unknown as Prisma.InputJsonValue,
        totalPlacementPoints,
        totalFinishPoints,
        adjustmentPoints,
        totalPoints,
        wwcdCount,
        bestMatchPoints,
        latestPlacement,
      },
      update: {
        teamName: cleanName,
        matchScores: existingMatches as unknown as Prisma.InputJsonValue,
        totalPlacementPoints,
        totalFinishPoints,
        totalPoints,
        wwcdCount,
        bestMatchPoints,
        latestPlacement,
      },
    });

    const ranked = await this.recalculateRanks(params.guildId, params.pointsTableId);

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'PT_SCORE_RECORDED',
      module: 'ptmaker',
      targetId: params.pointsTableId,
      metadata: {
        teamName: cleanName,
        matchNumber: params.matchNumber,
        placement: params.placement,
        finishes: params.finishes,
      },
    });

    return ranked;
  }

  public async adjustTeamPoints(params: {
    guildId: string;
    pointsTableId: string;
    teamName: string;
    deltaPoints: number;
    reason: string;
    actorId: string;
  }) {
    const normalized = normalizeTeamName(params.teamName);
    const entry = await this.db.pointsTableEntry.findUnique({
      where: {
        pointsTableId_normalizedTeamName: {
          pointsTableId: params.pointsTableId,
          normalizedTeamName: normalized,
        },
      },
      include: { pointsTable: true },
    });

    if (!entry || entry.pointsTable.guildId !== params.guildId) {
      throw new NotFoundError(`Team "${params.teamName}" not found in this points table.`);
    }

    const newAdjustment = entry.adjustmentPoints + params.deltaPoints;
    const newTotal = entry.totalPlacementPoints + entry.totalFinishPoints + newAdjustment;

    await this.db.pointsTableEntry.update({
      where: { id: entry.id },
      data: {
        adjustmentPoints: newAdjustment,
        totalPoints: newTotal,
      },
    });

    const ranked = await this.recalculateRanks(params.guildId, params.pointsTableId);

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.actorId,
      action: 'PT_MANUAL_ADJUSTMENT',
      module: 'ptmaker',
      targetId: params.pointsTableId,
      metadata: {
        teamName: entry.teamName,
        deltaPoints: params.deltaPoints,
        reason: params.reason,
      },
    });

    return ranked;
  }

  public async recalculateRanks(guildId: string, pointsTableId: string) {
    const table = await this.db.pointsTable.findUnique({
      where: { id: pointsTableId },
      include: { scoringPreset: true, entries: true },
    });
    if (!table || table.guildId !== guildId) {
      throw new NotFoundError('Points table not found.');
    }

    const rules = resolveScoringRules(table.customScoringRules, table.scoringPreset);

    const sortable = table.entries.map((e) => ({
      entry: e,
      comparable: {
        teamId: e.id,
        teamName: e.teamName,
        iglDiscordId: '',
        groupNumber: null,
        matchesPlayed: Array.isArray(e.matchScores) ? e.matchScores.length : 0,
        wwcd: e.wwcdCount,
        placementPoints: e.totalPlacementPoints,
        finishPoints: e.totalFinishPoints,
        adjustmentPoints: e.adjustmentPoints,
        totalPoints: e.totalPoints,
        bestMatchPoints: e.bestMatchPoints,
        latestMatchPlacement: e.latestPlacement ?? 999,
      },
    }));

    sortable.sort((a, b) => compareStandings(a.comparable, b.comparable, rules.tieBreakers));

    await this.db.$transaction(
      sortable.map((item, index) =>
        this.db.pointsTableEntry.update({
          where: { id: item.entry.id },
          data: { rank: index + 1 },
        })
      )
    );

    return this.getTable(guildId, pointsTableId);
  }

  public async getTable(guildId: string, pointsTableId: string) {
    const table = await this.db.pointsTable.findUnique({
      where: { id: pointsTableId },
      include: {
        scoringPreset: true,
        entries: { orderBy: { rank: 'asc' } },
      },
    });
    if (!table || table.guildId !== guildId) {
      throw new NotFoundError('Points table not found.');
    }
    const rules = resolveScoringRules(table.customScoringRules, table.scoringPreset);
    return { table, rules };
  }

  public async exportCsv(guildId: string, pointsTableId: string): Promise<string> {
    const { table } = await this.getTable(guildId, pointsTableId);
    const header = 'Rank,Team,Matches,WWCD,PlacementPts,FinishPts,AdjustmentPts,TotalPts';
    const lines = table.entries.map((e) => {
      const mp = Array.isArray(e.matchScores) ? e.matchScores.length : 0;
      const safeName = `"${e.teamName.replaceAll('"', '""')}"`;
      return `${e.rank},${safeName},${mp},${e.wwcdCount},${e.totalPlacementPoints},${e.totalFinishPoints},${e.adjustmentPoints},${e.totalPoints}`;
    });
    return [header, ...lines].join('\n');
  }
}
