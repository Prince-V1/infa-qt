import type { Prisma, PrismaClient, ReportStatus, ReportTargetType } from '@infa-qt/db';
import { ConflictError, NotFoundError, ValidationError } from '@infa-qt/shared';
import type { AuditService } from './AuditService.js';

export interface ReportHistoryEntry {
  at: string;
  actorId: string;
  action: string;
  note?: string;
}

export class ReportService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService
  ) {}

  private generateReportCode(): string {
    const num = Math.floor(100000 + Math.random() * 900000);
    return `RPT-${num}`;
  }

  public async createReport(params: {
    guildId: string;
    reporterId: string;
    targetType: ReportTargetType;
    targetRef: string;
    reason: string;
    evidenceUrls?: string[];
  }) {
    const cleanTarget = params.targetRef.trim();
    const cleanReason = params.reason.trim();
    if (cleanTarget.length < 2) {
      throw new ValidationError('Target player/team reference must be at least 2 characters.');
    }
    if (cleanReason.length < 5) {
      throw new ValidationError('Report reason must be at least 5 characters.');
    }

    const history: ReportHistoryEntry[] = [
      {
        at: new Date().toISOString(),
        actorId: params.reporterId,
        action: 'REPORT_CREATED',
        note: cleanReason,
      },
    ];

    const report = await this.db.report.create({
      data: {
        guildId: params.guildId,
        reportCode: this.generateReportCode(),
        reporterId: params.reporterId,
        targetType: params.targetType,
        targetRef: cleanTarget,
        reason: cleanReason,
        evidenceUrls: params.evidenceUrls ?? [],
        status: 'OPEN',
        history: history as unknown as Prisma.InputJsonValue,
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.reporterId,
      action: 'REPORT_CREATED',
      module: 'reports',
      targetId: report.id,
      metadata: { reportCode: report.reportCode, targetType: params.targetType, targetRef: cleanTarget },
    });

    return report;
  }

  public async listReports(guildId: string, status?: ReportStatus, limit = 15) {
    return this.db.report.findMany({
      where: {
        guildId,
        ...(status ? { status } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 25),
    });
  }

  public async getReport(guildId: string, idOrCode: string) {
    const report = await this.db.report.findFirst({
      where: {
        guildId,
        OR: [{ id: idOrCode }, { reportCode: idOrCode.toUpperCase() }],
      },
    });
    if (!report) {
      throw new NotFoundError(`Report "${idOrCode}" not found.`);
    }
    return report;
  }

  public async resolveReport(params: {
    guildId: string;
    idOrCode: string;
    moderatorId: string;
    status: 'INVESTIGATING' | 'RESOLVED' | 'DISMISSED';
    resolutionNote: string;
  }) {
    const report = await this.getReport(params.guildId, params.idOrCode);
    if (report.status === 'RESOLVED' || report.status === 'DISMISSED') {
      throw new ConflictError(`Report ${report.reportCode} is already ${report.status}.`);
    }
    const existingHistory = Array.isArray(report.history)
      ? (report.history as unknown as ReportHistoryEntry[])
      : [];

    const updatedHistory: ReportHistoryEntry[] = [
      ...existingHistory,
      {
        at: new Date().toISOString(),
        actorId: params.moderatorId,
        action: `STATUS_${params.status}`,
        note: params.resolutionNote,
      },
    ];

    const updated = await this.db.report.update({
      where: { id: report.id },
      data: {
        status: params.status,
        assignedModId: params.moderatorId,
        resolutionNote: params.resolutionNote,
        history: updatedHistory as unknown as Prisma.InputJsonValue,
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.moderatorId,
      action: `REPORT_${params.status}`,
      module: 'reports',
      targetId: report.id,
      metadata: { reportCode: report.reportCode, resolutionNote: params.resolutionNote },
    });

    return updated;
  }

  public async getStats(guildId: string) {
    const [open, investigating, resolved, dismissed] = await Promise.all([
      this.db.report.count({ where: { guildId, status: 'OPEN' } }),
      this.db.report.count({ where: { guildId, status: 'INVESTIGATING' } }),
      this.db.report.count({ where: { guildId, status: 'RESOLVED' } }),
      this.db.report.count({ where: { guildId, status: 'DISMISSED' } }),
    ]);

    return {
      total: open + investigating + resolved + dismissed,
      open,
      investigating,
      resolved,
      dismissed,
    };
  }
}
