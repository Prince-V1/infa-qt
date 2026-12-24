import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
  type ButtonInteraction,
  type Guild,
  type TextChannel,
} from 'discord.js';
import type { PrismaClient } from '@infa-qt/db';
import { EmbedFactory } from '../embeds/EmbedFactory.js';

export class TicketService {
  constructor(private readonly db: PrismaClient) {}

  public async setupPanel(params: {
    guild: Guild;
    panelChannel?: TextChannel | null;
    categoryId?: string | null;
    staffRoleId?: string | null;
    transcriptChannelId?: string | null;
    title?: string;
    description?: string;
    actorId: string;
  }) {
    const me = params.guild.members.me ?? (await params.guild.members.fetchMe().catch(() => null));
    if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
      throw new Error('Missing "Manage Channels" permission. Enable it for INFA QT in Server Settings → Roles.');
    }

    const existingConfig = await this.db.ticketConfig.findUnique({ where: { guildId: params.guild.id } });
    const title = params.title ?? 'Support Tickets';
    const description =
      params.description ??
      'Need help from staff, scrim support, or dispute resolution? Click **Open Ticket** below to create a private ticket.';

    const canManageOverwrites =
      me.permissions.has(PermissionFlagsBits.ManageRoles) ||
      me.permissions.has(PermissionFlagsBits.Administrator);

    // Ensure dedicated "ticket" role exists so ONLY members with the "ticket" role can see user-created tickets
    let staffRoleId = params.staffRoleId ?? existingConfig?.staffRoleId ?? null;
    if (!staffRoleId && canManageOverwrites) {
      let ticketRole = params.guild.roles.cache.find((r) => r.name.toLowerCase() === 'ticket') ?? null;
      if (!ticketRole) {
        ticketRole = await params.guild.roles.create({
          name: 'ticket',
          color: '#10B981',
          reason: `Auto-created by INFA QT /ticket setup (${params.actorId})`,
        });
      }
      staffRoleId = ticketRole.id;
    }

    // Step 1: Resolve or auto-create PUBLIC category "Help & Support"
    let categoryId = params.categoryId ?? existingConfig?.categoryId ?? null;
    let categoryChannel =
      categoryId
        ? (params.guild.channels.cache.get(categoryId) ??
            (await params.guild.channels.fetch(categoryId).catch(() => null)))
        : null;

    let createdNewCategory = false;
    if (!categoryChannel || categoryChannel.type !== ChannelType.GuildCategory) {
      // Also reuse an existing "Help & Support" category if one already exists
      const byName = params.guild.channels.cache.find(
        (c) =>
          c.type === ChannelType.GuildCategory &&
          c.name.trim().toLowerCase() === 'help & support'
      );
      if (byName) {
        categoryChannel = byName;
      } else {
        categoryChannel = await params.guild.channels.create({
          name: 'Help & Support',
          type: ChannelType.GuildCategory,
          ...(canManageOverwrites
            ? {
                permissionOverwrites: [
                  {
                    id: params.guild.roles.everyone.id,
                    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
                  },
                  {
                    id: me.id,
                    allow: [
                      PermissionFlagsBits.ViewChannel,
                      PermissionFlagsBits.SendMessages,
                      PermissionFlagsBits.EmbedLinks,
                      PermissionFlagsBits.ManageChannels,
                      PermissionFlagsBits.ReadMessageHistory,
                    ],
                  },
                ],
              }
            : {}),
          reason: `INFA QT Help & Support ticket category setup by ${params.actorId}`,
        });
        createdNewCategory = true;
      }
    }
    categoryId = categoryChannel.id;

    if (createdNewCategory) {
      await new Promise((r) => setTimeout(r, 900));
      await params.guild.channels.fetch(categoryId).catch(() => undefined);
    }

