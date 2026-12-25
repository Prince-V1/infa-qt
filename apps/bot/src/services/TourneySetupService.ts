import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  type Guild,
  type GuildChannel,
  type Message,
  type OverwriteResolvable,
  type Role,
  type TextChannel,
} from 'discord.js';
import type {
  ManagedTournament,
  ManagedTournamentTeam,
  PrismaClient,
} from '@infa-qt/db';
import { hammingDistanceHex } from '@infa-qt/shared';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import { computeImageHashes } from './SocialVerificationService.js';
import {
  matchTargetFromOcrText,
  parseTargetInput,
  type DualPassOcrExtractor,
} from './SsChannelVerifyService.js';

export type TourneyMode = 'SOLO' | 'DUO' | 'SQUAD';
export type TourneyPerspective = 'TPP' | 'FPP';

export interface TourneySetupParams {
  guild: Guild;
  actorId: string;
  name: string;
  gameName: string;
  mode: TourneyMode;
  perspective: TourneyPerspective;
  totalSlots: number | null; // null => "Limited" (auto-expands groups every 20 teams)
  prizePool: string;
  prefix: string;
  instaHandle: string; // e.g. "infernoarc.in"
}

export function requiredTagCountForMode(mode: string): number {
  const m = mode.toUpperCase();
  if (m === 'SOLO') return 1;
  if (m === 'DUO') return 2;
  return 4;
}

export function sanitizePrefix(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 14);
  return cleaned || 'tourney';
}

export function parseRegistrationMessage(
  content: string,
  requiredTags: number
): { ok: true; teamName: string; playerIds: string[] } | { ok: false; reason: string } {
  const mentionMatches = [...content.matchAll(/<@!?(\d{17,20})>/g)].map((m) => m[1]!);
  const uniqueIds = [...new Set(mentionMatches)];

  if (mentionMatches.length !== uniqueIds.length) {
    return {
      ok: false,
      reason: `Duplicate player tag detected. Tag **${requiredTags} different Discord members**.`,
    };
  }
  if (uniqueIds.length < requiredTags) {
    return {
      ok: false,
      reason: `Please include your **Team Name** and **${requiredTags} unique Discord player tag(s)** (found \`${uniqueIds.length}/${requiredTags}\`).`,
    };
  }

  // Strip mentions & common label prefixes like "Team Name:" to extract clean team name
  const withoutMentions = content
    .replace(/<@!?\d{17,20}>/g, '')
    .replace(/^(?:team\s*name|team|squad|name)\s*[:\-]\s*/i, '')
    .replace(/\b(?:players?|tags?|roster|members?|igl)\s*[:\-]?\s*$/i, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^(?:team\s*name|team|squad|name)\s*[:\-]\s*/i, '').trim())
    .find((line) => line.replace(/[^a-zA-Z0-9]/g, '').length >= 2) ?? '';

  const teamName = withoutMentions.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (teamName.length < 2) {
    return {
      ok: false,
      reason: `Could not read your **Team Name**. Example:\n\`Team Alpha <@p1> <@p2> <@p3> <@p4>\``,
    };
  }

  return {
    ok: true,
    teamName,
    playerIds: uniqueIds.slice(0, requiredTags),
  };
}

function formatSlotDate(date?: Date): string {
  const target = date ?? new Date();
  return target.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

export function buildGroupEmbedContent(
  tourneyName: string,
  groupNumber: number,
  teams: Array<{ slotNumber: number; teamName: string; ownerId: string }>,
  maxSlotsInGroup = 20,
  createdDate?: Date
): EmbedBuilder {
  const bySlot = new Map<number, { teamName: string; ownerId: string }>();
  for (const t of teams) bySlot.set(t.slotNumber, { teamName: t.teamName, ownerId: t.ownerId });

  const lines: string[] = [
    `↳ Slots: \`${teams.length}/${maxSlotsInGroup}\` • Run date: \`${formatSlotDate(createdDate)}\``,
    '',
  ];
  for (let slot = 1; slot <= maxSlotsInGroup; slot++) {
    const padded = String(slot).padStart(2, '0');
    const entry = bySlot.get(slot);
    if (entry) {
      lines.push(`Slot ${padded}. → **${entry.teamName}** — <@${entry.ownerId}>`);
    } else {
      lines.push(`Slot ${padded}. → ❌`);
    }
  }

  return new EmbedBuilder()
    .setColor(0xeab308)
    .setTitle(`Slotlist Of Group ${groupNumber} — ${tourneyName}`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'INFA QT • Esports Slotlist' });
}

export function buildGroupComponents(
  tourneyId: string,
  groupNumber: number
): ActionRowBuilder<ButtonBuilder>[] {
  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tgroup:refresh:${tourneyId}:${groupNumber}`)
      .setLabel('Refresh Slot List')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`tgroup:syncroles:${tourneyId}:${groupNumber}`)
      .setLabel('Sync Roles')
      .setStyle(ButtonStyle.Secondary)
  );
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tgroup:edit:${tourneyId}:${groupNumber}`)
      .setLabel('Edit Slotlist')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`tgroup:remove:${tourneyId}:${groupNumber}`)
      .setLabel('Remove Team')
      .setStyle(ButtonStyle.Danger)
  );
  return [row1, row2];
}

export function buildSlotManagerComponents(tourneyId: string): ActionRowBuilder<ButtonBuilder>[] {
  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tslot:cancel:${tourneyId}`)
      .setLabel('Cancel My Slot')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`tslot:mygroup:${tourneyId}`)
      .setLabel('My Groups')
      .setStyle(ButtonStyle.Success)
  );
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tslot:rename:${tourneyId}`)
      .setLabel('Change Team Name')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`tslot:swap:${tourneyId}`)
      .setLabel('⇄ Swap Groups')
      .setStyle(ButtonStyle.Secondary)
  );
  return [row1, row2];
}

export function buildSlotManagerEmbed(tourney: {
  prefix: string;
  shortCode: string;
  registerHereChannelId: string;
}): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(0xef4444)
    .setTitle(`Tourney Slot Manager — #${tourney.prefix} | Register-Here [ID: ${tourney.shortCode}]`)
    .setDescription(
      `Linked Registration: <#${tourney.registerHereChannelId}>\n\n` +
        `• Click **\`Cancel My Slot\`** below to cancel your slot.\n` +
        `• Click **\`My Groups\`** to get info about your group and slot.\n` +
        `• Click **\`Change Team Name\`** if you want to update your team's name.\n` +
        `• Click **\`⇄ Swap Groups\`** *(Owner/Admin only)* to swap two teams between slots.\n\n` +
        `*Note that slot cancel is irreversible.*`
    )
    .setFooter({ text: 'INFA QT • Esports Tournament Slot Manager' });
}

