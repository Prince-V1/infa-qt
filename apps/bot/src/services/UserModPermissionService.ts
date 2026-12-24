import type { PrismaClient } from '@infa-qt/db';
import { ROLE_TEMPLATES, type PermissionAction } from '@infa-qt/shared';
import { PermissionFlagsBits, type Guild, type GuildMember } from 'discord.js';

export const TALLOW_PERMISSIONS = [
  { key: 'BAN', label: 'Ban Members', description: 'Use Tban / /tban to ban members' },
  { key: 'KICK', label: 'Kick Members', description: 'Use Tkick / /tkick to kick members' },
  { key: 'TIMEOUT', label: 'Timeout Members', description: 'Use Ttimeout / Tuntimeout' },
  { key: 'PRUNE', label: 'Prune Members', description: 'Use Tprune to remove inactive members' },
  { key: 'BOT_ADD', label: 'Allow Bot Add', description: 'Authorized to invite bots without security alert' },
  { key: 'SERVER_UPDATE', label: 'Server Update', description: 'Update server configuration & settings' },
  { key: 'ROLE_CREATE', label: 'Role Create', description: 'Create new Discord roles via Trole create' },
  { key: 'ROLE_UPDATE', label: 'Role Update / Assign', description: 'Assign, remove & update roles via Trole / Troles' },
  { key: 'ROLE_DELETE', label: 'Role Delete', description: 'Delete Discord roles via Trole delete' },
  { key: 'MENTION_EVERYONE', label: 'Mention @everyone', description: 'Allowed to send @everyone / @here pings' },
  { key: 'CHANNEL_MANAGE', label: 'Lock / Clear Channels', description: 'Use Tlock, Tunlock, Tclear, Tclearall' },
  { key: 'VC_CONTROL', label: 'Voice Stay Control', description: 'Use Tjoinvc, Tleavevc, /vc join|leave' },
] as const;

export const ESPORTS_ROLE_OPTIONS = [
  {
    key: 'ESPORTS_TOURNAMENT_MANAGER',
    templateKey: 'TOURNAMENT_MANAGER',
    label: 'Tournament Manager',
    description: 'Create/edit tournaments, results, points tables & slots',
  },
  {
    key: 'ESPORTS_SCRIM_MANAGER',
    templateKey: 'SCRIM_MANAGER',
    label: 'Scrim Manager',
    description: 'Create/edit scrims, slots, teams & share room IDP',
  },
  {
    key: 'ESPORTS_SLOT_MANAGER',
    templateKey: 'SLOT_MANAGER',
    label: 'Slot Manager',
    description: 'Create, assign, swap, lock, reserve & export slots',
  },
  {
    key: 'ESPORTS_VERIFICATION_MANAGER',
    templateKey: 'VERIFICATION_MANAGER',
    label: 'Verification Manager',
    description: 'View pending SS, approve/reject & setup campaigns',
  },
  {
    key: 'ESPORTS_MODERATOR',
    templateKey: 'MODERATOR',
    label: 'Moderator',
    description: 'Manage reports, announcements & AutoMod',
  },
] as const;

export type TAllowPermKey = (typeof TALLOW_PERMISSIONS)[number]['key'];
export type EsportsPermKey = (typeof ESPORTS_ROLE_OPTIONS)[number]['key'];

export function expandEsportsActions(grants: Iterable<string>): Set<PermissionAction> {
  const expanded = new Set<PermissionAction>();
  for (const key of grants) {
    const opt = ESPORTS_ROLE_OPTIONS.find((e) => e.key === key);
    if (!opt) continue;
    const tpl = ROLE_TEMPLATES[opt.templateKey];
    if (!tpl) continue;
    for (const action of tpl.permissions) expanded.add(action);
  }
  return expanded;
}

export class UserModPermissionService {
  private readonly cache = new Map<string, { expiresAt: number; perms: Set<string> }>();

  constructor(
    private readonly db: PrismaClient,
    private readonly botOwnerIds: Set<string> = new Set()
  ) {}

  private cacheKey(guildId: string, userId: string): string {
    return `${guildId}:${userId}`;
  }

