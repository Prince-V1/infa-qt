import type { PrismaClient } from '@infa-qt/db';
import {
  ACTION_DEFAULT_DISCORD_PERMS,
  PERMISSION_DENIED_MESSAGE,
  PermissionDeniedError,
  ROLE_TEMPLATES,
  type PermissionAction,
} from '@infa-qt/shared';
import { expandEsportsActions } from '../services/UserModPermissionService.js';
import { PermissionFlagsBits } from 'discord.js';

export interface PermissionCheckSubject {
  guildId: string;
  userId: string;
  roleIds: string[];
  isGuildOwner?: boolean;
  discordPermissionsBitfield?: bigint;
}

export class PermissionService {
  private readonly guildCache = new Map<
    string,
    {
      expiresAt: number;
      settings: Awaited<ReturnType<PrismaClient['guildSettings']['findUnique']>>;
      overrides: Map<string, Awaited<ReturnType<PrismaClient['commandPermission']['findUnique']>>>;
      roleGrants: Map<string, Set<string>>;
      userEsportsGrants: Map<string, Set<PermissionAction>>;
    }
  >();

  constructor(
    private readonly db: PrismaClient,
    private readonly botOwnerIds: Set<string> = new Set()
  ) {}

  public invalidateCache(guildId: string): void {
    this.guildCache.delete(guildId);
  }

  private async loadGuildPerms(guildId: string) {
    const cached = this.guildCache.get(guildId);
    if (cached && cached.expiresAt > Date.now()) return cached;

    const [settings, cmdOverrides, grants, userModGrants] = await Promise.all([
      this.db.guildSettings.findUnique({ where: { guildId } }),
      this.db.commandPermission.findMany({ where: { guildId } }),
      this.db.rolePermission.findMany({ where: { guildId }, select: { roleId: true, permission: true } }),
      this.db.userModPermission.findMany({ where: { guildId }, select: { userId: true, permissions: true } }),
    ]);

    const overrides = new Map<string, (typeof cmdOverrides)[number]>();
    for (const o of cmdOverrides) overrides.set(o.action, o);

    const roleGrants = new Map<string, Set<string>>();
    for (const g of grants) {
      let set = roleGrants.get(g.roleId);
      if (!set) {
        set = new Set();
        roleGrants.set(g.roleId, set);
      }
      set.add(g.permission);
    }

    const userEsportsGrants = new Map<string, Set<PermissionAction>>();
    for (const u of userModGrants) {
      const expanded = expandEsportsActions(u.permissions);
      if (expanded.size > 0) userEsportsGrants.set(u.userId, expanded);
    }

    const entry = {
      expiresAt: Date.now() + 2 * 60_000,
      settings,
      overrides,
      roleGrants,
      userEsportsGrants,
    };
    this.guildCache.set(guildId, entry);
    return entry;
  }

  public isBotOwner(userId: string): boolean {
    return this.botOwnerIds.has(userId);
  }

  public async canPerform(
    subject: PermissionCheckSubject,
    action: PermissionAction
  ): Promise<boolean> {
    // 1. Global Bot Owner (OWNER_ID / BOT_OWNER_IDS) — unrestricted global override
    if (this.botOwnerIds.has(subject.userId)) {
      return true;
    }

    // 2. Discord Server Owner & Discord Administrator — server-level management access
    if (subject.isGuildOwner) {
      return true;
    }
    if (
      subject.discordPermissionsBitfield !== undefined &&
      (subject.discordPermissionsBitfield & PermissionFlagsBits.Administrator) ===
        PermissionFlagsBits.Administrator
    ) {
      return true;
    }

    // 3. Cached guild RBAC snapshot (avoids 4 remote DB queries per slash command)
    const { settings, overrides, roleGrants, userEsportsGrants } = await this.loadGuildPerms(subject.guildId);
    const override = overrides.get(action) ?? null;
    const hasRoleGrant = subject.roleIds.some((rid) => roleGrants.get(rid)?.has(action));
    const hasUserEsportsGrant = userEsportsGrants.get(subject.userId)?.has(action) ?? false;

    const userRoles = new Set(subject.roleIds);

    // Explicit deny always takes precedence over non-owner role grants
    if (override?.deniedRoleIds.some((r) => userRoles.has(r))) {
      return false;
    }

    // Configured admin roles grant all server management actions (except never owner-only)
    if (settings?.adminRoleIds.some((r) => userRoles.has(r))) {
      return true;
    }

    // Granular per-user TEsports grant or RolePermission grant
    if (hasUserEsportsGrant || hasRoleGrant) {
      return true;
    }

    // Legacy CommandPermission allow list
    if (override && override.allowedRoleIds.length > 0) {
      if (override.allowedRoleIds.some((r) => userRoles.has(r))) {
        return true;
      }
      if (!override.requireDiscordPerms) {
        return false;
      }
    }

    // Guild manager roles grant all server management actions
    if (settings?.managerRoleIds.some((r) => userRoles.has(r))) {
      return true;
    }

    // Moderator roles grant moderation & report actions
    if (
      (action === 'REPORT_MODERATE' || action === 'AUTOMOD_MANAGE' || action === 'ANNOUNCE_MANAGE') &&
      settings?.moderatorRoleIds.some((r) => userRoles.has(r))
    ) {
      return true;
    }

    // Check default Discord permission flags for the action
    const requiredPerms = ACTION_DEFAULT_DISCORD_PERMS[action];
    if (requiredPerms.length === 0) {
      return true;
    }

    if (subject.discordPermissionsBitfield === undefined) {
      return false;
    }

    return requiredPerms.every(
      (flag) => (subject.discordPermissionsBitfield! & flag) === flag
    );
  }

  public async assertCanPerform(
    subject: PermissionCheckSubject,
    action: PermissionAction
  ): Promise<void> {
    const allowed = await this.canPerform(subject, action);
    if (!allowed) {
      throw new PermissionDeniedError(PERMISSION_DENIED_MESSAGE);
    }
  }

  public async setRolePermissions(
    guildId: string,
    roleId: string,
    permissions: PermissionAction[],
    grantedBy: string
  ): Promise<string[]> {
    const uniquePerms = Array.from(new Set(permissions));
    await this.db.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { guildId, roleId } });
      if (uniquePerms.length > 0) {
        await tx.rolePermission.createMany({
          data: uniquePerms.map((permission) => ({
            guildId,
            roleId,
            permission,
            grantedBy,
          })),
        });
      }
    });
    this.invalidateCache(guildId);
    return uniquePerms;
  }

  public async applyRoleTemplate(
    guildId: string,
    roleId: string,
    templateKey: string,
    grantedBy: string
  ): Promise<PermissionAction[]> {
    const tpl = ROLE_TEMPLATES[templateKey];
    if (!tpl) {
      throw new Error(`Unknown role template: ${templateKey}`);
    }
    return (await this.setRolePermissions(guildId, roleId, tpl.permissions, grantedBy)) as PermissionAction[];
  }

  public async listRolePermissions(guildId: string) {
    const [roles, grants] = await Promise.all([
      this.db.serverRole.findMany({ where: { guildId }, orderBy: { position: 'desc' } }),
      this.db.rolePermission.findMany({ where: { guildId }, orderBy: { createdAt: 'asc' } }),
    ]);

    const grouped = new Map<string, string[]>();
    for (const g of grants) {
      const list = grouped.get(g.roleId) ?? [];
      list.push(g.permission);
      grouped.set(g.roleId, list);
    }

    return {
      roles,
      rolePermissions: Object.fromEntries(grouped.entries()),
    };
  }
}