interface TourneyChannelIndex {
  expiresAt: number;
  bySsChannel: Map<string, ManagedTournament>;
  byRegisterChannel: Map<string, ManagedTournament>;
}

export class TourneySetupService {
  private index: TourneyChannelIndex = {
    expiresAt: 0,
    bySsChannel: new Map(),
    byRegisterChannel: new Map(),
  };

  constructor(
    private readonly db: PrismaClient,
    private readonly extractor: DualPassOcrExtractor
  ) {}

  public invalidateCache(): void {
    this.index.expiresAt = 0;
  }

  private async getChannelIndex(): Promise<TourneyChannelIndex> {
    if (this.index.expiresAt > Date.now()) return this.index;

    const list = await this.db.managedTournament.findMany();
    const bySsChannel = new Map<string, ManagedTournament>();
    const byRegisterChannel = new Map<string, ManagedTournament>();
    for (const t of list) {
      bySsChannel.set(t.ssVerifyChannelId, t);
      byRegisterChannel.set(t.registerHereChannelId, t);
    }
    this.index = {
      expiresAt: Date.now() + 2 * 60_000,
      bySsChannel,
      byRegisterChannel,
    };
    return this.index;
  }

  private async getOrCreateRole(
    guild: Guild,
    roleName: string,
    color: `#${string}`,
    actorId: string
  ): Promise<Role> {
    const existing = guild.roles.cache.find((r) => r.name.toLowerCase() === roleName.toLowerCase());
    if (existing) return existing;
    return guild.roles.create({
      name: roleName,
      color,
      reason: `INFA QT TTournament Setup (${actorId})`,
    });
  }

