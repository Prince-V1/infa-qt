import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient, VerificationContext } from '@infa-qt/db';
import { ConflictError, NotFoundError, ValidationError } from '@infa-qt/shared';
import type { OcrProvider } from '../providers/ocr/OcrProvider.js';
import type { AuditService } from './AuditService.js';
import { normalizeTeamName } from './ScrimService.js';

export interface VerificationAnomaly {
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  code: string;
  message: string;
}

export interface VerifiedExtractionRow {
  rawTeamName: string;
  matchedTeamName: string | null;
  matchedTeamId: string | null;
  matchScore: number; // 0-1
  placement: number | null;
  finishes: number | null;
  rowConfidence: number;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost
      );
    }
  }
  return dp[m]![n]!;
}

export function stringSimilarity(a: string, b: string): number {
  const na = normalizeTeamName(a);
  const nb = normalizeTeamName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const maxLen = Math.max(na.length, nb.length);
  return Math.max(0, 1 - levenshtein(na, nb) / maxLen);
}

export class ScreenshotVerificationService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService,
    private readonly ocrProvider: OcrProvider,
    private readonly confidenceThreshold = 80
  ) {}

  public async submitVerification(params: {
    guildId: string;
    contextType: VerificationContext;
    contextId: string;
    matchId?: string;
    submittedBy: string;
    imageUrl: string;
    imageBuffer?: Buffer;
  }) {
    // 1. Load registered teams for context
    let registeredTeams: Array<{ id: string; teamName: string }> = [];
    let maxExpectedPlayers = 100;

    if (params.contextType === 'SCRIM') {
      const scrim = await this.db.scrim.findUnique({
        where: { id: params.contextId },
        include: {
          registrations: { where: { status: 'CONFIRMED' } },
        },
      });
      if (!scrim || scrim.guildId !== params.guildId) {
        throw new NotFoundError('Scrim not found.');
      }
      registeredTeams = scrim.registrations.map((r) => ({ id: r.id, teamName: r.teamName }));
      maxExpectedPlayers = scrim.maxSlots * scrim.maxPlayersPerTeam;
    } else {
      const tournament = await this.db.tournament.findUnique({
        where: { id: params.contextId },
        include: {
          teams: { where: { status: 'CONFIRMED' } },
        },
      });
      if (!tournament || tournament.guildId !== params.guildId) {
        throw new NotFoundError('Tournament not found.');
      }
      registeredTeams = tournament.teams.map((t) => ({ id: t.id, teamName: t.teamName }));
      maxExpectedPlayers = Math.min(tournament.maxTeams, 32) * 5;
    }

    // 2. Compute image SHA-256 if buffer available (or hash URL fallback) for duplicate detection
    const imageSha256 = params.imageBuffer
      ? createHash('sha256').update(params.imageBuffer).digest('hex')
      : undefined;

    const anomalies: VerificationAnomaly[] = [];

    if (imageSha256) {
      const prior = await this.db.screenshotVerification.findFirst({
        where: { guildId: params.guildId, imageSha256 },
      });
      if (prior) {
        anomalies.push({
          severity: 'HIGH',
          code: 'DUPLICATE_SCREENSHOT',
          message: `Identical screenshot hash already submitted (Verification ${prior.id}).`,
        });
      }
    }

    // 3. Run OCR extraction
    const ocrResult = await this.ocrProvider.extractMatchResults({
      imageUrl: params.imageUrl,
      imageBuffer: params.imageBuffer,
      expectedTeams: registeredTeams.map((t) => t.teamName),
    });

    for (const warning of ocrResult.warnings) {
      anomalies.push({ severity: 'LOW', code: 'OCR_WARNING', message: warning });
    }

    if (ocrResult.rows.length === 0) {
      anomalies.push({
        severity: 'HIGH',
        code: 'NO_ROWS_EXTRACTED',
        message: 'OCR could not extract any readable team rows from the screenshot.',
      });
    }

    // 4. Validate extracted rows against registered teams & game constraints
    const verifiedRows: VerifiedExtractionRow[] = [];
    const seenPlacements = new Map<number, string>();
    let totalFinishes = 0;
    let unmatchedCount = 0;
    let unreadableCount = 0;

    for (const row of ocrResult.rows) {
      let bestTeam: { id: string; teamName: string } | null = null;
      let bestScore = 0;

      for (const candidate of registeredTeams) {
        const sim = stringSimilarity(row.rawTeamName, candidate.teamName);
        if (sim > bestScore) {
          bestScore = sim;
          bestTeam = candidate;
        }
      }

      const matched = bestScore >= 0.65 ? bestTeam : null;
      if (!matched && registeredTeams.length > 0) {
        unmatchedCount++;
        anomalies.push({
          severity: 'MEDIUM',
          code: 'UNREGISTERED_TEAM',
          message: `Extracted team "${row.rawTeamName}" did not confidently match any registered team (best ${(bestScore * 100).toFixed(0)}%).`,
        });
      }

      if (row.placement === null || row.finishes === null) {
        unreadableCount++;
        anomalies.push({
          severity: 'MEDIUM',
          code: 'MISSING_FIELDS',
          message: `Unreadable placement or finish count for "${row.rawTeamName}".`,
        });
      } else {
        if (row.placement < 1 || row.placement > 32) {
          anomalies.push({
            severity: 'HIGH',
            code: 'INVALID_PLACEMENT',
            message: `Invalid placement #${row.placement} for "${row.rawTeamName}".`,
          });
        }
        if (seenPlacements.has(row.placement)) {
          anomalies.push({
            severity: 'HIGH',
            code: 'DUPLICATE_PLACEMENT',
            message: `Duplicate Rank #${row.placement} claimed by "${seenPlacements.get(row.placement)}" and "${row.rawTeamName}".`,
          });
        } else {
          seenPlacements.set(row.placement, row.rawTeamName);
        }

        if (row.finishes < 0 || row.finishes > 40) {
          anomalies.push({
            severity: 'HIGH',
            code: 'IMPLAUSIBLE_FINISHES',
            message: `Implausible finishes (${row.finishes}) reported for "${row.rawTeamName}".`,
          });
        }
        totalFinishes += row.finishes;
      }

      verifiedRows.push({
        rawTeamName: row.rawTeamName,
        matchedTeamName: matched?.teamName ?? null,
        matchedTeamId: matched?.id ?? null,
        matchScore: Number(bestScore.toFixed(2)),
        placement: row.placement,
        finishes: row.finishes,
        rowConfidence: row.rowConfidence,
      });
    }

    if (totalFinishes > maxExpectedPlayers) {
      anomalies.push({
        severity: 'HIGH',
        code: 'FINISH_CAP_EXCEEDED',
        message: `Total finishes (${totalFinishes}) exceed maximum lobby player capacity (${maxExpectedPlayers}).`,
      });
    }

    // Penalize confidence for anomalies
    let confidence = ocrResult.overallConfidence;
    confidence -= anomalies.filter((a) => a.severity === 'HIGH').length * 25;
    confidence -= anomalies.filter((a) => a.severity === 'MEDIUM').length * 10;
    confidence -= unreadableCount * 8;
    confidence = Math.max(0, Math.min(100, Math.round(confidence)));

    const requiresManualReview =
      confidence < this.confidenceThreshold ||
      anomalies.some((a) => a.severity === 'HIGH') ||
      unmatchedCount > 0;

    if (requiresManualReview) {
      anomalies.push({
        severity: 'LOW',
        code: 'MANUAL_REVIEW_REQUIRED',
        message: 'AI confidence or validation anomalies require explicit administrator approval.',
      });
    }

    // Never auto-approve: always persist as PENDING_REVIEW
    const record = await this.db.screenshotVerification.create({
      data: {
        guildId: params.guildId,
        contextType: params.contextType,
        contextId: params.contextId,
        matchId: params.matchId,
        submittedBy: params.submittedBy,
        imageUrl: params.imageUrl,
        imageSha256,
        provider: ocrResult.provider,
        extractedRows: verifiedRows as unknown as Prisma.InputJsonValue,
        anomalies: anomalies as unknown as Prisma.InputJsonValue,
        confidenceScore: confidence,
        status: 'PENDING_REVIEW',
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.submittedBy,
      action: 'SS_VERIFICATION_SUBMITTED',
      module: 'ssverify',
      targetId: record.id,
      metadata: {
        contextType: params.contextType,
        contextId: params.contextId,
        confidenceScore: confidence,
        anomalyCount: anomalies.length,
      },
    });

    return {
      verification: record,
      rows: verifiedRows,
      anomalies,
      requiresManualReview,
    };
  }

  public async reviewVerification(params: {
    guildId: string;
    verificationId: string;
    decision: 'APPROVED' | 'REJECTED';
    reviewerId: string;
    notes?: string;
  }) {
    const existing = await this.db.screenshotVerification.findUnique({
      where: { id: params.verificationId },
    });
    if (!existing || existing.guildId !== params.guildId) {
      throw new NotFoundError('Verification record not found.');
    }
    if (existing.status !== 'PENDING_REVIEW') {
      throw new ConflictError(`Verification is already ${existing.status}.`);
    }

    const updated = await this.db.screenshotVerification.update({
      where: { id: params.verificationId },
      data: {
        status: params.decision,
        reviewedBy: params.reviewerId,
        reviewNotes: params.notes,
        reviewedAt: new Date(),
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.reviewerId,
      action: `SS_VERIFICATION_${params.decision}`,
      module: 'ssverify',
      targetId: updated.id,
      metadata: { notes: params.notes },
    });

    return updated;
  }

  public async listVerifications(guildId: string, status?: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED') {
    return this.db.screenshotVerification.findMany({
      where: {
        guildId,
        ...(status ? { status } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }
}
