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
import { evaluateSocialVerification, hammingDistanceHex } from '@infa-qt/shared';
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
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
  verifyHereChannelId: string | null;
  confirmedTeamsChannelId: string | null;
  targets: SsVerifyTarget[];
  requiredCount: number;
}

export interface SsAiVisionResult {
  approved: boolean;
  confidence: number;
  summary: string;
}

export interface SsVerifyEvaluationOutput {
  status: 'MATCHED' | 'ALREADY_VERIFIED_TARGET' | 'DUPLICATE' | 'NO_TARGETS' | 'REJECTED';
  matchedTarget?: SsVerifyTarget;
  matchedKey?: string;
  reason: string;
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

/**
 * Persistent, serialized, memory-safe Tesseract OCR extractor for Render Free (512 MB RAM).
 * Reuses one loaded 'eng' worker across screenshots (huge speedup vs recreating per image)
 * and auto-releases it after 10 minutes of inactivity to keep idle RAM low.
 */
class SerializedTesseractExtractor implements SocialOcrExtractor {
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

  public extractText(imageBuffer: Buffer): Promise<{ text: string; confidence: number }> {
    const task = this.chain.then(async () => {
      const preprocessed = await sharp(imageBuffer)
        .resize({ width: 850, withoutEnlargement: true })
        .grayscale()
        .normalize()
        .jpeg({ quality: 82 })
        .toBuffer();

      let worker: Awaited<ReturnType<typeof createWorker>>;
      try {
        worker = await this.getWorker();
        const result = await worker.recognize(preprocessed);
        this.scheduleIdleRelease();
        return {
          text: result.data.text ?? '',
          confidence: Math.round((result.data.confidence ?? 0) * 100) / 100,
        };
      } catch (err) {
        // Reset worker on failure so the next screenshot recovers cleanly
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
}

export class SsChannelVerifyService {
  private readonly cache = new Map<string, SsChannelConfigCache>();
  private readonly extractor: SocialOcrExtractor;
  private readonly openaiApiKey?: string;
  private readonly geminiApiKey?: string;

  constructor(
    private readonly db: PrismaClient,
    options?: {
      extractor?: SocialOcrExtractor;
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

  public async setup(
    guild: Guild,
    actorId: string,
    newTargets?: SsVerifyTarget[],
    explicitRequiredCount?: number
  ): Promise<{
    roleId: string;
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
            ? (settings?.ssVerifyRequiredCount && settings.ssVerifyRequiredCount >= 1
                ? settings.ssVerifyRequiredCount
                : 4)
            : effectiveTargets.length;

    // 1. Create or reuse "SS Verify" role
    let role: Role | null = null;
    if (settings?.ssVerifyRoleId) {
      role =
        guild.roles.cache.get(settings.ssVerifyRoleId) ??
        (await guild.roles.fetch(settings.ssVerifyRoleId).catch(() => null));
    }
    if (!role) {
      role = guild.roles.cache.find((r) => r.name.toLowerCase() === 'ss verify') ?? null;
    }
    if (!role) {
      role = await guild.roles.create({
        name: 'SS Verify',
        color: '#10B981',
        reason: `Created automatically by INFA QT /ss-setup (${actorId})`,
      });
    }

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
        id: role.id,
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

    // Keep channels tidy by removing previous bot-posted setup guides on re-run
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

    // Also update topic if channel was reused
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
                  `4. Once all **${requiredCount}/${requiredCount}** pass, INFA QT gives you <@&${role.id}>!\n` +
                  `5. <#${confirmedCh.id}> unlocks for you — post your **team name** there to get ✅.`
              : `1. Follow / subscribe to these accounts:\n${targetsBlock}\n\n` +
                  `2. Open <#${verifyHereCh.id}> and upload **clear screenshots** showing the **username** and **Following / Subscribed** button.\n` +
                  `3. Wrong pages, unfollowed screenshots, or duplicates are **automatically rejected**.\n` +
                  `4. Once all **${requiredCount}/${requiredCount}** pass, INFA QT gives you <@&${role.id}>!\n` +
                  `5. <#${confirmedCh.id}> unlocks for you — post your **team name** there to get ✅.`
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
        ssVerifyRoleId: role.id,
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
        ssVerifyRoleId: role.id,
        ssVerifyCategoryId: category.id,
        howToVerifyChannelId: howToCh.id,
        verifyHereChannelId: verifyHereCh.id,
        confirmedTeamsChannelId: confirmedCh.id,
        ssVerifyTargets: effectiveTargets as unknown as Prisma.InputJsonValue,
        ssVerifyRequiredCount: requiredCount > 0 ? requiredCount : 4,
      },
    });
    this.invalidateCache(guild.id);
    if (effectiveTargets.length > 0 && this.extractor instanceof SerializedTesseractExtractor) {
      this.extractor.warmup();
    }

    return {
      roleId: role.id,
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

  /**
   * Evaluates a screenshot buffer against a guild's configured target accounts
   * using SHA-256, perceptual dHash, local Tesseract OCR, and optional AI Vision.
   */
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

    // 1. Validate decodable image & compute SHA-256 + dHash first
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

    // 2. Run all 3 database checks in parallel to cut Supabase latency 3x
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

    // 3. Perceptual near-duplicate check
    // For 1-target x 4-accounts mode, different phones viewing the same profile page share layout,
    // so only flag exact layout match (dist === 0) across users or very close copies (dist <= 2) by the same user.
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

    // 4. Local text extraction (free, serialized)
    let ocrText = '';
    let ocrConfidence = 0;
    try {
      const ocr = await this.extractor.extractText(params.imageBuffer);
      ocrText = ocr.text;
      ocrConfidence = ocr.confidence;
    } catch {
      ocrText = '';
      ocrConfidence = 0;
    }

    // 5. Evaluate against all configured targets
    let bestUnverified: SsVerifyTarget | null = null;
    let alreadyMatched: SsVerifyTarget | null = null;
    let sawTargetWithoutFollow = false;
    let sawFollowWithoutTarget = false;

    for (const target of params.targets) {
      const evalRes = evaluateSocialVerification({
        platform: target.platform,
        targetAccount: target.target,
        ocrText,
        ocrConfidence,
        exactDuplicate: false,
        closestSimilarityDistance: null,
        rateLimited: false,
      });

      const readable = ocrConfidence >= 35 && ocrText.trim().length >= 6;
      const passes =
        readable &&
        evalRes.checks.platformDetected &&
        evalRes.checks.usernameDetected &&
        evalRes.checks.evidenceDetected;

      if (passes) {
        const key = normalizeTargetKey(target);
        if (!multiSameTarget && verifiedKeys.has(key)) {
          alreadyMatched = target;
        } else {
          bestUnverified = target;
          break;
        }
      } else {
        if (evalRes.checks.usernameDetected && !evalRes.checks.evidenceDetected) {
          sawTargetWithoutFollow = true;
        }
        if (evalRes.checks.evidenceDetected && !evalRes.checks.usernameDetected) {
          sawFollowWithoutTarget = true;
        }
      }
    }

    // 6. Optional AI fallback when configured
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
          reason: 'Found the account name, but **"Following"** / **"Subscribed"** was NOT visible. Follow/subscribe first and take a full screenshot.',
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

  public async handleMessage(message: Message): Promise<boolean> {
    if (!message.guild || !message.guildId || message.author.bot) return false;
    const cfg = await this.getConfig(message.guildId);

    // 1. Confirmed teams channel: react ✅ when verified user writes their team name
    if (cfg.confirmedTeamsChannelId && message.channelId === cfg.confirmedTeamsChannelId) {
      if (message.content.trim().length >= 2) {
        await message.react('✅').catch(() => undefined);
      }
      return true;
    }

    // 2. Verify here channel: strict OCR + hash verification against configured target accounts
    if (cfg.verifyHereChannelId && message.channelId === cfg.verifyHereChannelId) {
      const imageAttachments = [...message.attachments.values()].filter(
        (a) =>
          (a.contentType ?? '').startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(a.name ?? '')
      );
      // Text/chat without any screenshot attachment -> direct cross reaction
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

      // Immediate feedback so users know their screenshot is being checked
      const pendingReact = message.react('⏳').catch(() => null);
      const acceptedNames: string[] = [];
      const errors: string[] = [];
      let latestRemaining: SsVerifyTarget[] = cfg.targets;
      let verifiedCount = 0;
      let isComplete = false;

      // Download all image attachments in parallel instead of waiting one by one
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
                  `Now open <#${cfg.confirmedTeamsChannelId}> and write your **team name** — INFA QT will confirm it with ✅.`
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
