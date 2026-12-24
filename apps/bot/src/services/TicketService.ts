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
    panelChannel: TextChannel;
    categoryId?: string | null;
    staffRoleId?: string | null;
    transcriptChannelId?: string | null;
    title?: string;
    description?: string;
    actorId: string;
  }) {
    const title = params.title ?? 'Support Tickets';
    const description =
      params.description ??
      'Need help from staff, scrim support, or dispute resolution? Click **Open Ticket** below to create a private channel.';

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('ticket:open')
        .setLabel('Open Ticket')
        .setEmoji('🎫')
        .setStyle(ButtonStyle.Success)
    );

    const msg = await params.panelChannel.send({
      embeds: [EmbedFactory.info(title, description)],
      components: [row],
    });

    const config = await this.db.ticketConfig.upsert({
      where: { guildId: params.guild.id },
      update: {
        panelChannelId: params.panelChannel.id,
        panelMessageId: msg.id,
        categoryId: params.categoryId ?? null,
        staffRoleId: params.staffRoleId ?? null,
        transcriptChannelId: params.transcriptChannelId ?? null,
        title,
        description,
      },
      create: {
        guildId: params.guild.id,
        panelChannelId: params.panelChannel.id,
        panelMessageId: msg.id,
        categoryId: params.categoryId ?? null,
        staffRoleId: params.staffRoleId ?? null,
        transcriptChannelId: params.transcriptChannelId ?? null,
        title,
        description,
      },
    });

    return { config, messageId: msg.id };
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
