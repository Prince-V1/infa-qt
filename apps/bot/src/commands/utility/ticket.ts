import { ChannelType, SlashCommandBuilder, type TextChannel } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const ticketCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Set up and manage the support ticket system')
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setDescription('Auto-create public Help & Support category + locked ・ticket channel with panel')
        .addChannelOption((o) =>
          o
            .setName('channel')
            .setDescription('Optional existing channel to lock & use (leave empty to auto-create ・ticket)')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(false)
        )
        .addChannelOption((o) =>
          o
            .setName('category')
            .setDescription('Optional category (defaults to auto-creating public "Help & Support")')
            .addChannelTypes(ChannelType.GuildCategory)
        )
        .addRoleOption((o) => o.setName('staff_role').setDescription('Staff role that can view & manage tickets'))
        .addChannelOption((o) =>
          o
            .setName('transcript_channel')
            .setDescription('Channel where closed ticket transcripts are saved')
            .addChannelTypes(ChannelType.GuildText)
        )
        .addStringOption((o) => o.setName('title').setDescription('Panel embed title'))
        .addStringOption((o) => o.setName('description').setDescription('Panel embed description'))
    )
    .addSubcommand((sub) => sub.setName('close').setDescription('Close the current ticket channel'))
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add a user to the current ticket channel')
        .addUserOption((o) => o.setName('user').setDescription('User to add').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a user from the current ticket channel')
        .addUserOption((o) => o.setName('user').setDescription('User to remove').setRequired(true))
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List all open tickets in this server')),

  async execute(interaction, { client }) {
    if (!interaction.guild || !interaction.guildId) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'setup') {
      const roleIds =
        interaction.member && 'roles' in interaction.member
          ? Array.isArray(interaction.member.roles)
            ? interaction.member.roles
            : [...interaction.member.roles.cache.keys()]
          : [];
      await client.services.permissions.assertCanPerform(
        {
          guildId: interaction.guildId,
          userId: interaction.user.id,
          roleIds,
          isGuildOwner: interaction.guild.ownerId === interaction.user.id,
          discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
        },
        'SERVER_SETUP'
      );

      await interaction.deferReply({ ephemeral: true });
      try {
        const panelChannel = (interaction.options.getChannel('channel') as TextChannel | null) ?? null;
        const category = interaction.options.getChannel('category');
        const staffRole = interaction.options.getRole('staff_role');
        const transcriptCh = interaction.options.getChannel('transcript_channel');

        const result = await client.services.tickets.setupPanel({
          guild: interaction.guild,
          panelChannel,
          categoryId: category?.id ?? null,
          staffRoleId: staffRole?.id ?? null,
          transcriptChannelId: transcriptCh?.id ?? null,
          title: interaction.options.getString('title') ?? undefined,
          description: interaction.options.getString('description') ?? undefined,
          actorId: interaction.user.id,
        });

        await interaction.editReply({
          embeds: [
            EmbedFactory.success(
              'Ticket System Ready',
              `Category: <#${result.categoryId}> *(public)*\nLocked Panel Channel: <#${result.panelChannelId}> *(members cannot type — button only)*` +
                (result.staffRoleId ? `\nTicket Staff Role: <@&${result.staffRoleId}> *(only members with this role can view tickets)*` : '') +
                (transcriptCh ? `\nTranscripts: <#${transcriptCh.id}>` : '')
            ),
          ],
        });
      } catch (err) {
        await interaction.editReply({
          embeds: [
            EmbedFactory.error(
              'Ticket Setup Failed',
              err instanceof Error ? err.message : 'Failed to create Help & Support ticket panel.'
            ),
          ],
        });
      }
      return;
    }

    if (sub === 'list') {
      const tickets = await client.services.db.ticket.findMany({
        where: { guildId: interaction.guildId, status: 'OPEN' },
        orderBy: { ticketNumber: 'asc' },
        take: 20,
      });
      const desc =
        tickets.length === 0
          ? 'No open tickets right now.'
          : tickets
              .map((t) => `• \`#${String(t.ticketNumber).padStart(4, '0')}\` <#${t.channelId}> — <@${t.openerId}>${t.claimedBy ? ` (Claimed by <@${t.claimedBy}>)` : ''}`)
              .join('\n');
      await interaction.reply({ embeds: [EmbedFactory.info('Open Tickets', desc)], ephemeral: true });
      return;
    }

    const ticket = await client.services.db.ticket.findUnique({ where: { channelId: interaction.channelId } });
    if (!ticket) {
      await interaction.reply({ embeds: [EmbedFactory.error('Not a Ticket', 'Run this command inside a ticket channel.')], ephemeral: true });
      return;
    }

    if (sub === 'close') {
      await interaction.deferReply();
      await client.services.tickets.closeTicketChannel(interaction.guild, ticket.channelId, interaction.user.id);
      await interaction.editReply({ embeds: [EmbedFactory.warning('Ticket Closed', `Closed by <@${interaction.user.id}>.`)] });
      return;
    }

    const target = interaction.options.getUser('user', true);
    const ch = interaction.channel;
    if (ch && 'permissionOverwrites' in ch) {
      if (sub === 'add') {
        await ch.permissionOverwrites.edit(target.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
        await interaction.reply({ embeds: [EmbedFactory.success('User Added', `<@${target.id}> added to this ticket.`)] });
      } else {
        await ch.permissionOverwrites.delete(target.id).catch(() => undefined);
        await interaction.reply({ embeds: [EmbedFactory.info('User Removed', `<@${target.id}> removed from this ticket.`)] });
      }
    }
  },
};
