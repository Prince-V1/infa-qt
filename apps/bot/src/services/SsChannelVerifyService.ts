import { createHash } from 'node:crypto';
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
import type { PrismaClient } from '@infa-qt/db';
import { EmbedFactory } from '../embeds/EmbedFactory.js';

export const REQUIRED_SS_COUNT = 4;

export interface SsChannelConfigCache {
  expiresAt: number;
  ssVerifyRoleId: string | null;
  verifyHereChannelId: string | null;
  confirmedTeamsChannelId: string | null;
}

export class SsChannelVerifyService {
  private readonly cache = new Map<string, SsChannelConfigCache>();

  constructor(private readonly db: PrismaClient) {}

  public invalidateCache(guildId: string): void {
    this.cache.delete(guildId);
  }

  private async getConfig(guildId: string): Promise<SsChannelConfigCache> {
    const hit = this.cache.get(guildId);
    if (hit && hit.expiresAt > Date.now()) return hit;

    const s = await this.db.guildSettings.findUnique({ where: { guildId } }).catch(() => null);
    const data: SsChannelConfigCache = {
      expiresAt: Date.now() + 5 * 60_000,
      ssVerifyRoleId: s?.ssVerifyRoleId ?? null,
      verifyHereChannelId: s?.verifyHereChannelId ?? null,
      confirmedTeamsChannelId: s?.confirmedTeamsChannelId ?? null,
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

  public async setup(guild: Guild, actorId: string): Promise<{
    roleId: string;
    categoryId: string;
    howToVerifyChannelId: string;
    verifyHereChannelId: string;
    confirmedTeamsChannelId: string;
  }> {
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!me?.permissions.has(PermissionFlagsBits.ManageChannels) || !me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
      throw new Error('INFA QT needs both **"Manage Channels"** and **"Manage Roles"** permissions.');
    }

    const settings = await this.db.guildSettings.findUnique({ where: { guildId: guild.id } });

    // 1. Create or reuse "SS Verify" role
    let role: Role | null = null;
    if (settings?.ssVerifyRoleId) {
      role = guild.roles.cache.get(settings.ssVerifyRoleId) ?? (await guild.roles.fetch(settings.ssVerifyRoleId).catch(() => null));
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

    // Overwrites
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
        deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AddReactions, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads],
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

    // Confirmed teams channel is HIDDEN from @everyone — ONLY @SS Verify (+ bot/admins) can see & write!
    const confirmedOverwrites: OverwriteResolvable[] = [
      {
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel],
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
        const ch = guild.channels.cache.get(existingId) ?? (await guild.channels.fetch(existingId).catch(() => null));
        if (ch && ch.type === ChannelType.GuildText) {
          await ch.setParent(category!.id, { lockPermissions: false }).catch(() => undefined);
          await ch.permissionOverwrites.set(overwrites).catch(() => undefined);
          return ch as TextChannel;
        }
      }
      return this.createChildWithFallback(guild, category!.id, primaryName, fallbackName, topic, overwrites, actorId);
    };

    const howToCh = await getOrCreate(
      settings?.howToVerifyChannelId,
      'how・to・verify',
      'how-to-verify',
      'Step-by-step instructions to complete 4-screenshot verification',
      howToOverwrites
    );
    const verifyHereCh = await getOrCreate(
      settings?.verifyHereChannelId,
      'verify・here',
      'verify-here',
      'Upload 4 unique screenshots here to unlock the SS Verify role',
      verifyHereOverwrites
    );
    const confirmedCh = await getOrCreate(
      settings?.confirmedTeamsChannelId,
      'confirmed・teams',
      'confirmed-teams',
      'Drop your team name here after receiving the SS Verify role',
      confirmedOverwrites
    );

    // Post clean guide embeds
    await howToCh.send({
      embeds: [
        EmbedFactory.info(
          'How To Verify (4 Screenshots)',
          `1. Open <#${verifyHereCh.id}>.\n` +
            `2. Upload **${REQUIRED_SS_COUNT} unique screenshots** (duplicate screenshots are rejected automatically).\n` +
            `3. Once all **${REQUIRED_SS_COUNT}/4** are verified, INFA QT automatically assigns you the <@&${role.id}> role!\n` +
            `4. <#${confirmedCh.id}> will unlock for you — simply write your **team name** there and the bot will confirm it with ✅.`
        ),
      ],
    });

    await verifyHereCh.send({
      embeds: [
        EmbedFactory.success(
          'SS Verification Channel',
          `Upload **${REQUIRED_SS_COUNT} unique screenshots** here as image attachments.\n` +
            `INFA QT tracks your progress automatically and grants <@&${role.id}> when you reach **${REQUIRED_SS_COUNT}/${REQUIRED_SS_COUNT}**!`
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
      },
      create: {
        guildId: guild.id,
        ssVerifyRoleId: role.id,
        ssVerifyCategoryId: category.id,
        howToVerifyChannelId: howToCh.id,
        verifyHereChannelId: verifyHereCh.id,
        confirmedTeamsChannelId: confirmedCh.id,
      },
    });
    this.invalidateCache(guild.id);

    return {
      roleId: role.id,
      categoryId: category.id,
      howToVerifyChannelId: howToCh.id,
      verifyHereChannelId: verifyHereCh.id,
      confirmedTeamsChannelId: confirmedCh.id,
    };
  }

  public async handleMessage(message: Message): Promise<boolean> {
    if (!message.guild || !message.guildId || message.author.bot) return false;
    const cfg = await this.getConfig(message.guildId);

    // 1. Confirmed teams channel: react ✅ when verified user writes their team name!
    if (cfg.confirmedTeamsChannelId && message.channelId === cfg.confirmedTeamsChannelId) {
      if (message.content.trim().length >= 2) {
        await message.react('✅').catch(() => undefined);
      }
      return true;
    }

    // 2. Verify here channel: count unique uploaded image screenshots (4 -> SS Verify role!)
    if (cfg.verifyHereChannelId && message.channelId === cfg.verifyHereChannelId) {
      const imageAttachments = [...message.attachments.values()].filter((a) =>
        (a.contentType ?? '').startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(a.name ?? '')
      );
      if (imageAttachments.length === 0) return false;

      let accepted = 0;
      let duplicates = 0;
      for (const att of imageAttachments) {
        const res = await fetch(att.url).catch(() => null);
        if (!res?.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        const sha256 = createHash('sha256').update(buf).digest('hex');

        const existing = await this.db.ssVerifyProgress.findUnique({
          where: { guildId_imageSha256: { guildId: message.guildId, imageSha256: sha256 } },
        });
        if (existing) {
          duplicates++;
          continue;
        }

        await this.db.ssVerifyProgress.create({
          data: {
            guildId: message.guildId,
            userId: message.author.id,
            imageSha256: sha256,
            messageId: message.id,
          },
        });
        accepted++;
      }

      const totalCount = await this.db.ssVerifyProgress.count({
        where: { guildId: message.guildId, userId: message.author.id },
      });

      if (duplicates > 0 && accepted === 0) {
        const reply = await message
          .reply({
            embeds: [
              EmbedFactory.warning(
                'Duplicate Screenshot Ignored',
                `That screenshot was already submitted. Your current progress: **${Math.min(totalCount, REQUIRED_SS_COUNT)}/${REQUIRED_SS_COUNT}**.`
              ),
            ],
          })
          .catch(() => null);
        if (reply) setTimeout(() => void reply.delete().catch(() => undefined), 6000);
        return true;
      }

      if (totalCount >= REQUIRED_SS_COUNT && cfg.ssVerifyRoleId) {
        await message.react('✅').catch(() => undefined);
        const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
        if (member && !member.roles.cache.has(cfg.ssVerifyRoleId)) {
          await member.roles.add(cfg.ssVerifyRoleId, 'Completed 4 unique SS verification screenshots').catch(() => undefined);
        }
        await message
          .reply({
            embeds: [
              EmbedFactory.success(
                'Verification Complete (4/4)',
                `You received the <@&${cfg.ssVerifyRoleId}> role!\n` +
                  `Now open <#${cfg.confirmedTeamsChannelId}> and write your **team name** — INFA QT will confirm it with ✅.`
              ),
            ],
          })
          .catch(() => undefined);
      } else {
        await message.react('⏳').catch(() => undefined);
        await message
          .reply({
            embeds: [
              EmbedFactory.info(
                `Screenshot Progress: ${totalCount}/${REQUIRED_SS_COUNT}`,
                `Accepted **${accepted}** unique screenshot(s). Upload **${REQUIRED_SS_COUNT - totalCount}** more to unlock the **SS Verify** role!`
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
