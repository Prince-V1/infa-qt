import type { Message } from 'discord.js';
import type { PrismaClient } from '@infa-qt/db';

const DEFAULT_OWNER_EMOJI = '👑';

export class AutoReactionService {
  private readonly cache = new Map<string, { expiresAt: number; ownerEnabled: boolean; map: Map<string, string> }>();

  constructor(
    private readonly db: PrismaClient,
    private readonly botOwnerIds: Set<string> = new Set()
  ) {}

  public invalidateCache(guildId: string): void {
    this.cache.delete(guildId);
  }

  private async loadGuildMap(guildId: string) {
    const cached = this.cache.get(guildId);
    if (cached && cached.expiresAt > Date.now()) return cached;

    const [settings, rows] = await Promise.all([
      this.db.guildSettings.findUnique({ where: { guildId }, select: { ownerAutoReactEnabled: true } }).catch(() => null),
      this.db.autoReaction.findMany({ where: { guildId, enabled: true } }).catch(() => []),
    ]);

    const map = new Map<string, string>();
    for (const r of rows) {
      map.set(r.targetUserId, r.emoji);
    }
    const entry = {
      expiresAt: Date.now() + 5 * 60_000,
      ownerEnabled: settings?.ownerAutoReactEnabled ?? true,
      map,
    };
    this.cache.set(guildId, entry);
    return entry;
  }

  public async getMatchingEmojis(guildId: string, mentionedUserIds: string[]): Promise<string[]> {
    if (mentionedUserIds.length === 0) return [];
    const { ownerEnabled, map } = await this.loadGuildMap(guildId);

    const emojis = new Set<string>();
    for (const uid of mentionedUserIds) {
      const custom = map.get(uid);
      if (custom) {
        emojis.add(custom);
      } else if (ownerEnabled && this.botOwnerIds.has(uid)) {
        emojis.add(DEFAULT_OWNER_EMOJI);
      }
    }
    return [...emojis];
  }

  public async handleMessage(message: Message): Promise<void> {
    if (!message.guildId || message.author.bot) return;
    if (message.mentions.users.size === 0) return;

    const emojis = await this.getMatchingEmojis(message.guildId, [...message.mentions.users.keys()]);
    for (const emoji of emojis) {
      await message.react(emoji).catch(() => undefined);
    }
  }

  public async setReaction(guildId: string, targetUserId: string, emoji: string, actorId: string) {
    const cleaned = emoji.trim().slice(0, 64);
    const row = await this.db.autoReaction.upsert({
      where: { guildId_targetUserId: { guildId, targetUserId } },
      update: { emoji: cleaned, enabled: true, createdBy: actorId },
      create: { guildId, targetUserId, emoji: cleaned, enabled: true, createdBy: actorId },
    });
    this.invalidateCache(guildId);
    return row;
  }

  public async removeReaction(guildId: string, targetUserId: string): Promise<boolean> {
    const res = await this.db.autoReaction.deleteMany({ where: { guildId, targetUserId } });
    this.invalidateCache(guildId);
    return res.count > 0;
  }

  public async listReactions(guildId: string) {
    return this.db.autoReaction.findMany({ where: { guildId, enabled: true }, orderBy: { createdAt: 'asc' } });
  }

  public async setOwnerDefaultEnabled(guildId: string, enabled: boolean): Promise<void> {
    await this.db.guildSettings.upsert({
      where: { guildId },
      update: { ownerAutoReactEnabled: enabled },
      create: { guildId, ownerAutoReactEnabled: enabled },
    });
    this.invalidateCache(guildId);
  }
}