  private async createTextChannelWithFallback(
    guild: Guild,
    parentId: string,
    primaryName: string,
    fallbackName: string,
    topic: string,
    overwrites: OverwriteResolvable[],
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
            permissionOverwrites: overwrites,
            reason: `INFA QT TTournament Setup (${actorId})`,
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
      throw new Error(`Could not create channel #${name}`);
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

  private buildPrivateOverwrites(
    guild: Guild,
    botId: string,
    adminRoleIds: string[]
  ): OverwriteResolvable[] {
    const validAdmins = [...new Set(adminRoleIds)].filter((id) => guild.roles.cache.has(id));
    return [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: botId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.AddReactions,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels,
        ],
      },
      ...validAdmins.map((rid) => ({
        id: rid,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
      })),
    ];
  }

  public async createTournamentSuite(params: TourneySetupParams): Promise<ManagedTournament> {
    const { guild } = params;
    const prefix = sanitizePrefix(params.prefix);
    const parsedHandle = parseTargetInput(params.instaHandle || 'infernoarc.in');
    if (!parsedHandle) {
      throw new Error('Invalid Instagram handle. Example: `@infernoarc.in`');
    }

    const existingPrefix = await this.db.managedTournament.findUnique({
      where: { guildId_prefix: { guildId: guild.id, prefix } },
    });
    if (existingPrefix) {
      throw new Error(`A tournament with prefix \`${prefix}\` already exists in this server. Choose another prefix.`);
    }

    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (
      !me?.permissions.has(PermissionFlagsBits.ManageChannels) ||
      !me?.permissions.has(PermissionFlagsBits.ManageRoles)
    ) {
      throw new Error('INFA QT needs both **"Manage Channels"** and **"Manage Roles"** permissions.');
    }

    const settings = await this.db.guildSettings.findUnique({ where: { guildId: guild.id } });
    const adminRoleIds = settings?.adminRoleIds ?? [];
    const displaySlots = params.totalSlots === null ? 'Limited' : String(params.totalSlots);
    const initialGroupCount =
      params.totalSlots === null ? 1 : Math.max(1, Math.ceil(params.totalSlots / 20));
    const requiredSsCount = 4;

    // 1. Create or reuse 2 tournament-specific roles
    const [ssVerifyRole, confirmedTeamRole] = await Promise.all([
      this.getOrCreateRole(guild, `${prefix} | SS Verify`, '#10B981', params.actorId),
      this.getOrCreateRole(guild, `${prefix} | Confirmed Team`, '#22C55E', params.actorId),
    ]);

    const botAllow: OverwriteResolvable = {
      id: me.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.AddReactions,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
      ],
    };

    const lockedPublicOverwrites: OverwriteResolvable[] = [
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
      botAllow,
    ];

    const ssVerifyOverwrites: OverwriteResolvable[] = [
      {
        id: guild.roles.everyone.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.ReadMessageHistory,
        ],
        deny: [
          PermissionFlagsBits.CreatePublicThreads,
          PermissionFlagsBits.CreatePrivateThreads,
        ],
      },
      botAllow,
    ];

    // Hidden & locked from @everyone; opens ONLY for users with <prefix> | SS Verify role
    const registerOverwrites: OverwriteResolvable[] = [
      {
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages],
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

    const openPublicOverwrites: OverwriteResolvable[] = [
      {
        id: guild.roles.everyone.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      botAllow,
    ];

    const privateOverwrites = this.buildPrivateOverwrites(guild, me.id, adminRoleIds);

    // 2. Create Public Category & Private Category
    const publicCategory = (await guild.channels.create({
      name: params.name.slice(0, 95),
      type: ChannelType.GuildCategory,
      reason: `INFA QT TTournament Setup (${params.actorId})`,
    })) as GuildChannel;

    const privateCategory = (await guild.channels.create({
      name: `${prefix.toUpperCase()} — PRIVATE`,
      type: ChannelType.GuildCategory,
      permissionOverwrites: privateOverwrites,
      reason: `INFA QT Private Tournament Category (${params.actorId})`,
    })) as GuildChannel;

    // Wait briefly for Discord parent propagation to prevent CHANNEL_PARENT_INVALID
    await new Promise((r) => setTimeout(r, 900));
    await Promise.all([
      guild.channels.fetch(publicCategory.id).catch(() => undefined),
      guild.channels.fetch(privateCategory.id).catch(() => undefined),
    ]);

    const makePub = (slug: string, topic: string, overwrites: OverwriteResolvable[]) =>
      this.createTextChannelWithFallback(
        guild,
        publicCategory.id,
        `${prefix}｜${slug}`,
        `${prefix}-${slug}`,
        topic,
        overwrites,
        params.actorId
      );

    // 3. Create all 9 public channels sequentially (respects rate limits & exact order)
    const infoCh = await makePub('info', `${params.name} — Tournament Information`, lockedPublicOverwrites);
    const updateCh = await makePub('update', 'Tournament announcements and updates', lockedPublicOverwrites);
    const scheduleCh = await makePub('schedule', 'Match schedule and timings', lockedPublicOverwrites);
    const roadmapCh = await makePub('roadmap', 'Tournament stages and roadmap', lockedPublicOverwrites);
    const howToCh = await makePub('how-to-register', 'How to register for this tournament', lockedPublicOverwrites);
    const ssVerifyCh = await makePub(
      'ss-verify',
      `Upload ${requiredSsCount} follow screenshots of @${parsedHandle.target}`,
      ssVerifyOverwrites
    );
    const registerCh = await makePub(
      'register-here',
      `Post your Team Name + ${requiredTagCountForMode(params.mode)} player mentions`,
      registerOverwrites
    );
    const slotManagerCh = await makePub(
      'slot-manager',
      'Manage your confirmed tournament slot',
      lockedPublicOverwrites
    );
    const queriesCh = await makePub('queries', 'Ask tournament questions here', openPublicOverwrites);

    // 4. Create Private #confirmed-teams + initial Group channels
    const confirmedCh = await this.createTextChannelWithFallback(
      guild,
      privateCategory.id,
      `${prefix}｜confirmed-teams`,
      `${prefix}-confirmed-teams`,
      'Sequential confirmed team log (Owner/Admin only)',
      privateOverwrites,
      params.actorId
    );

    const groupChannels: Array<{ groupNumber: number; channel: TextChannel }> = [];
    for (let g = 1; g <= initialGroupCount; g++) {
      const gCh = await this.createTextChannelWithFallback(
        guild,
        privateCategory.id,
        `${prefix}｜group-${g}`,
        `${prefix}-group-${g}`,
        `${params.name} — Group ${g} (20 teams)`,
        privateOverwrites,
        params.actorId
      );
      groupChannels.push({ groupNumber: g, channel: gCh });
    }

    const shortCode = `${prefix.toUpperCase()}-${String(Date.now()).slice(-3)}`;

    // 5. Post initial clean embeds
    await infoCh.send({
      embeds: [
        new EmbedBuilder()
          .setColor(0x10b981)
          .setTitle(params.name)
          .setDescription('Official tournament details are listed below.')
          .addFields(
            { name: 'Game', value: `**${params.gameName}**`, inline: true },
            { name: 'Mode', value: `**${params.mode}**`, inline: true },
            { name: 'Perspective', value: `**${params.perspective}**`, inline: true },
            { name: 'Slots', value: `**${displaySlots}**`, inline: true },
            { name: 'Prize Pool', value: `**${params.prizePool}**`, inline: true },
            { name: 'Prefix', value: `\`${prefix}\``, inline: true }
          )
          .setFooter({ text: 'INFA QT • Esports Tournament' })
          .setTimestamp(),
      ],
    });

    const tagCount = requiredTagCountForMode(params.mode);
    await howToCh.send({
      embeds: [
        new EmbedBuilder()
          .setColor(0x10b981)
          .setTitle(`How To Register — ${params.name}`)
          .setDescription(
            `**Invite your teammates to this server.**\n\n` +
              `**Step 1:** Follow our Instagram page **\`@${parsedHandle.target}\`**\n` +
              `**Step 2:** Send **${requiredSsCount} screenshots** (from ${requiredSsCount} different accounts) in <#${ssVerifyCh.id}>\n` +
              `**Step 3:** Once you receive <@&${ssVerifyRole.id}>, send your **Team Name** with **${tagCount} Discord tag${tagCount === 1 ? '' : 's'}** in <#${registerCh.id}>\n\n` +
              `*Example:* \`Team Alpha <@player1> <@player2> <@player3> <@player4>\`\n\n` +
              `After confirmation, you will receive <@&${confirmedTeamRole.id}> and can manage your slot in <#${slotManagerCh.id}>.`
          )
          .setFooter({ text: 'INFA QT • Clean, Fair Tournament Registration' }),
      ],
    });

    await ssVerifyCh.send({
      embeds: [
        EmbedFactory.success(
          'Screenshot Verification Open',
          `Upload **${requiredSsCount} screenshots from different accounts** proving you follow **@${parsedHandle.target}**.\n\n` +
            `• Make sure the **@username** and **Following** button are clearly visible.\n` +
            `• Wrong pages, unfollowed screenshots, or duplicates are **automatically rejected**.\n` +
            `• Once all **${requiredSsCount}/${requiredSsCount}** pass, you automatically receive <@&${ssVerifyRole.id}> and unlock <#${registerCh.id}>.`
        ),
      ],
    });

    const createdTourney = await this.db.managedTournament.create({
      data: {
        guildId: guild.id,
        shortCode,
        name: params.name,
        prefix,
        gameName: params.gameName,
        mode: params.mode,
        perspective: params.perspective,
        totalSlots: params.totalSlots,
        displaySlots,
        prizePool: params.prizePool,
        instaHandle: parsedHandle.target,
        requiredSsCount,
        ssVerifyRoleId: ssVerifyRole.id,
        confirmedTeamRoleId: confirmedTeamRole.id,
        publicCategoryId: publicCategory.id,
        privateCategoryId: privateCategory.id,
        infoChannelId: infoCh.id,
        updateChannelId: updateCh.id,
        scheduleChannelId: scheduleCh.id,
        roadmapChannelId: roadmapCh.id,
        howToRegisterChannelId: howToCh.id,
        ssVerifyChannelId: ssVerifyCh.id,
        registerHereChannelId: registerCh.id,
        slotManagerChannelId: slotManagerCh.id,
        queriesChannelId: queriesCh.id,
        confirmedTeamsChannelId: confirmedCh.id,
        createdBy: params.actorId,
      },
    });

    const slotManagerMsg = await slotManagerCh.send({
      embeds: [buildSlotManagerEmbed(createdTourney)],
      components: buildSlotManagerComponents(createdTourney.id),
    });

    await this.db.managedTournament.update({
      where: { id: createdTourney.id },
      data: { slotManagerMessageId: slotManagerMsg.id },
    });

    // Post initial group embeds & save group records
    for (const g of groupChannels) {
      const msg = await g.channel.send({
        embeds: [buildGroupEmbedContent(params.name, g.groupNumber, [], 20, createdTourney.createdAt)],
        components: buildGroupComponents(createdTourney.id, g.groupNumber),
      });
      await this.db.managedTournamentGroup.create({
        data: {
          tourneyId: createdTourney.id,
          groupNumber: g.groupNumber,
          channelId: g.channel.id,
          embedMessageId: msg.id,
        },
      });
    }

    this.invalidateCache();
    if (this.extractor.warmup) this.extractor.warmup();

    return { ...createdTourney, slotManagerMessageId: slotManagerMsg.id };
  }

  public async refreshGroupEmbed(guild: Guild, tourneyId: string, groupNumber: number): Promise<void> {
    const [tourney, group, teams] = await Promise.all([
      this.db.managedTournament.findUnique({ where: { id: tourneyId } }),
      this.db.managedTournamentGroup.findUnique({
        where: { tourneyId_groupNumber: { tourneyId, groupNumber } },
      }),
      this.db.managedTournamentTeam.findMany({
        where: { tourneyId, groupNumber },
        orderBy: { slotNumber: 'asc' },
      }),
    ]);
    if (!tourney || !group) return;

    const ch =
      (guild.channels.cache.get(group.channelId) as TextChannel | undefined) ??
      ((await guild.channels.fetch(group.channelId).catch(() => null)) as TextChannel | null);
    if (!ch || ch.type !== ChannelType.GuildText) return;

    const maxSlotsInGroup =
      tourney.totalSlots !== null
        ? Math.min(20, Math.max(1, tourney.totalSlots - (groupNumber - 1) * 20))
        : 20;
    const embed = buildGroupEmbedContent(
      tourney.name,
      groupNumber,
      teams,
      maxSlotsInGroup,
      tourney.createdAt
    );
    const components = buildGroupComponents(tourney.id, groupNumber);

    if (group.embedMessageId) {
      const existingMsg = await ch.messages.fetch(group.embedMessageId).catch(() => null);
      if (existingMsg) {
        await existingMsg.edit({ embeds: [embed], components }).catch(() => undefined);
        return;
      }
    }

    const sent = await ch.send({ embeds: [embed], components }).catch(() => null);
    if (sent) {
      await this.db.managedTournamentGroup.update({
        where: { id: group.id },
        data: { embedMessageId: sent.id },
      });
    }
  }

  private async ensureGroupChannelExists(
    guild: Guild,
    tourney: ManagedTournament,
    groupNumber: number
  ): Promise<string | null> {
    const existing = await this.db.managedTournamentGroup.findUnique({
      where: { tourneyId_groupNumber: { tourneyId: tourney.id, groupNumber } },
    });
    if (existing) return existing.channelId;

    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (!me) return null;
    const settings = await this.db.guildSettings.findUnique({ where: { guildId: guild.id } });
    const overwrites = tourney.groupsPublic
      ? [
          {
            id: guild.roles.everyone.id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
            deny: [
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.CreatePublicThreads,
              PermissionFlagsBits.CreatePrivateThreads,
            ],
          },
          {
            id: me.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.EmbedLinks,
              PermissionFlagsBits.ManageChannels,
            ],
          },
        ]
      : this.buildPrivateOverwrites(guild, me.id, settings?.adminRoleIds ?? []);

    const gCh = await this.createTextChannelWithFallback(
      guild,
      tourney.privateCategoryId,
      `${tourney.prefix}｜group-${groupNumber}`,
      `${tourney.prefix}-group-${groupNumber}`,
      `${tourney.name} — Group ${groupNumber} (20 teams)`,
      overwrites,
      tourney.createdBy
    );
    const msg = await gCh.send({
      embeds: [buildGroupEmbedContent(tourney.name, groupNumber, [], 20, tourney.createdAt)],
      components: buildGroupComponents(tourney.id, groupNumber),
    });
    await this.db.managedTournamentGroup.create({
      data: {
        tourneyId: tourney.id,
        groupNumber,
        channelId: gCh.id,
        embedMessageId: msg.id,
      },
    });
    return gCh.id;
  }

  /**
   * Transaction-safe team registration for a managed tournament.
   * Rejects duplicate owners, duplicate team names, duplicate Discord player tags, and full capacity.
   */
  public async registerTeam(params: {
    tourneyId: string;
    ownerId: string;
    teamName: string;
    playerIds: string[];
    registerMessageId?: string;
  }): Promise<
    | { ok: true; team: ManagedTournamentTeam; tourney: ManagedTournament }
    | { ok: false; reason: string }
  > {
    const cleanName = params.teamName.replace(/\s+/g, ' ').trim().slice(0, 60);
    const normalizedName = cleanName.toLowerCase();

    return this.db.$transaction(async (tx) => {
      const tourney = await tx.managedTournament.findUnique({ where: { id: params.tourneyId } });
      if (!tourney) return { ok: false as const, reason: 'Tournament not found.' };

      const [existingOwner, existingName, conflictingTags, occupied] = await Promise.all([
        tx.managedTournamentTeam.findUnique({
          where: { tourneyId_ownerId: { tourneyId: tourney.id, ownerId: params.ownerId } },
        }),
        tx.managedTournamentTeam.findUnique({
          where: { tourneyId_teamNameNormalized: { tourneyId: tourney.id, teamNameNormalized: normalizedName } },
        }),
        tx.managedTournamentPlayerTag.findMany({
          where: { tourneyId: tourney.id, discordUserId: { in: params.playerIds } },
          include: { team: { select: { teamName: true, teamNumber: true } } },
        }),
        tx.managedTournamentTeam.findMany({
          where: { tourneyId: tourney.id },
          select: { groupNumber: true, slotNumber: true },
        }),
      ]);

      if (existingOwner) {
        return {
          ok: false as const,
          reason: `You already registered **Team #${existingOwner.teamNumber} — ${existingOwner.teamName}**.`,
        };
      }
      if (existingName) {
        return {
          ok: false as const,
          reason: `Team name **${existingName.teamName}** is already registered (#${existingName.teamNumber}). Choose a different name.`,
        };
      }
      if (conflictingTags.length > 0) {
        const list = conflictingTags
          .map((c) => `<@${c.discordUserId}> (Team #${c.team.teamNumber})`)
          .join(', ');
        return {
          ok: false as const,
          reason: `Cannot register — already tagged in another team: ${list}.`,
        };
      }

      if (tourney.totalSlots !== null && occupied.length >= tourney.totalSlots) {
        return { ok: false as const, reason: 'All tournament slots are full!' };
      }

      // Find lowest free (groupNumber, slotNumber), 20 teams per group
      const taken = new Set(occupied.map((o) => `${o.groupNumber}:${o.slotNumber}`));
      let assignedGroup = 1;
      let assignedSlot = 1;
      let found = false;
      const maxIndex = tourney.totalSlots ?? occupied.length + 1;

      for (let i = 0; i < maxIndex; i++) {
        const g = Math.floor(i / 20) + 1;
        const s = (i % 20) + 1;
        if (!taken.has(`${g}:${s}`)) {
          assignedGroup = g;
          assignedSlot = s;
          found = true;
          break;
        }
      }
      if (!found) {
        return { ok: false as const, reason: 'All tournament slots are full!' };
      }

      const updatedTourney = await tx.managedTournament.update({
        where: { id: tourney.id },
        data: { nextTeamNumber: { increment: 1 } },
      });

      const team = await tx.managedTournamentTeam.create({
        data: {
          tourneyId: tourney.id,
          teamNumber: updatedTourney.nextTeamNumber,
          teamName: cleanName,
          teamNameNormalized: normalizedName,
          ownerId: params.ownerId,
          playerIds: params.playerIds,
          groupNumber: assignedGroup,
          slotNumber: assignedSlot,
          registerMessageId: params.registerMessageId ?? null,
        },
      });

      await tx.managedTournamentPlayerTag.createMany({
        data: params.playerIds.map((uid) => ({
          tourneyId: tourney.id,
          teamId: team.id,
          discordUserId: uid,
        })),
      });

      return { ok: true as const, team, tourney: updatedTourney };
    });
  }

  public async cancelTeamSlot(
    tourneyId: string,
    ownerId: string
  ): Promise<
    | { ok: true; team: ManagedTournamentTeam; tourney: ManagedTournament }
    | { ok: false; reason: string }
  > {
    return this.db.$transaction(async (tx) => {
      const tourney = await tx.managedTournament.findUnique({ where: { id: tourneyId } });
      if (!tourney) return { ok: false as const, reason: 'Tournament not found.' };

      const team = await tx.managedTournamentTeam.findUnique({
        where: { tourneyId_ownerId: { tourneyId, ownerId } },
      });
      if (!team) {
        return { ok: false as const, reason: 'You do not have a confirmed team slot in this tournament.' };
      }

      await tx.managedTournamentTeam.delete({ where: { id: team.id } }); // cascades tags
      return { ok: true as const, team, tourney };
    });
  }

  public async renameTeam(
    tourneyId: string,
    ownerId: string,
    newName: string
  ): Promise<
    | { ok: true; team: ManagedTournamentTeam; tourney: ManagedTournament }
    | { ok: false; reason: string }
  > {
    const cleanName = newName.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (cleanName.length < 2) {
      return { ok: false, reason: 'Team name must be at least 2 characters.' };
    }
    const normalizedName = cleanName.toLowerCase();

    return this.db.$transaction(async (tx) => {
      const tourney = await tx.managedTournament.findUnique({ where: { id: tourneyId } });
      if (!tourney) return { ok: false as const, reason: 'Tournament not found.' };

      const team = await tx.managedTournamentTeam.findUnique({
        where: { tourneyId_ownerId: { tourneyId, ownerId } },
      });
      if (!team) {
        return { ok: false as const, reason: 'You do not have a confirmed team slot in this tournament.' };
      }

      const conflict = await tx.managedTournamentTeam.findUnique({
        where: { tourneyId_teamNameNormalized: { tourneyId, teamNameNormalized: normalizedName } },
      });
      if (conflict && conflict.id !== team.id) {
        return { ok: false as const, reason: `Team name **${conflict.teamName}** is already taken.` };
      }

      const updated = await tx.managedTournamentTeam.update({
        where: { id: team.id },
        data: { teamName: cleanName, teamNameNormalized: normalizedName },
      });
      return { ok: true as const, team: updated, tourney };
    });
  }

  public async swapTeams(
    tourneyId: string,
    teamNumberA: number,
    teamNumberB: number
  ): Promise<
    | { ok: true; teamA: ManagedTournamentTeam; teamB: ManagedTournamentTeam; tourney: ManagedTournament }
    | { ok: false; reason: string }
  > {
    if (teamNumberA === teamNumberB) {
      return { ok: false, reason: 'Enter two different team numbers.' };
    }

    return this.db.$transaction(async (tx) => {
      const tourney = await tx.managedTournament.findUnique({ where: { id: tourneyId } });
      if (!tourney) return { ok: false as const, reason: 'Tournament not found.' };

      const [a, b] = await Promise.all([
        tx.managedTournamentTeam.findUnique({ where: { tourneyId_teamNumber: { tourneyId, teamNumber: teamNumberA } } }),
        tx.managedTournamentTeam.findUnique({ where: { tourneyId_teamNumber: { tourneyId, teamNumber: teamNumberB } } }),
      ]);
      if (!a || !b) {
        return { ok: false as const, reason: `Could not find both Team #${teamNumberA} and Team #${teamNumberB}.` };
      }

      // Atomic 3-step swap using sentinel (0, 0) to respect unique [tourneyId, groupNumber, slotNumber]
      await tx.managedTournamentTeam.update({
        where: { id: a.id },
        data: { groupNumber: 0, slotNumber: 0 },
      });
      const updatedB = await tx.managedTournamentTeam.update({
        where: { id: b.id },
        data: { groupNumber: a.groupNumber, slotNumber: a.slotNumber },
      });
      const updatedA = await tx.managedTournamentTeam.update({
        where: { id: a.id },
        data: { groupNumber: b.groupNumber, slotNumber: b.slotNumber },
      });

      return { ok: true as const, teamA: updatedA, teamB: updatedB, tourney };
    });
  }

  public async editSlotTeamName(
    tourneyId: string,
    groupNumber: number,
    slotNumber: number,
    newName: string
  ): Promise<
    | { ok: true; team: ManagedTournamentTeam; tourney: ManagedTournament }
    | { ok: false; reason: string }
  > {
    const cleanName = newName.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (cleanName.length < 2) {
      return { ok: false, reason: 'Team name must be at least 2 characters.' };
    }
    const normalizedName = cleanName.toLowerCase();

    return this.db.$transaction(async (tx) => {
      const tourney = await tx.managedTournament.findUnique({ where: { id: tourneyId } });
      if (!tourney) return { ok: false as const, reason: 'Tournament not found.' };

      const team = await tx.managedTournamentTeam.findUnique({
        where: { tourneyId_groupNumber_slotNumber: { tourneyId, groupNumber, slotNumber } },
      });
      if (!team) {
        return {
          ok: false as const,
          reason: `Slot ${String(slotNumber).padStart(2, '0')} in Group ${groupNumber} is currently empty.`,
        };
      }

      const conflict = await tx.managedTournamentTeam.findUnique({
        where: { tourneyId_teamNameNormalized: { tourneyId, teamNameNormalized: normalizedName } },
      });
      if (conflict && conflict.id !== team.id) {
        return { ok: false as const, reason: `Team name **${conflict.teamName}** is already taken.` };
      }

      const updated = await tx.managedTournamentTeam.update({
        where: { id: team.id },
        data: { teamName: cleanName, teamNameNormalized: normalizedName },
      });
      return { ok: true as const, team: updated, tourney };
    });
  }

  public async removeTeamBySlot(
    tourneyId: string,
    groupNumber: number,
    slotNumber: number
  ): Promise<
    | { ok: true; team: ManagedTournamentTeam; tourney: ManagedTournament }
    | { ok: false; reason: string }
  > {
    return this.db.$transaction(async (tx) => {
      const tourney = await tx.managedTournament.findUnique({ where: { id: tourneyId } });
      if (!tourney) return { ok: false as const, reason: 'Tournament not found.' };

      const team = await tx.managedTournamentTeam.findUnique({
        where: { tourneyId_groupNumber_slotNumber: { tourneyId, groupNumber, slotNumber } },
      });
      if (!team) {
        return {
          ok: false as const,
          reason: `Slot ${String(slotNumber).padStart(2, '0')} in Group ${groupNumber} is already empty.`,
        };
      }

      await tx.managedTournamentTeam.delete({ where: { id: team.id } }); // cascades player tags
      return { ok: true as const, team, tourney };
    });
  }

  public async syncDiscordAfterCancel(guild: Guild, tourney: ManagedTournament, team: ManagedTournamentTeam): Promise<void> {
    const member = await guild.members.fetch(team.ownerId).catch(() => null);
    if (member && member.roles.cache.has(tourney.confirmedTeamRoleId)) {
      await member.roles.remove(tourney.confirmedTeamRoleId, 'Cancelled tournament slot').catch(() => undefined);
    }
    await this.refreshGroupEmbed(guild, tourney.id, team.groupNumber);

    if (team.confirmedLogMessageId) {
      const ch = (await guild.channels.fetch(tourney.confirmedTeamsChannelId).catch(() => null)) as TextChannel | null;
      if (ch && ch.type === ChannelType.GuildText) {
        const logMsg = await ch.messages.fetch(team.confirmedLogMessageId).catch(() => null);
        if (logMsg) {
          await logMsg
            .edit({
              embeds: [
                EmbedFactory.error(
                  `Team #${team.teamNumber} (CANCELLED)`,
                  `**Team Name:** ${team.teamName}\n**Owner:** <@${team.ownerId}> (\`${team.ownerId}\`)\n*Slot freed: Group ${team.groupNumber}, Slot ${team.slotNumber}*`
                ),
              ],
            })
            .catch(() => undefined);
        }
      }
    }
  }

  public async syncDiscordAfterRename(guild: Guild, tourney: ManagedTournament, team: ManagedTournamentTeam): Promise<void> {
    await this.refreshGroupEmbed(guild, tourney.id, team.groupNumber);
    if (team.confirmedLogMessageId) {
      const ch = (await guild.channels.fetch(tourney.confirmedTeamsChannelId).catch(() => null)) as TextChannel | null;
      if (ch && ch.type === ChannelType.GuildText) {
        const logMsg = await ch.messages.fetch(team.confirmedLogMessageId).catch(() => null);
        if (logMsg) {
          const playersText = team.playerIds.map((id) => `<@${id}>`).join(' ');
          await logMsg
            .edit({
              embeds: [
                EmbedFactory.success(
                  `Team #${team.teamNumber}`,
                  `**Team Name:** ${team.teamName}\n**Owner:** <@${team.ownerId}> (\`${team.ownerId}\`)\n**Players:** ${playersText}\n**Placement:** Group ${team.groupNumber}, Slot ${team.slotNumber}`
                ),
              ],
            })
            .catch(() => undefined);
        }
      }
    }
  }

  public async syncDiscordAfterSwap(
    guild: Guild,
    tourney: ManagedTournament,
    teamA: ManagedTournamentTeam,
    teamB: ManagedTournamentTeam
  ): Promise<void> {
    const groups = [...new Set([teamA.groupNumber, teamB.groupNumber])];
    await Promise.all(groups.map((g) => this.refreshGroupEmbed(guild, tourney.id, g)));
  }

  public async repostSlotManagerPanel(
    guild: Guild,
    prefixRaw: string
  ): Promise<{ tourney: ManagedTournament; channelId: string; groupsRefreshed: number }> {
    const prefix = sanitizePrefix(prefixRaw);
    const tourney = await this.db.managedTournament.findUnique({
      where: { guildId_prefix: { guildId: guild.id, prefix } },
      include: { groups: true },
    });
    if (!tourney) {
      throw new Error(`No tournament found with prefix \`${prefix}\`.`);
    }

    const ch =
      (guild.channels.cache.get(tourney.slotManagerChannelId) as TextChannel | undefined) ??
      ((await guild.channels.fetch(tourney.slotManagerChannelId).catch(() => null)) as TextChannel | null);
    if (!ch || ch.type !== ChannelType.GuildText) {
      throw new Error('Slot Manager channel no longer exists.');
    }

    if (tourney.slotManagerMessageId) {
      await ch.messages.delete(tourney.slotManagerMessageId).catch(() => undefined);
    }

    const sent = await ch.send({
      embeds: [buildSlotManagerEmbed(tourney)],
      components: buildSlotManagerComponents(tourney.id),
    });

    const updated = await this.db.managedTournament.update({
      where: { id: tourney.id },
      data: { slotManagerMessageId: sent.id },
    });

    // Recover any group channels created under the private category if DB rows are missing
    const knownGroups = new Set(tourney.groups.map((g) => g.groupNumber));
    await guild.channels.fetch().catch(() => undefined);
    const escapedPrefix = tourney.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const groupNameRegex = new RegExp(`^${escapedPrefix}[｜-]group-(\\d+)$`, 'i');
    for (const c of guild.channels.cache.values()) {
      if (c.type !== ChannelType.GuildText || c.parentId !== tourney.privateCategoryId) continue;
      const m = c.name.match(groupNameRegex);
      if (!m) continue;
      const groupNum = Number(m[1]);
      if (!Number.isInteger(groupNum) || groupNum < 1 || knownGroups.has(groupNum)) continue;
      await this.db.managedTournamentGroup
        .create({
          data: {
            tourneyId: tourney.id,
            groupNumber: groupNum,
            channelId: c.id,
          },
        })
        .catch(() => undefined);
      knownGroups.add(groupNum);
    }

    const sortedGroups = [...knownGroups].sort((a, b) => a - b);
    for (const gNum of sortedGroups) {
      await this.refreshGroupEmbed(guild, tourney.id, gNum);
    }

    this.invalidateCache();
    return { tourney: updated, channelId: ch.id, groupsRefreshed: sortedGroups.length };
  }

  public async toggleGroupsVisibility(
    guild: Guild,
    prefix: string,
    makePublic: boolean
  ): Promise<{ tourney: ManagedTournament; updatedCount: number }> {
    const cleaned = sanitizePrefix(prefix);
    const tourney = await this.db.managedTournament.findUnique({
      where: { guildId_prefix: { guildId: guild.id, prefix: cleaned } },
      include: { groups: true },
    });
    if (!tourney) {
      throw new Error(`No tournament found with prefix \`${cleaned}\`.`);
    }

    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    const settings = await this.db.guildSettings.findUnique({ where: { guildId: guild.id } });
    const overwrites = makePublic
      ? [
          {
            id: guild.roles.everyone.id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
            deny: [
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.CreatePublicThreads,
              PermissionFlagsBits.CreatePrivateThreads,
            ],
          },
          ...(me
            ? [
                {
                  id: me.id,
                  allow: [
                    PermissionFlagsBits.ViewChannel,
                    PermissionFlagsBits.SendMessages,
                    PermissionFlagsBits.EmbedLinks,
                    PermissionFlagsBits.ManageChannels,
                  ],
                },
              ]
            : []),
        ]
      : me
        ? this.buildPrivateOverwrites(guild, me.id, settings?.adminRoleIds ?? [])
        : [];

    let updatedCount = 0;
    for (const g of tourney.groups) {
      const ch =
        (guild.channels.cache.get(g.channelId) as TextChannel | undefined) ??
        ((await guild.channels.fetch(g.channelId).catch(() => null)) as TextChannel | null);
      if (ch && ch.type === ChannelType.GuildText) {
        await ch.permissionOverwrites.set(overwrites).catch(() => undefined);
        updatedCount++;
      }
    }

    const updated = await this.db.managedTournament.update({
      where: { id: tourney.id },
      data: { groupsPublic: makePublic },
    });
    this.invalidateCache();
    return { tourney: updated, updatedCount };
  }

  public async handleMessage(message: Message): Promise<boolean> {
    if (!message.guild || !message.guildId || message.author.bot) return false;
    const idx = await this.getChannelIndex();

    // 1. Tournament #ss-verify channel: 4 unique follow screenshots of tournament's Instagram handle
    const ssTourney = idx.bySsChannel.get(message.channelId);
    if (ssTourney) {
      const imageAttachments = [...message.attachments.values()].filter(
        (a) =>
          (a.contentType ?? '').startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(a.name ?? '')
      );
      if (imageAttachments.length === 0) {
        await message.react('❌').catch(() => undefined);
        return true;
      }

      const pendingReact = message.react('⏳').catch(() => null);
      const target = { platform: 'INSTAGRAM' as const, target: ssTourney.instaHandle };
      let accepted = 0;
      const errors: string[] = [];

      const downloads = await Promise.all(
        imageAttachments.map(async (att) => {
          const res = await fetch(att.url).catch(() => null);
          if (!res?.ok) return null;
          return Buffer.from(await res.arrayBuffer());
        })
      );

      for (const buf of downloads) {
        if (!buf) {
          errors.push('Could not download image attachment.');
          continue;
        }
        let sha256: string;
        let perceptualHash: string;
        try {
          const hashes = await computeImageHashes(buf);
          sha256 = hashes.sha256;
          perceptualHash = hashes.perceptualHash;
        } catch {
          errors.push('Could not read that file as a valid screenshot.');
          continue;
        }

        const [exactDup, priorHashes] = await Promise.all([
          this.db.managedTournamentSsProgress.findUnique({
            where: { tourneyId_imageSha256: { tourneyId: ssTourney.id, imageSha256: sha256 } },
            select: { id: true },
          }),
          this.db.managedTournamentSsProgress.findMany({
            where: { tourneyId: ssTourney.id, perceptualHash: { not: null } },
            select: { perceptualHash: true, userId: true },
            orderBy: { createdAt: 'desc' },
            take: 300,
          }),
        ]);

        if (exactDup) {
          errors.push('Duplicate screenshot rejected. Upload a fresh screenshot from a different account.');
          continue;
        }
        const isNearDup = priorHashes.some((p) => {
          if (!p.perceptualHash) return false;
          const dist = hammingDistanceHex(perceptualHash, p.perceptualHash);
          return dist === 0 || (p.userId === message.author.id && dist <= 2);
        });
        if (isNearDup) {
          errors.push('Screenshot looks too similar to one already submitted. Use screenshots from different accounts.');
          continue;
        }

        // Dual-pass dark-mode-aware reading (reuses shared warm worker)
        let passed = false;
        let sawTargetNoFollow = false;
        let sawFollowNoTarget = false;
        try {
          const p1 = this.extractor.extractTextPass
            ? await this.extractor.extractTextPass(buf, 'primary')
            : await this.extractor.extractText(buf);
          let check = matchTargetFromOcrText(target, p1.text, p1.confidence);
          if (!check.passes && this.extractor.extractTextPass) {
            const p2 = await this.extractor.extractTextPass(buf, 'sparse');
            check = matchTargetFromOcrText(target, `${p1.text}\n${p2.text}`, Math.max(p1.confidence, p2.confidence));
          }
          passed = check.passes;
          sawTargetNoFollow = check.hasUsername && !check.hasEvidence;
          sawFollowNoTarget = check.hasEvidence && !check.hasUsername;
        } catch {
          passed = false;
        }

        if (!passed) {
          if (sawTargetNoFollow) {
            errors.push(`Found \`@${ssTourney.instaHandle}\`, but **"Following"** was not clearly visible.`);
          } else if (sawFollowNoTarget) {
            errors.push(`Wrong account screenshot. Please follow **\`@${ssTourney.instaHandle}\`**.`);
          } else {
            errors.push(`Could not confirm follow of **\`@${ssTourney.instaHandle}\`**. Upload a clear, uncropped screenshot.`);
          }
          continue;
        }

        await this.db.managedTournamentSsProgress.create({
          data: {
            tourneyId: ssTourney.id,
            userId: message.author.id,
            imageSha256: sha256,
            perceptualHash,
            messageId: message.id,
          },
        });
        accepted++;
      }

      const total = await this.db.managedTournamentSsProgress.count({
        where: { tourneyId: ssTourney.id, userId: message.author.id },
      });
      const botUserId = message.client.user?.id;
      const clearPending = async () => {
        const r = await pendingReact;
        if (r && botUserId) await r.users.remove(botUserId).catch(() => undefined);
      };

      if (accepted === 0) {
        await clearPending();
        await message.react('❌').catch(() => undefined);
        const errReply = await message
          .reply({
            embeds: [
              EmbedFactory.error(
                'Screenshot Rejected',
                `${errors[0] ?? 'Screenshot did not match the required account.'}\nProgress: **${Math.min(total, ssTourney.requiredSsCount)}/${ssTourney.requiredSsCount}**`
              ),
            ],
          })
          .catch(() => null);
        if (errReply) setTimeout(() => void errReply.delete().catch(() => undefined), 18_000);
        return true;
      }

      if (total >= ssTourney.requiredSsCount) {
        await clearPending();
        await message.react('✅').catch(() => undefined);
        const member =
          message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
        if (member && !member.roles.cache.has(ssTourney.ssVerifyRoleId)) {
          await member.roles
            .add(ssTourney.ssVerifyRoleId, `Verified ${ssTourney.requiredSsCount} screenshots for ${ssTourney.name}`)
            .catch(() => undefined);
        }
        await message
          .reply({
            embeds: [
              EmbedFactory.success(
                `Verification Complete (${ssTourney.requiredSsCount}/${ssTourney.requiredSsCount})`,
                `You received <@&${ssTourney.ssVerifyRoleId}>!\nNow open <#${ssTourney.registerHereChannelId}> and post your **Team Name** with **${requiredTagCountForMode(ssTourney.mode)} Discord tag(s)**.`
              ),
            ],
          })
          .catch(() => undefined);
      } else {
        const note = errors.length > 0 ? `\n*Ignored image:* ${errors[0]}` : '';
        await message
          .reply({
            embeds: [
              EmbedFactory.info(
                `Progress: ${total}/${ssTourney.requiredSsCount}`,
                `Accepted **${accepted}** screenshot(s). Upload **${ssTourney.requiredSsCount - total}** more from different accounts.${note}`
              ),
            ],
          })
          .catch(() => undefined);
      }
      return true;
    }

    // 2. Tournament #register-here channel: Team Name + unique Discord tags
    const regTourney = idx.byRegisterChannel.get(message.channelId);
    if (regTourney) {
      if (message.content.trim().startsWith('/')) return false;

      const requiredTags = requiredTagCountForMode(regTourney.mode);
      const parsed = parseRegistrationMessage(message.content, requiredTags);
      if (!parsed.ok) {
        await message.react('❌').catch(() => undefined);
        const reply = await message
          .reply({ embeds: [EmbedFactory.error('Invalid Registration', parsed.reason)] })
          .catch(() => null);
        if (reply) setTimeout(() => void reply.delete().catch(() => undefined), 15_000);
        return true;
      }

      const result = await this.registerTeam({
        tourneyId: regTourney.id,
        ownerId: message.author.id,
        teamName: parsed.teamName,
        playerIds: parsed.playerIds,
        registerMessageId: message.id,
      });

      if (!result.ok) {
        await message.react('❌').catch(() => undefined);
        const reply = await message
          .reply({ embeds: [EmbedFactory.error('Registration Rejected', result.reason)] })
          .catch(() => null);
        if (reply) setTimeout(() => void reply.delete().catch(() => undefined), 15_000);
        return true;
      }

      const { team, tourney } = result;
      await message.react('✅').catch(() => undefined);

      // Assign <prefix> | Confirmed Team role
      const member =
        message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
      if (member && !member.roles.cache.has(tourney.confirmedTeamRoleId)) {
        await member.roles
          .add(tourney.confirmedTeamRoleId, `Confirmed Team #${team.teamNumber}: ${team.teamName}`)
          .catch(() => undefined);
      }

      // Ensure group channel exists (supports Limited auto-expanding groups!)
      const groupChannelId = await this.ensureGroupChannelExists(
        message.guild,
        tourney,
        team.groupNumber
      );
      await this.refreshGroupEmbed(message.guild, tourney.id, team.groupNumber);

      // Post sequential record to private #confirmed-teams (Owner/Admin only)
      const confirmedCh = (await message.guild.channels
        .fetch(tourney.confirmedTeamsChannelId)
        .catch(() => null)) as TextChannel | null;
      if (confirmedCh && confirmedCh.type === ChannelType.GuildText) {
        const playersText = team.playerIds.map((id) => `<@${id}>`).join(' ');
        const logMsg = await confirmedCh
          .send({
            embeds: [
              EmbedFactory.success(
                `Team #${team.teamNumber}`,
                `**Team Name:** ${team.teamName}\n**Owner:** <@${team.ownerId}> (\`${team.ownerId}\`)\n**Players:** ${playersText}\n**Placement:** Group ${team.groupNumber}, Slot ${String(team.slotNumber).padStart(2, '0')}`
              ),
            ],
          })
          .catch(() => null);
        if (logMsg) {
          await this.db.managedTournamentTeam.update({
            where: { id: team.id },
            data: { confirmedLogMessageId: logMsg.id },
          });
        }
      }

      const paddedSlot = String(team.slotNumber).padStart(2, '0');
      const groupLine =
        tourney.groupsPublic && groupChannelId
          ? `**Group:** Group ${team.groupNumber} (<#${groupChannelId}>)\n**Slot:** Slot ${paddedSlot}`
          : `**Group:** Group ${team.groupNumber}\n**Slot:** Slot ${paddedSlot}`;
      const groupNote = tourney.groupsPublic
        ? `Check the live slotlist in <#${groupChannelId}> or manage your slot in <#${tourney.slotManagerChannelId}>.`
        : `Manage your slot or view **My Groups** in <#${tourney.slotManagerChannelId}>. *(Group channels stay private until staff unlocks them.)*`;

      await message
        .reply({
          embeds: [
            EmbedFactory.success(
              `Team #${team.teamNumber} Confirmed`,
              `**Team Name:** ${team.teamName}\n**Owner:** <@${team.ownerId}>\n${groupLine}\n**Role:** <@&${tourney.confirmedTeamRoleId}>\n\nConfirmed — you can participate now!\n${groupNote}`
            ),
          ],
        })
        .catch(() => undefined);
      return true;
    }

    return false;
  }
}
