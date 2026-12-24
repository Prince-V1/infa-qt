import type { PrismaClient, TeamMemberRole } from '@infa-qt/db';
import { NotFoundError, TeamNameSchema, ValidationError } from '@infa-qt/shared';
import type { AuditService } from './AuditService.js';
import { normalizeTeamName } from './ScrimService.js';

export class EsportsProfileService {
  constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditService
  ) {}

  public async upsertTeam(params: {
    guildId: string;
    name: string;
    tag?: string;
    iglUserId: string;
    contactInfo?: string;
    rosterIgns?: string[];
  }) {
    const cleanName = TeamNameSchema.parse(params.name);
    const normalizedName = normalizeTeamName(cleanName);

    const team = await this.db.team.upsert({
      where: { guildId_normalizedName: { guildId: params.guildId, normalizedName } },
      create: {
        guildId: params.guildId,
        name: cleanName,
        normalizedName,
        tag: params.tag?.trim(),
        iglUserId: params.iglUserId,
        contactInfo: params.contactInfo?.trim(),
      },
      update: {
        name: cleanName,
        ...(params.tag !== undefined ? { tag: params.tag.trim() } : {}),
        iglUserId: params.iglUserId,
        ...(params.contactInfo !== undefined ? { contactInfo: params.contactInfo.trim() } : {}),
      },
    });

    if (params.rosterIgns && params.rosterIgns.length > 0) {
      for (let i = 0; i < params.rosterIgns.length; i++) {
        const ign = params.rosterIgns[i]!.trim();
        if (ign.length < 2) continue;
        const role: TeamMemberRole = i === 0 ? 'IGL' : i >= 4 ? 'SUBSTITUTE' : 'ASSAULTER';
        await this.db.teamMember.upsert({
          where: { teamId_ign: { teamId: team.id, ign } },
          create: {
            teamId: team.id,
            ign,
            role,
          },
          update: { role },
        });
      }
    }

    await this.audit.log({
      guildId: params.guildId,
      actorId: params.iglUserId,
      action: 'TEAM_PROFILE_UPSERTED',
      module: 'teams',
      targetId: team.id,
      metadata: { name: team.name },
    });

    return this.db.team.findUniqueOrThrow({
      where: { id: team.id },
      include: { roster: true },
    });
  }

  public async getTeam(guildId: string, nameOrId: string) {
    const norm = normalizeTeamName(nameOrId);
    const team = await this.db.team.findFirst({
      where: {
        guildId,
        OR: [{ id: nameOrId }, { normalizedName: norm }],
      },
      include: { roster: true },
    });
    if (!team) throw new NotFoundError(`Team "${nameOrId}" not found.`);
    return team;
  }

  public async verifyTeam(guildId: string, nameOrId: string, actorId: string, verified = true) {
    const team = await this.getTeam(guildId, nameOrId);
    const updated = await this.db.team.update({
      where: { id: team.id },
      data: {
        verified,
        verifiedBy: verified ? actorId : null,
        verifiedAt: verified ? new Date() : null,
      },
    });
    await this.audit.log({
      guildId,
      actorId,
      action: verified ? 'TEAM_VERIFIED' : 'TEAM_UNVERIFIED',
      module: 'teams',
      targetId: team.id,
    });
    return updated;
  }

  public async upsertPlayerProfile(params: {
    guildId: string;
    userId: string;
    username: string;
    ign: string;
    inGameId?: string;
  }) {
    if (params.ign.trim().length < 2) {
      throw new ValidationError('In-game name (IGN) must be at least 2 characters.');
    }

    await this.db.user.upsert({
      where: { id: params.userId },
      create: { id: params.userId, username: params.username },
      update: { username: params.username },
    });

    const profile = await this.db.playerProfile.upsert({
      where: { guildId_userId: { guildId: params.guildId, userId: params.userId } },
      create: {
        guildId: params.guildId,
        userId: params.userId,
        ign: params.ign.trim(),
        inGameId: params.inGameId?.trim(),
      },
      update: {
        ign: params.ign.trim(),
        ...(params.inGameId !== undefined ? { inGameId: params.inGameId.trim() } : {}),
      },
    });

    return profile;
  }

  public async getPlayerProfile(guildId: string, userId: string) {
    const profile = await this.db.playerProfile.findUnique({
      where: { guildId_userId: { guildId, userId } },
      include: { user: true },
    });
    if (!profile) {
      throw new NotFoundError('Player profile not found. Register one with `/player register`.');
    }
    return profile;
  }

  public async verifyPlayer(guildId: string, userId: string, actorId: string, verified = true) {
    const profile = await this.db.playerProfile.findUnique({
      where: { guildId_userId: { guildId, userId } },
    });
    if (!profile) {
      throw new NotFoundError('Player has not created a profile yet.');
    }
    const updated = await this.db.playerProfile.update({
      where: { id: profile.id },
      data: {
        verified,
        verifiedBy: verified ? actorId : null,
        verifiedAt: verified ? new Date() : null,
      },
    });
    await this.audit.log({
      guildId,
      actorId,
      action: verified ? 'PLAYER_VERIFIED' : 'PLAYER_UNVERIFIED',
      module: 'players',
      targetId: profile.id,
      metadata: { userId },
    });
    return updated;
  }

  public async getTeamLeaderboard(guildId: string, limit = 10) {
    return this.db.team.findMany({
      where: { guildId },
      orderBy: [{ totalPoints: 'desc' }, { wwcdCount: 'desc' }, { totalFinishes: 'desc' }],
      take: Math.min(Math.max(limit, 1), 25),
    });
  }

  public async getPlayerLeaderboard(guildId: string, limit = 10) {
    return this.db.playerProfile.findMany({
      where: { guildId },
      orderBy: [{ totalPoints: 'desc' }, { totalFinishes: 'desc' }, { wwcdCount: 'desc' }],
      take: Math.min(Math.max(limit, 1), 25),
    });
  }
}