    // Step 2: Locked channel permission overwrites (public view, locked from sending/threads/reactions)
    const lockedOverwrites = [
      {
        id: params.guild.roles.everyone.id,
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
        id: me.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      ...(staffRoleId && params.guild.roles.cache.has(staffRoleId)
        ? [
            {
              id: staffRoleId,
              allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
              deny: [PermissionFlagsBits.SendMessages],
            },
          ]
        : []),
    ];

    // Step 3: Resolve or auto-create locked ". ticket" (・ticket) channel under "Help & Support"
    let panelChannel: TextChannel | null = params.panelChannel ?? null;
    if (!panelChannel && existingConfig?.panelChannelId) {
      const existingCh =
        params.guild.channels.cache.get(existingConfig.panelChannelId) ??
        (await params.guild.channels.fetch(existingConfig.panelChannelId).catch(() => null));
      if (existingCh && existingCh.type === ChannelType.GuildText) {
        panelChannel = existingCh as TextChannel;
      }
    }

    if (!panelChannel) {
      const createTicketChannel = async (name: string) => {
        for (let attempt = 1; attempt <= 4; attempt++) {
          try {
            return (await params.guild.channels.create({
              name,
              type: ChannelType.GuildText,
              parent: categoryId!,
              topic: 'Click Open Ticket below to contact INFA QT staff. This channel is locked.',
              ...(canManageOverwrites ? { permissionOverwrites: lockedOverwrites } : {}),
              reason: `INFA QT locked ticket panel channel setup by ${params.actorId}`,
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
        throw new Error('Could not create ticket panel channel under Help & Support.');
      };

      try {
        panelChannel = await createTicketChannel('・ticket');
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        // Fallback to plain "ticket" if Discord rejects Unicode dot in channel name
        if (msg.includes('CHANNEL_NAME') || msg.includes('Invalid Form Body')) {
          panelChannel = await createTicketChannel('ticket');
        } else {
          throw err;
        }
      }
    } else {
      // Move provided/reused channel under Help & Support and lock it
      if (panelChannel.parentId !== categoryId) {
        await panelChannel.setParent(categoryId, { lockPermissions: false }).catch(() => undefined);
      }
      if (canManageOverwrites) {
        await panelChannel.permissionOverwrites.set(lockedOverwrites).catch(() => undefined);
      }
    }

    // Remove previous panel message if re-running setup cleanly
    if (existingConfig?.panelMessageId && existingConfig.panelChannelId === panelChannel.id) {
      await panelChannel.messages.delete(existingConfig.panelMessageId).catch(() => undefined);
    }

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('ticket:open')
        .setLabel('Open Ticket')
        .setEmoji('🎫')
        .setStyle(ButtonStyle.Success)
    );

    const msg = await panelChannel.send({
      embeds: [EmbedFactory.info(title, description)],
      components: [row],
    });

    const config = await this.db.ticketConfig.upsert({
      where: { guildId: params.guild.id },
      update: {
        panelChannelId: panelChannel.id,
        panelMessageId: msg.id,
        categoryId,
        staffRoleId: staffRoleId ?? null,
        transcriptChannelId: params.transcriptChannelId ?? null,
        title,
        description,
      },
      create: {
        guildId: params.guild.id,
        panelChannelId: panelChannel.id,
        panelMessageId: msg.id,
        categoryId,
        staffRoleId: staffRoleId ?? null,
        transcriptChannelId: params.transcriptChannelId ?? null,
        title,
        description,
      },
    });

    return { config, messageId: msg.id, categoryId, panelChannelId: panelChannel.id, staffRoleId };
  }

  public async handleOpenButton(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;
    await interaction.deferReply({ ephemeral: true });

    const config = await this.db.ticketConfig.findUnique({ where: { guildId: interaction.guildId } });
    if (!config) {
      await interaction.editReply({
        embeds: [EmbedFactory.error('Tickets Not Configured', 'An admin must run `/ticket setup` first.')],
      });
      return;
    }

    const existing = await this.db.ticket.findFirst({
      where: { guildId: interaction.guildId, openerId: interaction.user.id, status: 'OPEN' },
    });
    if (existing) {
      await interaction.editReply({
        embeds: [EmbedFactory.warning('Ticket Already Open', `You already have an open ticket: <#${existing.channelId}>.`)],
      });
      return;
    }

    const updatedConfig = await this.db.ticketConfig.update({
      where: { guildId: interaction.guildId },
      data: { ticketCounter: { increment: 1 } },
    });
    const num = updatedConfig.ticketCounter;
    const chName = `ticket-${String(num).padStart(4, '0')}`;

    const botId = interaction.guild.members.me?.id ?? interaction.client.user.id;
    const overwrites = [
      { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: interaction.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      {
        id: botId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      ...(config.staffRoleId && interaction.guild.roles.cache.has(config.staffRoleId)
        ? [
            {
              id: config.staffRoleId,
              allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.AttachFiles,
                PermissionFlagsBits.ReadMessageHistory,
              ],
            },
          ]
        : []),
    ];

    let parentId: string | undefined;
    if (config.categoryId) {
      const cat =
        interaction.guild.channels.cache.get(config.categoryId) ??
        (await interaction.guild.channels.fetch(config.categoryId).catch(() => null));
      if (cat && cat.type === ChannelType.GuildCategory) parentId = cat.id;
    }

    const ticketChannel = await interaction.guild.channels.create({
      name: chName,
      type: ChannelType.GuildText,
      ...(parentId ? { parent: parentId } : {}),
      topic: `Ticket #${num} opened by ${interaction.user.tag} (${interaction.user.id})`,
      permissionOverwrites: overwrites,
    });

    const ticket = await this.db.ticket.create({
      data: {
        guildId: interaction.guildId,
        ticketNumber: num,
        channelId: ticketChannel.id,
        openerId: interaction.user.id,
      },
    });

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`ticket:claim:${ticket.id}`).setLabel('Claim').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`ticket:close:${ticket.id}`).setLabel('Close').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`ticket:delete:${ticket.id}`).setLabel('Delete').setStyle(ButtonStyle.Danger)
    );

    const staffPing = config.staffRoleId ? `<@&${config.staffRoleId}>` : '';
    await ticketChannel.send({
      content: `<@${interaction.user.id}> ${staffPing}`.trim(),
      embeds: [
        EmbedFactory.success(
          `Ticket #${String(num).padStart(4, '0')}`,
          `Welcome <@${interaction.user.id}>! Please explain your issue clearly. Staff will assist you shortly.`
        ),
      ],
      components: [row],
    });

    await interaction.editReply({
      embeds: [EmbedFactory.success('Ticket Created', `Your private ticket is open: <#${ticketChannel.id}>`)],
    });
  }

  public async handleTicketAction(
    interaction: ButtonInteraction,
    action: 'claim' | 'close' | 'delete',
    ticketId: string
  ): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;
    const ticket = await this.db.ticket.findFirst({
      where: { id: ticketId, guildId: interaction.guildId },
    });
    if (!ticket) {
      await interaction.reply({ embeds: [EmbedFactory.error('Not Found', 'Ticket record not found.')], ephemeral: true });
      return;
    }

    const config = await this.db.ticketConfig.findUnique({ where: { guildId: interaction.guildId } });
    const memberRoleIds =
      interaction.member && 'roles' in interaction.member
        ? Array.isArray(interaction.member.roles)
          ? interaction.member.roles
          : [...interaction.member.roles.cache.keys()]
        : [];
    const isStaff =
      interaction.guild.ownerId === interaction.user.id ||
      interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ||
      (config?.staffRoleId ? memberRoleIds.includes(config.staffRoleId) : false);

    if (action === 'claim') {
      if (!isStaff) {
        await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', 'Only staff can claim tickets.')], ephemeral: true });
        return;
      }
      await this.db.ticket.update({ where: { id: ticket.id }, data: { claimedBy: interaction.user.id } });
      await interaction.reply({ embeds: [EmbedFactory.success('Ticket Claimed', `<@${interaction.user.id}> is now handling this ticket.`)] });
      return;
    }

    if (action === 'close') {
      if (!isStaff && interaction.user.id !== ticket.openerId) {
        await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', 'Only staff or the ticket opener can close this ticket.')], ephemeral: true });
        return;
      }
      await interaction.deferReply();
      await this.closeTicketChannel(interaction.guild, ticket.channelId, interaction.user.id);
      await interaction.editReply({ embeds: [EmbedFactory.warning('Ticket Closed', `Closed by <@${interaction.user.id}>. Transcript saved if configured.`)] });
      return;
    }

    if (action === 'delete') {
      if (!isStaff) {
        await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', 'Only staff can delete ticket channels.')], ephemeral: true });
        return;
      }
      await interaction.reply({ embeds: [EmbedFactory.error('Deleting Ticket', 'Channel will be deleted in 3 seconds...')] });
      setTimeout(() => {
        void interaction.guild?.channels.delete(ticket.channelId).catch(() => undefined);
      }, 3000);
    }
  }

