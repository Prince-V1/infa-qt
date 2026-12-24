import type { PanelMode, Prisma, PrismaClient } from '@infa-qt/db';
import { ConflictError, NotFoundError, PermissionDeniedError, ValidationError } from '@infa-qt/shared';
import type { AuditService } from './AuditService.js';

export class RegistrationPanelService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService
  ) {}

  public async createPanel(params: {
    guildId: string;
    title: string;
    description: string;
    mode: PanelMode;
    emoji?: string;
    maxEntries: number;
    allowedRoleIds?: string[];
    autoRoleId?: string;
    customConfirmMessage?: string;
    channelId: string;
    linkedScrimId?: string;
    linkedTournamentId?: string;
    createdBy: string;
  }) {
    if (params.maxEntries < 1 || params.maxEntries > 500) {
      throw new ValidationError('Max entries must be between 1 and 500.');
    }

    const panel = await this.db.registrationPanel.create({
      data: {
        guildId: params.guildId,
        title: params.title.trim(),
        description: params.description.trim(),
        mode: params.mode,
        emoji: params.emoji ?? '✅',
        maxEntries: params.maxEntries,
        allowedRoleIds: params.allowedRoleIds ?? [],
        autoRoleId: params.autoRoleId,
        customConfirmMessage: params.customConfirmMessage,
        channelId: params.channelId,
        linkedScrimId: params.linkedScrimId,
        linkedTournamentId: params.linkedTournamentId,
        createdBy: params.createdBy,
        status: 'ACTIVE',
      },
    });

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.createdBy,
      action: 'REG_PANEL_CREATED',
      module: 'scrims',
      targetId: panel.id,
      metadata: { title: panel.title, mode: panel.mode, maxEntries: panel.maxEntries },
    });

    return panel;
  }

  public async attachMessageId(panelId: string, messageId: string) {
    return this.db.registrationPanel.update({
      where: { id: panelId },
      data: { messageId },
    });
  }

  public async joinPanel(params: {
    panelId: string;
    userId: string;
    memberRoleIds?: string[];
    teamName?: string;
  }) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "RegistrationPanel" WHERE id = ${params.panelId} FOR UPDATE`;

      const panel = await tx.registrationPanel.findUnique({
        where: { id: params.panelId },
        include: { _count: { select: { entries: true } } },
      });
      if (!panel) {
        throw new NotFoundError('Registration panel not found.');
      }
      if (panel.status !== 'ACTIVE') {
        throw new ConflictError('This registration panel is closed.');
      }

      if (
        panel.allowedRoleIds.length > 0 &&
        !panel.allowedRoleIds.some((r) => params.memberRoleIds?.includes(r))
      ) {
        throw new PermissionDeniedError('You do not hold an eligible role for this registration panel.');
      }

      const existing = await tx.registrationPanelEntry.findUnique({
        where: { panelId_userId: { panelId: params.panelId, userId: params.userId } },
      });
      if (existing) {
        throw new ConflictError('You are already registered on this panel.');
      }

      if (panel._count.entries >= panel.maxEntries) {
        throw new ConflictError('This registration panel has reached its entry limit.');
      }

      const entry = await tx.registrationPanelEntry.create({
        data: {
          panelId: params.panelId,
          userId: params.userId,
          teamName: params.teamName?.trim(),
          metadata: {} as Prisma.InputJsonValue,
        },
      });

      return {
        panel,
        entry,
        count: panel._count.entries + 1,
      };
    });
  }

  public async leavePanel(panelId: string, userId: string) {
    const existing = await this.db.registrationPanelEntry.findUnique({
      where: { panelId_userId: { panelId, userId } },
      include: { panel: true },
    });
    if (!existing) {
      throw new NotFoundError('You do not have an active registration on this panel.');
    }

    await this.db.registrationPanelEntry.delete({
      where: { id: existing.id },
    });

    const remaining = await this.db.registrationPanelEntry.count({ where: { panelId } });
    return { panel: existing.panel, remaining };
  }

  public async closePanel(guildId: string, panelId: string, actorId: string) {
    const panel = await this.db.registrationPanel.findUnique({ where: { id: panelId } });
    if (!panel || panel.guildId !== guildId) {
      throw new NotFoundError('Registration panel not found.');
    }
    const updated = await this.db.registrationPanel.update({
      where: { id: panelId },
      data: { status: 'CLOSED' },
    });
    await this.audit.log({
      guildId,
      actorId,
      action: 'REG_PANEL_CLOSED',
      module: 'scrims',
      targetId: panelId,
    });
    return updated;
  }

  public async getPanelWithCount(panelId: string) {
    return this.db.registrationPanel.findUnique({
      where: { id: panelId },
      include: {
        entries: { orderBy: { createdAt: 'asc' } },
      },
    });
  }
}
