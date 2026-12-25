import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildChannel,
  type Message,
  type OverwriteResolvable,
  type Role,
  type TextChannel,
} from 'discord.js';
import type { Prisma, PrismaClient } from '@infa-qt/db';
import { hammingDistanceHex } from '@infa-qt/shared';
import sharp from 'sharp';
import { createWorker, PSM } from 'tesseract.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import { computeImageHashes, type SocialOcrExtractor } from './SocialVerificationService.js';

export type SsTargetPlatform = 'INSTAGRAM' | 'YOUTUBE';

export interface SsVerifyTarget {
  platform: SsTargetPlatform;
  target: string; // handle/username without leading @
}

export interface SsChannelConfigCache {
  expiresAt: number;
  ssVerifyRoleId: string | null;
  confirmedTeamRoleId: string | null;
  verifyHereChannelId: string | null;
  confirmedTeamsChannelId: string | null;
  targets: SsVerifyTarget[];
  requiredCount: number;
}

export interface SsVerifyEvaluationOutput {
  status: 'MATCHED' | 'ALREADY_VERIFIED_TARGET' | 'DUPLICATE' | 'NO_TARGETS' | 'REJECTED';
  matchedTarget?: SsVerifyTarget;
  matchedKey?: string;
  reason: string;
}

export interface SsMatchChecks {
  hasPlatform: boolean;
  hasUsername: boolean;
  hasEvidence: boolean;
  passes: boolean;
}

export function normalizeTargetKey(t: SsVerifyTarget): string {
  const clean = t.target.toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ').trim();
  return `${t.platform.toLowerCase()}:${clean}`;
}