  public async closeTicketChannel(guild: Guild, channelId: string, closedBy: string): Promise<void> {
    const ticket = await this.db.ticket.findUnique({ where: { channelId } });
    if (!ticket) return;

    await this.db.ticket.update({
      where: { id: ticket.id },
      data: { status: 'CLOSED', closedBy, closedAt: new Date() },
    });

    const ch = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));
    if (ch && ch.type === ChannelType.GuildText) {
      await ch.permissionOverwrites.edit(ticket.openerId, { SendMessages: false }).catch(() => undefined);

      const config = await this.db.ticketConfig.findUnique({ where: { guildId: guild.id } });
      if (config?.transcriptChannelId) {
        const transcriptCh =
          guild.channels.cache.get(config.transcriptChannelId) ??
          (await guild.channels.fetch(config.transcriptChannelId).catch(() => null));
        if (transcriptCh && transcriptCh.isTextBased() && 'send' in transcriptCh) {
          const msgs = await ch.messages.fetch({ limit: 100 }).catch(() => null);
          const lines = msgs
            ? [...msgs.values()]
                .reverse()
                .map((m) => `[${new Date(m.createdTimestamp).toISOString()}] ${m.author.tag}: ${m.content || '[embed/attachment]'}`)
                .join('\n')
            : 'No messages fetched.';
          const file = new AttachmentBuilder(Buffer.from(lines, 'utf8'), {
            name: `ticket-${String(ticket.ticketNumber).padStart(4, '0')}-transcript.txt`,
          });
          await transcriptCh
            .send({
              embeds: [
                EmbedFactory.info(
                  `Ticket #${String(ticket.ticketNumber).padStart(4, '0')} Transcript`,
                  `Opened by: <@${ticket.openerId}>\nClosed by: <@${closedBy}>`
                ),
              ],
              files: [file],
            })
            .catch(() => undefined);
        }
      }
    }
  }
}
