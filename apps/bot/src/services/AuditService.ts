import type { Prisma, PrismaClient } from '@infa-qt/db';
import type { ModuleKey } from '@infa-qt/shared';

const SENSITIVE_KEY_PATTERN = /(password|token|secret|roomid|roompass|apikey)/i;

export function sanitizeAuditMetadata(
  metadata?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!metadata) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(metadata)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      clean[key] = '[REDACTED]';
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      clean[key] = sanitizeAuditMetadata(val as Record<string, unknown>);
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

export class AuditService {
  constructor(private readonly db: PrismaClient) {}

  public async log(params: {
    guildId: string;
    actorId: string;
    action: string;
    module: ModuleKey;
    targetId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const sanitized = sanitizeAuditMetadata(params.metadata);
    await this.db.auditLog.create({
      data: {
        guildId: params.guildId,
        actorId: params.actorId,
        action: params.action,
        module: params.module,
        targetId: params.targetId,
        metadata: (sanitized ?? {}) as Prisma.InputJsonValue,
      },
    });
  }
}