export function parseTargetInput(raw: string): SsVerifyTarget | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;

  let platform: SsTargetPlatform = 'INSTAGRAM';
  if (/^yt:/i.test(trimmed)) {
    platform = 'YOUTUBE';
    trimmed = trimmed.slice(3).trim();
  } else if (/^ig:/i.test(trimmed) || /^insta:/i.test(trimmed)) {
    platform = 'INSTAGRAM';
    trimmed = trimmed.replace(/^(ig|insta):/i, '').trim();
  } else if (/youtube\.com|youtu\.be/i.test(trimmed)) {
    platform = 'YOUTUBE';
    const match = trimmed.match(/youtube\.com\/(?:@|c\/|channel\/|user\/)?([^/?#\s]+)/i);
    if (match?.[1]) trimmed = match[1];
  } else if (/instagram\.com/i.test(trimmed)) {
    platform = 'INSTAGRAM';
    const match = trimmed.match(/instagram\.com\/([^/?#\s]+)/i);
    if (match?.[1]) trimmed = match[1];
  }

  trimmed = trimmed.replace(/^@+/, '').replace(/\/+$/, '').trim();
  if (trimmed.length < 2) return null;
  return { platform, target: trimmed };
}

export function parseStoredTargets(raw: unknown): SsVerifyTarget[] {
  if (!Array.isArray(raw)) return [];
  const out: SsVerifyTarget[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { platform?: unknown; target?: unknown };
    const platform: SsTargetPlatform = obj.platform === 'YOUTUBE' ? 'YOUTUBE' : 'INSTAGRAM';
    const target = typeof obj.target === 'string' ? obj.target.replace(/^@+/, '').trim() : '';
    if (target.length < 2) continue;
    const parsed: SsVerifyTarget = { platform, target };
    const key = normalizeTargetKey(parsed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
  }
  return out;
}

export function formatTargetsList(targets: SsVerifyTarget[]): string {
  if (targets.length === 0) return '*No target accounts configured yet.*';
  return targets
    .map((t, i) => {
      const icon = t.platform === 'YOUTUBE' ? 'YouTube' : 'Instagram';
      return `${i + 1}. **${icon}** — \`@${t.target}\``;
    })
    .join('\n');
}

function normalizeConfusables(s: string): string {
  return s
    .toLowerCase()
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/[0]/g, 'o')
    .replace(/[1|!]/g, 'l')
    .replace(/[$5]/g, 's')
    .replace(/[@._\-`'"~,;:()\[\]{}<>\\/]/g, '')
    .trim();
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]!;
  }
  return prev[b.length]!;
}

/**
 * Smart fuzzy matcher built for real Android/iPhone Instagram & YouTube screenshots.
 * Handles dark-mode/glyph misreads (e.g. "Foliowing", "Followlng", "1nfaw_esp0rts")
 * while strictly rejecting plain "Follow", "Followers", and "Subscribe" (unfollowed pages).
 */
export function matchTargetFromOcrText(
  target: SsVerifyTarget,
  rawText: string,
  confidence: number
): SsMatchChecks {
  const lower = rawText.toLowerCase();
  const compact = lower.replace(/[^a-z0-9]/g, '');
  const confusableCompact = normalizeConfusables(lower).replace(/[^a-z0-9]/g, '');
  const tokens = lower
    .split(/[^a-z0-9_]+/)
    .map((w) => w.trim())
    .filter(Boolean);

  // 1. Target username detection (exact, separator-free, confusable-normalized, or fuzzy sliding window)
  const rawHandle = target.target.toLowerCase().replace(/^@/, '').trim();
  const handleCompact = rawHandle.replace(/[^a-z0-9]/g, '');
  const handleConfusable = normalizeConfusables(rawHandle).replace(/[^a-z0-9]/g, '');

  let hasUsername =
    handleCompact.length >= 2 &&
    (lower.includes(rawHandle) ||
      compact.includes(handleCompact) ||
      (handleConfusable.length >= 3 && confusableCompact.includes(handleConfusable)));

  if (!hasUsername && handleConfusable.length >= 4) {
    const maxDist = handleConfusable.length >= 7 ? 2 : 1;
    // Check single tokens and joined consecutive token pairs (handles spaces inserted around "_" or ".")
    const candidates: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const t1 = normalizeConfusables(tokens[i]!).replace(/[^a-z0-9]/g, '');
      if (t1.length >= 3) candidates.push(t1);
      if (i + 1 < tokens.length) {
        const t2 = normalizeConfusables(tokens[i]! + tokens[i + 1]!).replace(/[^a-z0-9]/g, '');
        if (t2.length >= 4) candidates.push(t2);
      }
      if (i + 2 < tokens.length) {
        const t3 = normalizeConfusables(tokens[i]! + tokens[i + 1]! + tokens[i + 2]!).replace(/[^a-z0-9]/g, '');
        if (t3.length >= 5) candidates.push(t3);
      }
    }
    for (const c of candidates) {
      if (Math.abs(c.length - handleConfusable.length) <= maxDist && editDistance(c, handleConfusable) <= maxDist) {
        hasUsername = true;
        break;
      }
    }
  }

  // 2. Follow / Subscribe proof (rejects plain "Follow", "Followers", "Subscribe", "Subscribers")
  let hasEvidence = false;
  if (target.platform === 'INSTAGRAM') {
    const exactVariants = [
      'following',
      'followlng',
      'foliowing',
      'folowing',
      'followinq',
      'folloving',
      'fo11owing',
      'f0llowing',
      'follovving',
      'follwing',
      'requested',
      'reqvested',
      'reouested',
    ];
    if (exactVariants.some((v) => compact.includes(v))) {
      hasEvidence = true;
    } else {
      for (const w of tokens) {
        if (w.length < 7 || w.length > 11) continue;
        if (w.startsWith('follower')) continue; // NEVER let "followers" count as "following"
        const n = w.replace(/0/g, 'o').replace(/[1|!]/g, 'l').replace(/q/g, 'g');
        if (
          n.startsWith('f') &&
          (n.endsWith('ng') || n.endsWith('nq') || n.endsWith('ed')) &&
          (editDistance(n, 'following') <= 2 || editDistance(n, 'requested') <= 2)
        ) {
          hasEvidence = true;
          break;
        }
      }
    }
  } else {
    const ytVariants = ['subscribed', 'subscrlbed', 'subscrbed', 'subscnbed', 'subscrlbed'];
    if (ytVariants.some((v) => compact.includes(v))) {
      hasEvidence = true;
    } else {
      for (const w of tokens) {
        if (w.length < 8 || w.length > 12) continue;
        if (w.startsWith('subscriber')) continue; // NEVER let "subscribers" count as "subscribed"
        const n = w.replace(/0/g, 'o').replace(/[1|!]/g, 'l');
        if (n.startsWith('sub') && n.endsWith('ed') && editDistance(n, 'subscribed') <= 2) {
          hasEvidence = true;
          break;
        }
      }
    }
  }

  // 3. Platform indicator check
  const igKeywords = [
    'followers',
    'follower',
    'following',
    'follow',
    'posts',
    'post',
    'message',
    'messaqe',
    'reels',
    'reel',
    'threads',
    'instagram',
    'profile',
    'highlights',
    'followed',
    'mutual',
    'contact',
    'email',
  ];
  const ytKeywords = [
    'subscribed',
    'subscribe',
    'subscribers',
    'subscriber',
    'videos',
    'shorts',
    'playlists',
    'youtube',
    'channel',
    'community',
    'home',
  ];
  const pKeys = target.platform === 'YOUTUBE' ? ytKeywords : igKeywords;
  const hasPlatform = pKeys.some((kw) => lower.includes(kw)) || hasEvidence;

  // Dark-mode mobile screenshots often report low overall confidence (25-40) because of photos in the grid
  // even when the handle + "Following" button text are read cleanly.
  const readable = confidence >= 25 && rawText.trim().length >= 6;
  return {
    hasPlatform,
    hasUsername,
    hasEvidence,
    passes: readable && hasPlatform && hasUsername && hasEvidence,
  };
}

export interface DualPassOcrExtractor extends SocialOcrExtractor {
  warmup?(): void;
  extractTextPass?(imageBuffer: Buffer, pass: 'primary' | 'sparse'): Promise<{ text: string; confidence: number }>;
}

/**
 * Persistent, serialized, dual-pass Tesseract OCR engine tuned for Render Free (512 MB RAM).
 * - Automatically detects dark-mode screenshots (mean luminance < 128) and inverts them to black-on-white.
 * - Pass 1: crisp lossless PNG (width 1150, sharpened, PSM.AUTO).
 * - Pass 2 (fallback only if Pass 1 didn't match): binarized high-contrast PNG (width 1300, PSM.SPARSE_TEXT)
 *   to catch isolated UI pill buttons like "Following" and small handles.
 */
export class SerializedTesseractExtractor implements DualPassOcrExtractor {
  private chain: Promise<unknown> = Promise.resolve();
  private workerPromise: Promise<Awaited<ReturnType<typeof createWorker>>> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleMs = 10 * 60_000;

  private getWorker(): Promise<Awaited<ReturnType<typeof createWorker>>> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (!this.workerPromise) {
      this.workerPromise = createWorker('eng').catch((err) => {
        this.workerPromise = null;
        throw err;
      });
    }
    return this.workerPromise;
  }

  private scheduleIdleRelease(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      const wp = this.workerPromise;
      this.workerPromise = null;
      this.idleTimer = null;
      if (wp) {
        void wp.then((w) => w.terminate()).catch(() => undefined);
      }
    }, this.idleMs);
    this.idleTimer.unref?.();
  }

  public warmup(): void {
    this.chain = this.chain
      .then(() => this.getWorker())
      .then(() => this.scheduleIdleRelease())
      .catch(() => undefined);
  }

  private async preprocess(imageBuffer: Buffer, pass: 'primary' | 'sparse'): Promise<Buffer> {
    const meta = await sharp(imageBuffer).metadata();
    const targetWidth = pass === 'primary' ? (meta.width && meta.width < 650 ? 950 : 1150) : 1300;
    const grayStats = await sharp(imageBuffer).grayscale().stats();
    const meanLum = grayStats.channels[0]?.mean ?? 200;
    const isDarkMode = meanLum < 128;

    let pipe = sharp(imageBuffer)
      .resize({ width: targetWidth, withoutEnlargement: meta.width ? meta.width >= targetWidth : true })
      .grayscale();

    if (isDarkMode) {
      // Invert white-on-black dark-mode Instagram/YouTube into crisp black-on-white for LSTM OCR
      pipe = pipe.negate({ alpha: false });
    }

    if (pass === 'primary') {
      return pipe.normalize().sharpen({ sigma: 0.9 }).png({ compressionLevel: 1 }).toBuffer();
    }
    // Pass 2: high-contrast binarized image makes grey pill buttons ("Following") pop razor-sharp
    return pipe.linear(1.3, -25).threshold(168).png({ compressionLevel: 1 }).toBuffer();
  }

  public extractTextPass(
    imageBuffer: Buffer,
    pass: 'primary' | 'sparse'
  ): Promise<{ text: string; confidence: number }> {
    const task = this.chain.then(async () => {
      const preprocessed = await this.preprocess(imageBuffer, pass);
      let worker: Awaited<ReturnType<typeof createWorker>>;
      try {
        worker = await this.getWorker();
        await worker.setParameters({
          tessedit_pageseg_mode: pass === 'primary' ? PSM.AUTO : PSM.SPARSE_TEXT,
        });
        const result = await worker.recognize(preprocessed);
        this.scheduleIdleRelease();
        return {
          text: result.data.text ?? '',
          confidence: Math.round((result.data.confidence ?? 0) * 100) / 100,
        };
      } catch (err) {
        const old = this.workerPromise;
        this.workerPromise = null;
        if (old) {
          void old.then((w) => w.terminate()).catch(() => undefined);
        }
        throw err;
      }
    });
    this.chain = task.catch(() => undefined);
    return task;
  }

  public extractText(imageBuffer: Buffer): Promise<{ text: string; confidence: number }> {
    return this.extractTextPass(imageBuffer, 'primary');
  }
}

export class SsChannelVerifyService {
  private readonly cache = new Map<string, SsChannelConfigCache>();
  public readonly extractor: DualPassOcrExtractor;
  private readonly openaiApiKey?: string;
  private readonly geminiApiKey?: string;

  constructor(
    private readonly db: PrismaClient,
    options?: {
      extractor?: DualPassOcrExtractor;
      openaiApiKey?: string;
      geminiApiKey?: string;
    }
  ) {
    this.extractor = options?.extractor ?? new SerializedTesseractExtractor();
    this.openaiApiKey = options?.openaiApiKey;
    this.geminiApiKey = options?.geminiApiKey;
  }

  public invalidateCache(guildId: string): void {
    this.cache.delete(guildId);
  }

  private async getConfig(guildId: string): Promise<SsChannelConfigCache> {
    const hit = this.cache.get(guildId);
    if (hit && hit.expiresAt > Date.now()) return hit;

    const s = await this.db.guildSettings.findUnique({ where: { guildId } }).catch(() => null);
    const targets = parseStoredTargets(s?.ssVerifyTargets);
    const defaultCount = targets.length === 1 ? 4 : Math.max(targets.length, 4);
    const requiredCount =
      typeof s?.ssVerifyRequiredCount === 'number' && s.ssVerifyRequiredCount >= 1
        ? s.ssVerifyRequiredCount
        : defaultCount;
    const data: SsChannelConfigCache = {
      expiresAt: Date.now() + 5 * 60_000,
      ssVerifyRoleId: s?.ssVerifyRoleId ?? null,
      confirmedTeamRoleId: s?.confirmedTeamRoleId ?? null,
      verifyHereChannelId: s?.verifyHereChannelId ?? null,
      confirmedTeamsChannelId: s?.confirmedTeamsChannelId ?? null,
      targets,
      requiredCount,
    };
    this.cache.set(guildId, data);
    return data;
  }

  private async createChildWithFallback(
    guild: Guild,
    parentId: string,
    primaryName: string,
    fallbackName: string,
    topic: string,
    overwrites: OverwriteResolvable[] | undefined,
    actorId: string
  ): Promise<TextChannel> {
    const tryCreate = async (name: string) => {
      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          return (await guild.channels.create({
            name,
            type: ChannelType.GuildText,
            parent: parentId,
            topic,
            ...(overwrites ? { permissionOverwrites: overwrites } : {}),
            reason: `INFA QT SS Verification setup by ${actorId}`,
          })) as TextChannel;
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (attempt < 4 && msg.includes('CHANNEL_PARENT_INVALID')) {
            await new Promise((r) => setTimeout(r, 700 * attempt));
            continue;
          }
          throw err;
        }
      }
      throw new Error(`Could not create #${name}`);
    };

    try {
      return await tryCreate(primaryName);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('CHANNEL_NAME') || msg.includes('Invalid Form Body')) {
        return tryCreate(fallbackName);
      }
      throw err;
    }
  }

  private async getOrCreateRole(
    guild: Guild,
    existingId: string | null | undefined,
    roleName: string,
    color: `#${string}`,
    actorId: string
  ): Promise<Role> {
    let role: Role | null = null;
    if (existingId) {
      role =
        guild.roles.cache.get(existingId) ??
        (await guild.roles.fetch(existingId).catch(() => null));
    }
    if (!role) {
      role = guild.roles.cache.find((r) => r.name.toLowerCase() === roleName.toLowerCase()) ?? null;
    }
    if (!role) {
      role = await guild.roles.create({
        name: roleName,
        color,
        reason: `Created automatically by INFA QT /ss-setup (${actorId})`,
      });
    }
    return role;
  }

  public async setup(
    guild: Guild,
    actorId: string,
    newTargets?: SsVerifyTarget[],
    explicitRequiredCount?: number
  ): Promise<{
    roleId: string;
    confirmedTeamRoleId: string;
    categoryId: string;
    howToVerifyChannelId: string;
    verifyHereChannelId: string;
    confirmedTeamsChannelId: string;
    targets: SsVerifyTarget[];
    requiredCount: number;
  }> {
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (
      !me?.permissions.has(PermissionFlagsBits.ManageChannels) ||
      !me?.permissions.has(PermissionFlagsBits.ManageRoles)
    ) {
      throw new Error('INFA QT needs both **"Manage Channels"** and **"Manage Roles"** permissions.');
    }

    const settings = await this.db.guildSettings.findUnique({ where: { guildId: guild.id } });
    const effectiveTargets =
      newTargets && newTargets.length > 0
        ? newTargets
        : parseStoredTargets(settings?.ssVerifyTargets);

    const requiredCount =
      explicitRequiredCount !== undefined
        ? Math.max(1, Math.min(10, explicitRequiredCount))
        : newTargets && newTargets.length > 0
          ? newTargets.length === 1
            ? 4
            : newTargets.length
          : effectiveTargets.length === 1
            ? settings?.ssVerifyRequiredCount && settings.ssVerifyRequiredCount >= 1
              ? settings.ssVerifyRequiredCount
              : 4
            : effectiveTargets.length;

    // 1. Create or reuse BOTH roles: "SS Verify" and "Confirmed Team"
    const [ssVerifyRole, confirmedTeamRole] = await Promise.all([
      this.getOrCreateRole(guild, settings?.ssVerifyRoleId, 'SS Verify', '#10B981', actorId),
      this.getOrCreateRole(
        guild,
        settings?.confirmedTeamRoleId,
        'Confirmed Team',
        '#22C55E',
        actorId
      ),
    ]);

    // 2. Create or reuse category "SS VERIFICATION"
    let category: GuildChannel | null = null;
    if (settings?.ssVerifyCategoryId) {
      const fetched =
        guild.channels.cache.get(settings.ssVerifyCategoryId) ??
        (await guild.channels.fetch(settings.ssVerifyCategoryId).catch(() => null));
      if (fetched && fetched.type === ChannelType.GuildCategory) {
        category = fetched as GuildChannel;
      }
    }
    let createdCat = false;
    if (!category) {
      category = await guild.channels.create({
        name: 'SS VERIFICATION',
        type: ChannelType.GuildCategory,
        reason: `Created by INFA QT /ss-setup (${actorId})`,
      });
      createdCat = true;
    }
    if (createdCat) {
      await new Promise((r) => setTimeout(r, 900));
      await guild.channels.fetch(category.id).catch(() => undefined);
    }

    const botAllow = {
      id: me.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.AddReactions,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
      ],
    };

    const howToOverwrites: OverwriteResolvable[] = [
      {
        id: guild.roles.everyone.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
        deny: [
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.AddReactions,
          PermissionFlagsBits.CreatePublicThreads,
          PermissionFlagsBits.CreatePrivateThreads,
        ],
      },
      botAllow,
    ];

    const verifyHereOverwrites: OverwriteResolvable[] = [
      {
        id: guild.roles.everyone.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      botAllow,
    ];

    // Publicly visible to everyone, locked from typing until member receives @SS Verify
    const confirmedOverwrites: OverwriteResolvable[] = [
      {
        id: guild.roles.everyone.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
        deny: [
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.SendMessagesInThreads,
          PermissionFlagsBits.CreatePublicThreads,
          PermissionFlagsBits.CreatePrivateThreads,
          PermissionFlagsBits.AddReactions,
        ],
      },
      {
        id: ssVerifyRole.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      botAllow,
    ];

    const getOrCreate = async (
      existingId: string | null | undefined,
      primaryName: string,
      fallbackName: string,
      topic: string,
      overwrites: OverwriteResolvable[]
    ) => {
      if (existingId) {
        const ch =
          guild.channels.cache.get(existingId) ??
          (await guild.channels.fetch(existingId).catch(() => null));
        if (ch && ch.type === ChannelType.GuildText) {
          await ch.setParent(category!.id, { lockPermissions: false }).catch(() => undefined);
          await ch.permissionOverwrites.set(overwrites).catch(() => undefined);
          return ch as TextChannel;
        }
      }
      return this.createChildWithFallback(
        guild,
        category!.id,
        primaryName,
        fallbackName,
        topic,
        overwrites,
        actorId
      );
    };

    const howToCh = await getOrCreate(
      settings?.howToVerifyChannelId,
      'how・to・verify',
      'how-to-verify',
      'Step-by-step instructions to complete screenshot verification',
      howToOverwrites
    );
    const verifyHereCh = await getOrCreate(
      settings?.verifyHereChannelId,
      'verify・here',
      'verify-here',
      requiredCount > 0
        ? `Upload ${requiredCount} Follow/Subscribe screenshot(s) here to unlock SS Verify`
        : 'Screenshot verification channel — follow instructions in #how-to-verify',
      verifyHereOverwrites
    );
    const confirmedCh = await getOrCreate(
      settings?.confirmedTeamsChannelId,
      'confirmed・teams',
      'confirmed-teams',
      'Drop your team name here after receiving the SS Verify role',
      confirmedOverwrites
    );

    const targetsBlock = formatTargetsList(effectiveTargets);
    const countLabel = requiredCount > 0 ? `${requiredCount}` : 'your required';

    const guideTitles = new Set([
      'How To Verify',
      'How To Verify (Setup Pending)',
      'Verification Active',
      'Strict OCR Verification Active',
      'Target Accounts Not Set Yet',
      'Verification Paused',
    ]);
    for (const ch of [howToCh, verifyHereCh]) {
      const recent = await ch.messages.fetch({ limit: 15 }).catch(() => null);
      if (!recent) continue;
      for (const m of recent.values()) {
        const title = m.embeds[0]?.title ?? '';
        if (
          m.author.id === me.id &&
          m.embeds.length > 0 &&
          (guideTitles.has(title) || title.startsWith('How To Verify ('))
        ) {
          await m.delete().catch(() => undefined);
        }
      }
    }

    await verifyHereCh
      .setTopic(
        requiredCount > 0
          ? `Upload ${requiredCount} Follow/Subscribe screenshot(s) here to unlock SS Verify`
          : 'Screenshot verification channel — follow instructions in #how-to-verify'
      )
      .catch(() => undefined);

    const singleMultiMode = effectiveTargets.length === 1 && requiredCount > 1;
    const singleHandle = singleMultiMode ? `\`@${effectiveTargets[0]!.target}\`` : '';
    const singlePlatform =
      singleMultiMode && effectiveTargets[0]!.platform === 'YOUTUBE' ? 'YouTube' : 'Instagram';

    await howToCh.send({
      embeds: [
        EmbedFactory.info(
          effectiveTargets.length === 0
            ? 'How To Verify'
            : singleMultiMode
              ? `How To Verify (${requiredCount} Screenshots)`
              : `How To Verify (${requiredCount} Account${requiredCount === 1 ? '' : 's'})`,
          effectiveTargets.length === 0
            ? 'Screenshot verification is currently being set up by server staff. Please check back shortly.'
            : singleMultiMode
              ? `1. Follow/subscribe to ${singlePlatform} **${singleHandle}** from **${requiredCount} different accounts**.\n\n` +
                  `2. Open <#${verifyHereCh.id}> and upload all **${requiredCount} screenshots** showing the **username** and **Following / Subscribed** button.\n` +
                  `3. Wrong pages, unfollowed screenshots, or duplicates are **automatically rejected**.\n` +
                  `4. Once all **${requiredCount}/${requiredCount}** pass, you receive <@&${ssVerifyRole.id}>!\n` +
                  `5. <#${confirmedCh.id}> unlocks — post your **team name** there to get confirmed and receive <@&${confirmedTeamRole.id}>.`
              : `1. Follow / subscribe to these accounts:\n${targetsBlock}\n\n` +
                  `2. Open <#${verifyHereCh.id}> and upload **clear screenshots** showing the **username** and **Following / Subscribed** button.\n` +
                  `3. Wrong pages, unfollowed screenshots, or duplicates are **automatically rejected**.\n` +
                  `4. Once all **${requiredCount}/${requiredCount}** pass, you receive <@&${ssVerifyRole.id}>!\n` +
                  `5. <#${confirmedCh.id}> unlocks — post your **team name** there to get confirmed and receive <@&${confirmedTeamRole.id}>.`
        ),
      ],
    });

    await verifyHereCh.send({
      embeds: [
        effectiveTargets.length > 0
          ? EmbedFactory.success(
              'Verification Active',
              singleMultiMode
                ? `Upload **${countLabel} screenshots from different accounts** proving you follow/subscribe to ${singlePlatform} **${singleHandle}**.\n\n` +
                    `• Make sure the **@username** and **Following / Subscribed** button are clearly visible.\n` +
                    `• Random, wrong-account, unfollowed, or duplicate screenshots are **rejected automatically**.`
                : `Upload **${countLabel}** screenshot(s) proving you follow/subscribe to:\n${targetsBlock}\n\n` +
                    `• Make sure the **@username** and **Following / Subscribed** button are clearly visible.\n` +
                    `• Random, wrong-account, unfollowed, or duplicate screenshots are **rejected automatically**.`
            )
          : EmbedFactory.warning(
              'Verification Paused',
              'Screenshot verification is currently being configured by server staff. Please wait before uploading screenshots.'
            ),
      ],
    });

    await this.db.guildSettings.upsert({
      where: { guildId: guild.id },
      update: {
        ssVerifyRoleId: ssVerifyRole.id,
        confirmedTeamRoleId: confirmedTeamRole.id,
        ssVerifyCategoryId: category.id,
        howToVerifyChannelId: howToCh.id,
        verifyHereChannelId: verifyHereCh.id,
        confirmedTeamsChannelId: confirmedCh.id,
        ssVerifyRequiredCount: requiredCount > 0 ? requiredCount : 4,
        ...(newTargets && newTargets.length > 0
          ? { ssVerifyTargets: newTargets as unknown as Prisma.InputJsonValue }
          : {}),
      },
      create: {
        guildId: guild.id,
        ssVerifyRoleId: ssVerifyRole.id,
        confirmedTeamRoleId: confirmedTeamRole.id,
        ssVerifyCategoryId: category.id,
        howToVerifyChannelId: howToCh.id,
        verifyHereChannelId: verifyHereCh.id,
        confirmedTeamsChannelId: confirmedCh.id,
        ssVerifyTargets: effectiveTargets as unknown as Prisma.InputJsonValue,
        ssVerifyRequiredCount: requiredCount > 0 ? requiredCount : 4,
      },
    });
    this.invalidateCache(guild.id);
    if (effectiveTargets.length > 0 && this.extractor.warmup) {
      this.extractor.warmup();
    }

    return {
      roleId: ssVerifyRole.id,
      confirmedTeamRoleId: confirmedTeamRole.id,
      categoryId: category.id,
      howToVerifyChannelId: howToCh.id,
      verifyHereChannelId: verifyHereCh.id,
      confirmedTeamsChannelId: confirmedCh.id,
      targets: effectiveTargets,
      requiredCount,
    };
  }

  private async runOptionalAiVisionForTargets(
    imageBuffer: Buffer,
    targets: SsVerifyTarget[]
  ): Promise<{ matchedIndex: number | null; reason: string } | null> {
    if (!this.geminiApiKey && !this.openaiApiKey) return null;

    const base64 = imageBuffer.toString('base64');
    const listText = targets.map((t, i) => `${i}: ${t.platform} "@${t.target}"`).join('\n');
    const prompt =
      `You are verifying a social media follow/subscribe screenshot.\n` +
      `Check if this screenshot CLEARLY shows the user is CURRENTLY FOLLOWING (Instagram "Following" or "Requested") or SUBSCRIBED (YouTube "Subscribed") to ONE of these target accounts:\n${listText}\n` +
      `If it shows "Follow"/"Subscribe" (not followed), wrong account, cropped out, or unrelated image, set matchedIndex to null.\n` +
      `Respond ONLY with strict JSON: {"matchedIndex": number | null, "confidence": 0-100, "reason": "short reason"}`;

    try {
      if (this.geminiApiKey) {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(this.geminiApiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: prompt },
                    { inline_data: { mime_type: 'image/png', data: base64 } },
                  ],
                },
              ],
              generationConfig: { response_mime_type: 'application/json', maxOutputTokens: 160 },
            }),
          }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const raw = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { matchedIndex?: number | null; confidence?: number; reason?: string };
        const idx =
          typeof parsed.matchedIndex === 'number' &&
          parsed.matchedIndex >= 0 &&
          parsed.matchedIndex < targets.length &&
          (parsed.confidence ?? 0) >= 65
            ? parsed.matchedIndex
            : null;
        return { matchedIndex: idx, reason: String(parsed.reason ?? '') };
      }

      if (this.openaiApiKey) {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.openaiApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            response_format: { type: 'json_object' },
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: prompt },
                  { type: 'image_url', image_url: { url: `data:image/png;base64,${base64}` } },
                ],
              },
            ],
            max_tokens: 160,
          }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const raw = data.choices?.[0]?.message?.content;
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { matchedIndex?: number | null; confidence?: number; reason?: string };
        const idx =
          typeof parsed.matchedIndex === 'number' &&
          parsed.matchedIndex >= 0 &&
          parsed.matchedIndex < targets.length &&
          (parsed.confidence ?? 0) >= 65
            ? parsed.matchedIndex
            : null;
        return { matchedIndex: idx, reason: String(parsed.reason ?? '') };
      }
    } catch {
      return null;
    }

    return null;
  }

  public async evaluateUpload(params: {
    guildId: string;
    userId: string;
    imageBuffer: Buffer;
    targets: SsVerifyTarget[];
    messageId: string;
    requiredCount?: number;
  }): Promise<{
    result: SsVerifyEvaluationOutput;
    verifiedKeys: Set<string>;
    verifiedCount: number;
    requiredCount: number;
    remaining: SsVerifyTarget[];
    complete: boolean;
  }> {
    const requiredCount =
      params.requiredCount !== undefined && params.requiredCount >= 1
        ? params.requiredCount
        : params.targets.length === 1
          ? 4
          : params.targets.length;
    const multiSameTarget = params.targets.length === 1 && requiredCount > 1;
    const MAX_BYTES = 10 * 1024 * 1024;
    if (params.targets.length === 0) {
      return {
        result: {
          status: 'NO_TARGETS',
          reason:
            'Verification accounts are still being configured by server staff. Please try again shortly.',
        },
        verifiedKeys: new Set<string>(),
        verifiedCount: 0,
        requiredCount,
        remaining: [],
        complete: false,
      };
    }

    if (params.imageBuffer.length === 0 || params.imageBuffer.length > MAX_BYTES) {
      const verifiedRows = await this.db.ssVerifyProgress.findMany({
        where: { guildId: params.guildId, userId: params.userId },
        select: { matchedTarget: true },
      });
      const verifiedKeys = new Set(
        verifiedRows.map((r) => r.matchedTarget).filter((k): k is string => Boolean(k))
      );
      const count = multiSameTarget ? verifiedRows.length : verifiedKeys.size;
      return {
        result: { status: 'REJECTED', reason: 'Image must be non-empty and under 10 MB.' },
        verifiedKeys,
        verifiedCount: count,
        requiredCount,
        remaining: multiSameTarget
          ? params.targets
          : params.targets.filter((t) => !verifiedKeys.has(normalizeTargetKey(t))),
        complete: false,
      };
    }

    // 1. Validate decodable image & compute SHA-256 + dHash
    let sha256: string;
    let perceptualHash: string;
    try {
      const hashes = await computeImageHashes(params.imageBuffer);
      sha256 = hashes.sha256;
      perceptualHash = hashes.perceptualHash;
    } catch {
      const verifiedRows = await this.db.ssVerifyProgress.findMany({
        where: { guildId: params.guildId, userId: params.userId },
        select: { matchedTarget: true },
      });
      const verifiedKeys = new Set(
        verifiedRows.map((r) => r.matchedTarget).filter((k): k is string => Boolean(k))
      );
      const count = multiSameTarget ? verifiedRows.length : verifiedKeys.size;
      return {
        result: { status: 'REJECTED', reason: 'Could not read that file as a valid image screenshot.' },
        verifiedKeys,
        verifiedCount: count,
        requiredCount,
        remaining: multiSameTarget
          ? params.targets
          : params.targets.filter((t) => !verifiedKeys.has(normalizeTargetKey(t))),
        complete: false,
      };
    }

    // 2. Parallel DB checks
    const [verifiedRows, exactMatch, priorHashes] = await Promise.all([
      this.db.ssVerifyProgress.findMany({
        where: { guildId: params.guildId, userId: params.userId },
        select: { matchedTarget: true },
      }),
      this.db.ssVerifyProgress.findUnique({
        where: { guildId_imageSha256: { guildId: params.guildId, imageSha256: sha256 } },
        select: { id: true },
      }),
      this.db.ssVerifyProgress.findMany({
        where: { guildId: params.guildId, perceptualHash: { not: null } },
        select: { perceptualHash: true, userId: true },
        orderBy: { createdAt: 'desc' },
        take: 250,
      }),
    ]);

    const verifiedKeys = new Set(
      verifiedRows.map((r) => r.matchedTarget).filter((k): k is string => Boolean(k))
    );
    const verifiedCount = multiSameTarget ? verifiedRows.length : verifiedKeys.size;
    const remaining = multiSameTarget
      ? params.targets
      : params.targets.filter((t) => !verifiedKeys.has(normalizeTargetKey(t)));

    if (exactMatch) {
      return {
        result: {
          status: 'DUPLICATE',
          reason: 'This exact screenshot was already submitted. Please upload a fresh screenshot from a different account.',
        },
        verifiedKeys,
        verifiedCount,
        requiredCount,
        remaining,
        complete: false,
      };
    }

    // 3. Perceptual near-duplicate guard
    for (const prev of priorHashes) {
      if (!prev.perceptualHash) continue;
      const dist = hammingDistanceHex(perceptualHash, prev.perceptualHash);
      const isNearDup = multiSameTarget
        ? dist === 0 || (prev.userId === params.userId && dist <= 2)
        : dist <= 6;
      if (isNearDup) {
        return {
          result: {
            status: 'DUPLICATE',
            reason: 'This screenshot looks too similar to one already submitted. Upload screenshots from different accounts.',
          },
          verifiedKeys,
          verifiedCount,
          requiredCount,
          remaining,
          complete: false,
        };
      }
    }

    // 4. Dual-pass text extraction (Pass 1: dark-mode-aware AUTO; Pass 2 fallback: binarized SPARSE_TEXT)
    let combinedText = '';
    let bestConfidence = 0;

    const evalText = (text: string, conf: number) => {
      let bestUnverified: SsVerifyTarget | null = null;
      let alreadyMatched: SsVerifyTarget | null = null;
      let sawTargetWithoutFollow = false;
      let sawFollowWithoutTarget = false;

      for (const target of params.targets) {
        const check = matchTargetFromOcrText(target, text, conf);
        if (check.passes) {
          const key = normalizeTargetKey(target);
          if (!multiSameTarget && verifiedKeys.has(key)) {
            alreadyMatched = target;
          } else {
            bestUnverified = target;
            break;
          }
        } else {
          if (check.hasUsername && !check.hasEvidence) sawTargetWithoutFollow = true;
          if (check.hasEvidence && !check.hasUsername) sawFollowWithoutTarget = true;
        }
      }
      return { bestUnverified, alreadyMatched, sawTargetWithoutFollow, sawFollowWithoutTarget };
    };

    let passOutcome = {
      bestUnverified: null as SsVerifyTarget | null,
      alreadyMatched: null as SsVerifyTarget | null,
      sawTargetWithoutFollow: false,
      sawFollowWithoutTarget: false,
    };

    try {
      const p1 = this.extractor.extractTextPass
        ? await this.extractor.extractTextPass(params.imageBuffer, 'primary')
        : await this.extractor.extractText(params.imageBuffer);
      combinedText = p1.text;
      bestConfidence = p1.confidence;
      passOutcome = evalText(combinedText, bestConfidence);

      if (!passOutcome.bestUnverified && !passOutcome.alreadyMatched && this.extractor.extractTextPass) {
        const p2 = await this.extractor.extractTextPass(params.imageBuffer, 'sparse');
        combinedText = `${p1.text}\n${p2.text}`;
        bestConfidence = Math.max(p1.confidence, p2.confidence);
        passOutcome = evalText(combinedText, bestConfidence);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[ss-verify] extractor error', err instanceof Error ? err.message : String(err));
    }

    // Internal server-side diagnostic log (never shown in Discord)
    if (!passOutcome.bestUnverified) {
      // eslint-disable-next-line no-console
      console.info('[ss-verify] rejected', {
        guildId: params.guildId,
        userId: params.userId,
        conf: bestConfidence,
        targets: params.targets.map((t) => `${t.platform}:${t.target}`),
        sawTargetNoFollow: passOutcome.sawTargetWithoutFollow,
        sawFollowNoTarget: passOutcome.sawFollowWithoutTarget,
        sample: combinedText.replace(/\s+/g, ' ').slice(0, 180),
      });
    }

    let bestUnverified = passOutcome.bestUnverified;
    const alreadyMatched = passOutcome.alreadyMatched;
    const sawTargetWithoutFollow = passOutcome.sawTargetWithoutFollow;
    const sawFollowWithoutTarget = passOutcome.sawFollowWithoutTarget;

    // 5. Optional AI fallback when configured
    if (!bestUnverified && !alreadyMatched && remaining.length > 0 && (this.geminiApiKey || this.openaiApiKey)) {
      const aiCheck = await this.runOptionalAiVisionForTargets(params.imageBuffer, remaining);
      if (aiCheck && aiCheck.matchedIndex !== null) {
        bestUnverified = remaining[aiCheck.matchedIndex] ?? null;
      }
    }

    if (bestUnverified) {
      const key = normalizeTargetKey(bestUnverified);
      await this.db.ssVerifyProgress.create({
        data: {
          guildId: params.guildId,
          userId: params.userId,
          imageSha256: sha256,
          perceptualHash,
          matchedTarget: key,
          messageId: params.messageId,
        },
      });
      verifiedKeys.add(key);
      const nextCount = multiSameTarget ? verifiedRows.length + 1 : verifiedKeys.size;
      const nextRemaining = multiSameTarget
        ? params.targets
        : params.targets.filter((t) => !verifiedKeys.has(normalizeTargetKey(t)));
      return {
        result: {
          status: 'MATCHED',
          matchedTarget: bestUnverified,
          matchedKey: key,
          reason: `Verified ${bestUnverified.platform === 'YOUTUBE' ? 'YouTube' : 'Instagram'} follow/subscribe for \`@${bestUnverified.target}\`.`,
        },
        verifiedKeys,
        verifiedCount: nextCount,
        requiredCount,
        remaining: nextRemaining,
        complete: multiSameTarget ? nextCount >= requiredCount : nextRemaining.length === 0,
      };
    }

    if (alreadyMatched) {
      return {
        result: {
          status: 'ALREADY_VERIFIED_TARGET',
          matchedTarget: alreadyMatched,
          reason: `You already verified \`@${alreadyMatched.target}\`. Upload a screenshot for one of your remaining accounts.`,
        },
        verifiedKeys,
        verifiedCount,
        requiredCount,
        remaining,
        complete: !multiSameTarget && remaining.length === 0,
      };
    }

    if (sawTargetWithoutFollow) {
      return {
        result: {
          status: 'REJECTED',
          reason: 'Found the account name, but **"Following"** / **"Subscribed"** was NOT clearly visible. Follow/subscribe first and take a full screenshot.',
        },
        verifiedKeys,
        verifiedCount,
        requiredCount,
        remaining,
        complete: false,
      };
    }

    if (sawFollowWithoutTarget) {
      return {
        result: {
          status: 'REJECTED',
          reason: 'This looks like a **wrong account** screenshot. Make sure it matches the required handle clearly.',
        },
        verifiedKeys,
        verifiedCount,
        requiredCount,
        remaining,
        complete: false,
      };
    }

    return {
      result: {
        status: 'REJECTED',
        reason: 'Could not verify this screenshot against the required account. Upload a clear, uncropped screenshot showing the **@username** and **Following / Subscribed** status.',
      },
      verifiedKeys,
      verifiedCount,
      requiredCount,
      remaining,
      complete: false,
    };
  }

  public async confirmTeam(params: {
    guildId: string;
    ownerId: string;
    teamName: string;
    messageId: string;
  }): Promise<{
    alreadyConfirmed: boolean;
    duplicateTeamName: boolean;
    teamNumber: number;
    teamName: string;
  }> {
    const cleanName = params.teamName.replace(/\s+/g, ' ').trim().slice(0, 80);
    const normalizedName = cleanName.toLowerCase().replace(/\s+/g, ' ').trim();

    const [existingOwner, existingName] = await Promise.all([
      this.db.confirmedTeam.findUnique({
        where: { guildId_ownerId: { guildId: params.guildId, ownerId: params.ownerId } },
      }),
      this.db.confirmedTeam.findUnique({
        where: {
          guildId_teamNameNormalized: {
            guildId: params.guildId,
            teamNameNormalized: normalizedName,
          },
        },
      }),
    ]);

    if (existingOwner) {
      return {
        alreadyConfirmed: true,
        duplicateTeamName: false,
        teamNumber: existingOwner.teamNumber,
        teamName: existingOwner.teamName,
      };
    }

    if (existingName) {
      return {
        alreadyConfirmed: false,
        duplicateTeamName: true,
        teamNumber: existingName.teamNumber,
        teamName: existingName.teamName,
      };
    }

    const created = await this.db.$transaction(async (tx) => {
      const updated = await tx.guildSettings.upsert({
        where: { guildId: params.guildId },
        update: { confirmedTeamCounter: { increment: 1 } },
        create: { guildId: params.guildId, confirmedTeamCounter: 1 },
        select: { confirmedTeamCounter: true },
      });
      return tx.confirmedTeam.create({
        data: {
          guildId: params.guildId,
          teamNumber: updated.confirmedTeamCounter,
          teamName: cleanName,
          teamNameNormalized: normalizedName,
          ownerId: params.ownerId,
          messageId: params.messageId,
        },
      });
    });

    return {
      alreadyConfirmed: false,
      duplicateTeamName: false,
      teamNumber: created.teamNumber,
      teamName: created.teamName,
    };
  }

  public async handleMessage(message: Message): Promise<boolean> {
    if (!message.guild || !message.guildId || message.author.bot) return false;
    const cfg = await this.getConfig(message.guildId);

    // 1. Confirmed teams channel: sequential Team #N confirmation + @Confirmed Team role
    if (cfg.confirmedTeamsChannelId && message.channelId === cfg.confirmedTeamsChannelId) {
      const rawName = message.content.trim();
      if (rawName.length < 2 || rawName.startsWith('/')) return false;

      const confirmed = await this.confirmTeam({
        guildId: message.guildId,
        ownerId: message.author.id,
        teamName: rawName,
        messageId: message.id,
      });

      if (confirmed.alreadyConfirmed) {
        await message.react('⚠️').catch(() => undefined);
        const dupReply = await message
          .reply({
            embeds: [
              EmbedFactory.warning(
                'Already Confirmed',
                `You are already confirmed as **Team #${confirmed.teamNumber} — ${confirmed.teamName}**.`
              ),
            ],
          })
          .catch(() => null);
        if (dupReply) setTimeout(() => void dupReply.delete().catch(() => undefined), 12_000);
        return true;
      }

      if (confirmed.duplicateTeamName) {
        await message.react('❌').catch(() => undefined);
        const dupNameReply = await message
          .reply({
            embeds: [
              EmbedFactory.error(
                'Team Name Already Taken',
                `**${confirmed.teamName}** is already registered as **Team #${confirmed.teamNumber}**. Please choose a unique team name.`
              ),
            ],
          })
          .catch(() => null);
        if (dupNameReply) setTimeout(() => void dupNameReply.delete().catch(() => undefined), 15_000);
        return true;
      }

      await message.react('✅').catch(() => undefined);
      if (cfg.confirmedTeamRoleId) {
        const member =
          message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
        if (member && !member.roles.cache.has(cfg.confirmedTeamRoleId)) {
          await member.roles
            .add(cfg.confirmedTeamRoleId, `Confirmed Team #${confirmed.teamNumber}: ${confirmed.teamName}`)
            .catch(() => undefined);
        }
      }

      await message
        .reply({
          embeds: [
            EmbedFactory.success(
              `Team #${confirmed.teamNumber} Confirmed`,
              `**Team Name:** ${confirmed.teamName}\n**Owner:** <@${message.author.id}>` +
                (cfg.confirmedTeamRoleId ? `\n**Role:** <@&${cfg.confirmedTeamRoleId}>` : '') +
                `\n\nConfirmed — you can participate now!`
            ),
          ],
        })
        .catch(() => undefined);
      return true;
    }

    // 2. Verify here channel
    if (cfg.verifyHereChannelId && message.channelId === cfg.verifyHereChannelId) {
      const imageAttachments = [...message.attachments.values()].filter(
        (a) =>
          (a.contentType ?? '').startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(a.name ?? '')
      );
      if (imageAttachments.length === 0) {
        await message.react('❌').catch(() => undefined);
        return true;
      }

      if (cfg.targets.length === 0) {
        await message.react('⚠️').catch(() => undefined);
        const warn = await message
          .reply({
            embeds: [
              EmbedFactory.warning(
                'Verification Temporarily Paused',
                'Verification accounts are still being configured by server staff. Please try again shortly.'
              ),
            ],
          })
          .catch(() => null);
        if (warn) setTimeout(() => void warn.delete().catch(() => undefined), 15_000);
        return true;
      }

      const pendingReact = message.react('⏳').catch(() => null);
      const acceptedNames: string[] = [];
      const errors: string[] = [];
      let latestRemaining: SsVerifyTarget[] = cfg.targets;
      let verifiedCount = 0;
      let isComplete = false;

      const downloads = await Promise.all(
        imageAttachments.map(async (att) => {
          const res = await fetch(att.url).catch(() => null);
          if (!res?.ok) return { att, buf: null as Buffer | null };
          return { att, buf: Buffer.from(await res.arrayBuffer()) };
        })
      );

      const multiSameTarget = cfg.targets.length === 1 && cfg.requiredCount > 1;
      for (const { att, buf } of downloads) {
        if (!buf) {
          errors.push(`Could not download \`${att.name ?? 'image'}\`.`);
          continue;
        }
        const out = await this.evaluateUpload({
          guildId: message.guildId,
          userId: message.author.id,
          imageBuffer: buf,
          targets: cfg.targets,
          requiredCount: cfg.requiredCount,
          messageId: message.id,
        });
        latestRemaining = out.remaining;
        verifiedCount = out.verifiedCount;
        isComplete = out.complete;

        if (out.result.status === 'MATCHED' && out.result.matchedTarget) {
          acceptedNames.push(`\`@${out.result.matchedTarget.target}\``);
        } else {
          errors.push(out.result.reason);
        }
      }

      const botUserId = message.client.user?.id;
      const clearPending = async () => {
        const r = await pendingReact;
        if (r && botUserId) {
          await r.users.remove(botUserId).catch(() => undefined);
        }
      };

      const neededCount = Math.max(0, cfg.requiredCount - verifiedCount);
      const remainingText = multiSameTarget
        ? neededCount > 0
          ? `\n\n**Still needed:** **${neededCount}** more screenshot(s) from different accounts following \`@${cfg.targets[0]!.target}\`.`
          : ''
        : latestRemaining.length > 0
          ? `\n\n**Still needed:**\n${formatTargetsList(latestRemaining)}`
          : '';

      if (acceptedNames.length === 0) {
        await clearPending();
        await message.react('❌').catch(() => undefined);
        const errReply = await message
          .reply({
            embeds: [
              EmbedFactory.error(
                'Screenshot Rejected',
                `${errors[0] ?? 'Screenshot did not match any required account.'}${remainingText}`
              ),
            ],
          })
          .catch(() => null);
        if (errReply) setTimeout(() => void errReply.delete().catch(() => undefined), 18_000);
        return true;
      }

      if (isComplete && cfg.ssVerifyRoleId) {
        await clearPending();
        await message.react('✅').catch(() => undefined);
        const member =
          message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
        if (member && !member.roles.cache.has(cfg.ssVerifyRoleId)) {
          await member.roles
            .add(cfg.ssVerifyRoleId, 'Completed SS verification for all required accounts')
            .catch(() => undefined);
        }
        await message
          .reply({
            embeds: [
              EmbedFactory.success(
                `Verification Complete (${cfg.requiredCount}/${cfg.requiredCount})`,
                `Verified: ${acceptedNames.join(', ')}\nYou received the <@&${cfg.ssVerifyRoleId}> role!\n` +
                  `Now open <#${cfg.confirmedTeamsChannelId}> and write your **team name** — INFA QT will confirm you as **Team #** and give you <@&${cfg.confirmedTeamRoleId ?? cfg.ssVerifyRoleId}>.`
              ),
            ],
          })
          .catch(() => undefined);
      } else {
        const note = errors.length > 0 ? `\n\n*Ignored image:* ${errors[0]}` : '';
        await message
          .reply({
            embeds: [
              EmbedFactory.info(
                `Progress: ${verifiedCount}/${cfg.requiredCount}`,
                `Accepted: ${acceptedNames.join(', ')}${note}${remainingText}`
              ),
            ],
          })
          .catch(() => undefined);
      }
      return true;
    }

    return false;
  }
}
