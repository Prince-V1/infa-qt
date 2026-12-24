import type { PrismaClient } from '@infa-qt/db';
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

export type TAllowPermKey = (typeof TALLOW_PERMISSIONS)[number]['key'];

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
    const validKeys = new Set<string>(TALLOW_PERMISSIONS.map((p) => p.key));
    const clean = Array.from(new Set(permissions.filter((p) => validKeys.has(p))));

    await this.db.userModPermission.upsert({
      where: { guildId_userId: { guildId, userId } },
      update: { permissions: clean, grantedBy },
      create: { guildId, userId, permissions: clean, grantedBy },
    });
    this.cache.set(this.cacheKey(guildId, userId), { expiresAt: Date.now() + 2 * 60_000, perms: new Set(clean) });
    return clean;
  }

  public async clearPermissions(guildId: string, userId: string): Promise<void> {
    await this.db.userModPermission.deleteMany({ where: { guildId, userId } });
    this.cache.delete(this.cacheKey(guildId, userId));
  }
}
