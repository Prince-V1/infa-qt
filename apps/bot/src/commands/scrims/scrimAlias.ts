import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import { buildSlotlistEmbed } from '../../embeds/SlotlistEmbedBuilder.js';

export const scrimAliasCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('scrim')
    .setDescription('Quick BGMI scrim management commands')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a new scrim event')
        .addStringOption((o) => o.setName('name').setDescription('Scrim name').setRequired(true))
        .addIntegerOption((o) => o.setName('slots').setDescription('Max slots').setRequired(true).setMinValue(2).setMaxValue(100))
        .addIntegerOption((o) => o.setName('reserved').setDescription('Reserved slots').setMinValue(0).setMaxValue(50))
        .addStringOption((o) => o.setName('entry_fee').setDescription('Optional entry fee info'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('register')
        .setDescription('Register a team into a scrim')
        .addStringOption((o) => o.setName('scrim_id').setDescription('Scrim ID').setRequired(true))
        .addStringOption((o) => o.setName('team').setDescription('Team name').setRequired(true))
        .addStringOption((o) => o.setName('players').setDescription('Comma-separated player IGNs').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('slots')
        .setDescription('View live slots for a scrim')
        .addStringOption((o) => o.setName('scrim_id').setDescription('Scrim ID').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('results')
        .setDescription('View points tables & recent results for this server')
    ),

  async execute(interaction, { client }) {
    if (!interaction.guildId || !interaction.guild) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'create') {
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
        'SCRIM_CREATE'
      );

      const scheduledAt = new Date(Date.now() + 120 * 60_000);
      const scrim = await client.services.scrims.createScrim({
        guildId: interaction.guildId,
        name: interaction.options.getString('name', true),
        maxSlots: interaction.options.getInteger('slots', true),
        reservedSlotsCount: interaction.options.getInteger('reserved') ?? 0,
        entryFee: interaction.options.getString('entry_fee') ?? undefined,
        scheduledAt,
        regClosesAt: new Date(Date.now() + 100 * 60_000),
        registrationChannelId: interaction.channelId,
        slotlistChannelId: interaction.channelId,
        createdBy: interaction.user.id,
      });
      const view = await client.services.scrims.getSlotlistView(interaction.guildId, scrim.id);
      const { embed, components } = buildSlotlistEmbed(view);
      const msg = await interaction.reply({ embeds: [embed], components, fetchReply: true });
      await client.services.db.scrim.update({ where: { id: scrim.id }, data: { slotlistMessageId: msg.id } });
      return;
    }

    if (sub === 'register') {
      const scrimId = interaction.options.getString('scrim_id', true);
      const teamName = interaction.options.getString('team', true);
      const rawPlayers = interaction.options.getString('players', true);
      const roster = rawPlayers
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((ign) => ({ ign }));

      const res = await client.services.scrims.registerTeam({
        scrimId,
        guildId: interaction.guildId,
        teamName,
        iglDiscordId: interaction.user.id,
        roster,
        registeredBy: interaction.user.id,
        allowWaitlist: true,
      });
      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            res.status === 'CONFIRMED' ? 'Registration Confirmed' : 'Added to Waitlist',
            res.status === 'CONFIRMED'
              ? `**${res.teamName}** assigned to Slot **#${String(res.slotNumber ?? 0).padStart(2, '0')}**.`
              : `**${res.teamName}** added to the waitlist.`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'slots') {
      const scrimId = interaction.options.getString('scrim_id', true);
      const view = await client.services.scrims.getSlotlistView(interaction.guildId, scrimId);
      const { embed, components } = buildSlotlistEmbed(view);
      await interaction.reply({ embeds: [embed], components });
      return;
    }

    const tables = await client.services.db.pointsTable.findMany({
      where: { guildId: interaction.guildId },
      include: { entries: { orderBy: { rank: 'asc' }, take: 5 } },
      orderBy: { createdAt: 'desc' },
      take: 3,
    });
    if (tables.length === 0) {
      await interaction.reply({ embeds: [EmbedFactory.info('Scrim Results', 'No published points tables found yet.')], ephemeral: true });
      return;
    }
    const desc = tables
      .map(
        (t) =>
          `**${t.title}**\n` +
          t.entries.map((e) => `#${e.rank} ${e.teamName} — ${e.totalPoints} pts`).join('\n')
      )
      .join('\n\n');
    await interaction.reply({ embeds: [EmbedFactory.info('Recent Results', desc)] });
  },
};
