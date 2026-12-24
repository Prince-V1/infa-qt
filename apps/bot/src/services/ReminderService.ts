import type { PrismaClient } from '@infa-qt/db';
import { NotFoundError, ValidationError } from '@infa-qt/shared';
import type { AuditService } from './AuditService.js';

export class ReminderService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService
  ) {}

  public async createReminder(params: {
    guildId: string;
    channelId: string;
    createdBy: string;
    message: string;
    delayMinutes: number;
    intervalMinutes?: number;
  }) {
    if (params.delayMinutes < 1 || params.delayMinutes > 43_200) {
      throw new ValidationError('Reminder delay must be between 1 minute and 30 days.');
    }
    if (params.intervalMinutes !== undefined && params.intervalMinutes < 5) {
      throw new ValidationError('Recurring interval must be at least 5 minutes.');
    }

    const remindAt = new Date(Date.now() + params.delayMinutes * 60_000);

    const reminder = await this.db.$transaction(async (tx) => {
      const created = await tx.reminder.create({
        data: {
          guildId: params.guildId,
          channelId: params.channelId,
          createdBy: params.createdBy,
          message: params.message.trim(),
          remindAt,
          intervalMinutes: params.intervalMinutes,
          active: true,
        },
      });

      await tx.scheduledJob.create({
        data: {
          guildId: params.guildId,
          jobType: 'REMINDER_FIRE',
          targetId: created.id,
          runAt: remindAt,
        },
      });

      return created;
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.createdBy,
      action: 'REMINDER_CREATED',
      module: 'settings',
      targetId: reminder.id,
      metadata: { channelId: params.channelId, remindAt: remindAt.toISOString() },
    });

    return reminder;
  }

  public async listActive(guildId: string) {
    return this.db.reminder.findMany({
      where: { guildId, active: true },
      orderBy: { remindAt: 'asc' },
      take: 25,
    });
  }

  public async cancelReminder(guildId: string, reminderId: string, actorId: string) {
    const existing = await this.db.reminder.findUnique({ where: { id: reminderId } });
    if (!existing || existing.guildId !== guildId) {
      throw new NotFoundError('Reminder not found.');
    }

    await this.db.$transaction([
      this.db.reminder.update({
        where: { id: reminderId },
        data: { active: false },
      }),
      this.db.scheduledJob.updateMany({
        where: { targetId: reminderId, jobType: 'REMINDER_FIRE', status: 'PENDING' },
        data: { status: 'COMPLETED' },
      }),
    ]);

    await this.audit.log({
      guildId,
      actorId,
      action: 'REMINDER_CANCELLED',
      module: 'settings',
      targetId: reminderId,
    });
  }
}
