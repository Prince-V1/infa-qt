import type { IdpContext, PrismaClient } from '@infa-qt/db';
import { NotFoundError, ValidationError } from '@infa-qt/shared';
import type { AuditService } from './AuditService.js';

export class IdpService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService
  ) {}

  /**
   * Persists an IDP dispatch record and cleanup job.
   * SECURITY: Room ID and Room Password are NEVER stored in database rows or audit logs.
   */
  public async recordDispatch(params: {
    guildId: string;
    contextType: IdpContext;
    contextId?: string;
    channelId: string;
    messageId: string;
    allowedRoleIds?: string[];
    dispatchedBy: string;
    ttlMinutes: number;
  }) {
    if (params.ttlMinutes < 1 || params.ttlMinutes > 1440) {
      throw new ValidationError('Auto-delete duration must be between 1 and 1440 minutes.');
    }

    const expiresAt = new Date(Date.now() + params.ttlMinutes * 60_000);

    const dispatch = await this.db.$transaction(async (tx) => {
      const row = await tx.idpDispatch.create({
        data: {
          guildId: params.guildId,
          contextType: params.contextType,
          contextId: params.contextId,
          channelId: params.channelId,
          messageId: params.messageId,
          allowedRoleIds: params.allowedRoleIds ?? [],
          dispatchedBy: params.dispatchedBy,
          expiresAt,
          status: 'ACTIVE',
        },
      });

      await tx.scheduledJob.create({
        data: {
          guildId: params.guildId,
          jobType: 'IDP_CLEANUP',
          targetId: row.id,
          runAt: expiresAt,
        },
      });

      return row;
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.dispatchedBy,
      action: 'IDP_DISPATCHED',
      module: 'idp',
      targetId: dispatch.id,
      metadata: {
        channelId: params.channelId,
        contextType: params.contextType,
        ttlMinutes: params.ttlMinutes,
        expiresAt: expiresAt.toISOString(),
      },
    });

    return dispatch;
  }

  public async markDeleted(dispatchId: string, status: 'DELETED' | 'FAILED' = 'DELETED') {
    const existing = await this.db.idpDispatch.findUnique({ where: { id: dispatchId } });
    if (!existing) {
      throw new NotFoundError('IDP dispatch not found.');
    }

    return this.db.idpDispatch.update({
      where: { id: dispatchId },
      data: {
        status,
        deletedAt: new Date(),
      },
    });
  }

  public async listHistory(guildId: string, limit = 15) {
    return this.db.idpDispatch.findMany({
      where: { guildId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 30),
    });
  }
}