  public isStrictAdmin(guild: Guild, userId: string, member?: GuildMember | null, bitfield?: bigint): boolean {
    if (this.botOwnerIds.has(userId)) return true;
    if (guild.ownerId === userId) return true;
    if (bitfield !== undefined && (bitfield & PermissionFlagsBits.Administrator) === PermissionFlagsBits.Administrator) {
      return true;
    }
    if (member?.permissions.has(PermissionFlagsBits.Administrator)) return true;
    return false;
  }

  public async getUserGrants(guildId: string, userId: string): Promise<Set<string>> {
    const k = this.cacheKey(guildId, userId);
    const hit = this.cache.get(k);
    if (hit && hit.expiresAt > Date.now()) return hit.perms;

    const row = await this.db.userModPermission
      .findUnique({ where: { guildId_userId: { guildId, userId } } })
      .catch(() => null);
    const perms = new Set(row?.permissions ?? []);
    this.cache.set(k, { expiresAt: Date.now() + 2 * 60_000, perms });
    return perms;
  }

  public async hasPermission(
    guild: Guild,
    userId: string,
    perm: TAllowPermKey,
    member?: GuildMember | null,
    bitfield?: bigint
  ): Promise<boolean> {
    if (this.isStrictAdmin(guild, userId, member, bitfield)) return true;
    const grants = await this.getUserGrants(guild.id, userId);
    return grants.has(perm);
  }

  public async setPermissions(guildId: string, userId: string, permissions: string[], grantedBy: string): Promise<string[]> {
    // Preserve any existing ESPORTS_* grants when updating Tallow moderation permissions
    const existing = await this.getUserGrants(guildId, userId);
    const preservedEsports = [...existing].filter((k) => k.startsWith('ESPORTS_'));
    const validKeys = new Set<string>(TALLOW_PERMISSIONS.map((p) => p.key));
    const selectedMod = permissions.filter((p) => validKeys.has(p));
    const merged = Array.from(new Set([...preservedEsports, ...selectedMod]));

    await this.db.userModPermission.upsert({
      where: { guildId_userId: { guildId, userId } },
      update: { permissions: merged, grantedBy },
      create: { guildId, userId, permissions: merged, grantedBy },
    });
    this.cache.set(this.cacheKey(guildId, userId), { expiresAt: Date.now() + 2 * 60_000, perms: new Set(merged) });
    return selectedMod;
  }

  public async setEsportsPermissions(guildId: string, userId: string, esportsKeys: string[], grantedBy: string): Promise<string[]> {
    // Preserve any existing Tallow moderation permissions when updating TEsports roles
    const existing = await this.getUserGrants(guildId, userId);
    const preservedMod = [...existing].filter((k) => !k.startsWith('ESPORTS_'));
    const validKeys = new Set<string>(ESPORTS_ROLE_OPTIONS.map((p) => p.key));
    const selectedEsports = esportsKeys.filter((p) => validKeys.has(p));
    const merged = Array.from(new Set([...preservedMod, ...selectedEsports]));

    await this.db.userModPermission.upsert({
      where: { guildId_userId: { guildId, userId } },
      update: { permissions: merged, grantedBy },
      create: { guildId, userId, permissions: merged, grantedBy },
    });
    this.cache.set(this.cacheKey(guildId, userId), { expiresAt: Date.now() + 2 * 60_000, perms: new Set(merged) });
    return selectedEsports;
  }

  public async clearEsportsPermissions(guildId: string, userId: string): Promise<void> {
    const existing = await this.getUserGrants(guildId, userId);
    const remaining = [...existing].filter((k) => !k.startsWith('ESPORTS_'));
    if (remaining.length === 0) {
      await this.clearPermissions(guildId, userId);
      return;
    }
    await this.db.userModPermission.update({
      where: { guildId_userId: { guildId, userId } },
      data: { permissions: remaining },
    });
    this.cache.set(this.cacheKey(guildId, userId), { expiresAt: Date.now() + 2 * 60_000, perms: new Set(remaining) });
  }

  public async clearPermissions(guildId: string, userId: string): Promise<void> {
    await this.db.userModPermission.deleteMany({ where: { guildId, userId } });
    this.cache.delete(this.cacheKey(guildId, userId));
  }
}
