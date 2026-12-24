import type { ScheduledJob } from '@infa-qt/db';
import type { InfaClient } from '../client/InfaClient.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import { refreshLiveSlotlistMessage } from '../commands/scrims/scrims.js';

export class JobScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;

  constructor(
    private readonly client: InfaClient,
    private readonly intervalMs = 15_000
  ) {}

  public start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async tick(): Promise<number> {
    if (this.isTicking) return 0;
    this.isTicking = true;
    let processed = 0;

    try {
      // Auto-release expired VIP / reserved slots on every tick
      await this.client.services.slotManager.releaseExpiredReservations().catch(() => 0);

      const now = new Date();
      const dueJobs = await this.client.services.db.scheduledJob.findMany({
        where: {
          status: 'PENDING',
          runAt: { lte: now },
        },
        orderBy: { runAt: 'asc' },
        take: 25,
      });

      for (const job of dueJobs) {
        const claimed = await this.client.services.db.scheduledJob.updateMany({
          where: { id: job.id, status: 'PENDING' },
          data: { status: 'RUNNING', attempts: { increment: 1 } },
        });
        if (claimed.count === 0) continue;

        try {
          await this.executeJob(job);
          await this.client.services.db.scheduledJob.update({
            where: { id: job.id },
            data: { status: 'COMPLETED', lastError: null },
          });
          processed++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await this.client.services.db.scheduledJob.update({
            where: { id: job.id },
            data: { status: 'FAILED', lastError: msg },
          });
          this.client.services.logger.error({ err, jobId: job.id, jobType: job.jobType }, 'Scheduled job failed');
        }
      }
    } finally {
      this.isTicking = false;
    }

    return processed;
  }

  private async executeJob(job: ScheduledJob): Promise<void> {
    const db = this.client.services.db;

    switch (job.jobType) {
      case 'SCRIM_OPEN': {
        await db.scrim.updateMany({
          where: { id: job.targetId, status: 'DRAFT' },
          data: { status: 'OPEN' },
        });
        await refreshLiveSlotlistMessage({ client: this.client }, job.guildId, job.targetId).catch(
          () => undefined
        );
        break;
      }

      case 'SCRIM_CLOSE': {
        await db.scrim.updateMany({
          where: { id: job.targetId, status: 'OPEN' },
          data: { status: 'CLOSED' },
        });
        await refreshLiveSlotlistMessage({ client: this.client }, job.guildId, job.targetId).catch(
          () => undefined
        );
        break;
      }

      case 'SCRIM_REMINDER': {
        const scrim = await db.scrim.findUnique({ where: { id: job.targetId } });
        if (!scrim || scrim.status === 'CANCELLED' || scrim.reminderSentAt) break;

        if (this.client.isReady()) {
          const ch = await this.client.channels.fetch(scrim.slotlistChannelId).catch(() => null);
          if (ch?.isTextBased() && 'send' in ch) {
            await ch.send({
              embeds: [
                EmbedFactory.info(
                  `Match Reminder — ${scrim.name}`,
                  `Matches begin <t:${Math.floor(scrim.scheduledAt.getTime() / 1000)}:R>. All IGLs ensure rosters are ready.`
                ),
              ],
            });
          }
        }
        await db.scrim.update({
          where: { id: scrim.id },
          data: { reminderSentAt: new Date() },
        });
        break;
      }

      case 'TOURNAMENT_CLOSE': {
        await db.tournament.updateMany({
          where: { id: job.targetId, status: 'OPEN' },
          data: { status: 'CLOSED' },
        });
        break;
      }

      case 'IDP_CLEANUP': {
        const dispatch = await db.idpDispatch.findUnique({ where: { id: job.targetId } });
        if (!dispatch || dispatch.status !== 'ACTIVE') break;

        if (this.client.isReady()) {
          const ch = await this.client.channels.fetch(dispatch.channelId).catch(() => null);
          if (ch?.isTextBased() && 'messages' in ch) {
            const msg = await ch.messages.fetch(dispatch.messageId).catch(() => null);
            await msg?.delete().catch(() => undefined);
          }
        }
        await this.client.services.idp.markDeleted(dispatch.id, 'DELETED');
        break;
      }

      case 'REMINDER_FIRE': {
        const reminder = await db.reminder.findUnique({ where: { id: job.targetId } });
        if (!reminder || !reminder.active) break;

        if (this.client.isReady()) {
          const ch = await this.client.channels.fetch(reminder.channelId).catch(() => null);
          if (ch?.isTextBased() && 'send' in ch) {
            await ch.send({
              embeds: [EmbedFactory.info('Scheduled Reminder', reminder.message)],
            });
          }
        }

        const now = new Date();
        if (reminder.intervalMinutes && reminder.intervalMinutes >= 5) {
          const nextRun = new Date(now.getTime() + reminder.intervalMinutes * 60_000);
          await db.$transaction([
            db.reminder.update({
              where: { id: reminder.id },
              data: { lastTriggeredAt: now, remindAt: nextRun },
            }),
            db.scheduledJob.create({
              data: {
                guildId: reminder.guildId,
                jobType: 'REMINDER_FIRE',
                targetId: reminder.id,
                runAt: nextRun,
              },
            }),
          ]);
        } else {
          await db.reminder.update({
            where: { id: reminder.id },
            data: { lastTriggeredAt: now, active: false },
          });
        }
        break;
      }
    }
  }
}
