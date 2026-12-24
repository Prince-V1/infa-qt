import { AttachmentBuilder, SlashCommandBuilder } from 'discord.js';
import { PERMISSION_DENIED_MESSAGE } from '@infa-qt/shared';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import { buildSlotlistEmbed } from '../../embeds/SlotlistEmbedBuilder.js';
import { refreshLiveSlotlistMessage } from '../scrims/scrims.js';

export const slotCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('slot')
    .setDescription('Advanced BGMI esports Slot Manager')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a new event with managed slots')
        .addStringOption((o) => o.setName('name').setDescription('Event name').setRequired(true))
        .addIntegerOption((o) =>
          o.setName('slots').setDescription('Slot count (12, 16, 20, 24, 25, 32, or custom)').setRequired(true).setMinValue(2).setMaxValue(100)
        )
        .addIntegerOption((o) =>
          o.setName('reserved').setDescription('Initial reserved slots').setMinValue(0).setMaxValue(50)
        )
        .addIntegerOption((o) =>
          o.setName('starts_in_minutes').setDescription('Minutes until match starts').setMinValue(5).setMaxValue(43200)
        )
        .addChannelOption((o) => o.setName('slotlist_channel').setDescription('Slotlist display channel'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription('View an event slot list and stats')
        .addStringOption((o) => o.setName('event_id').setDescription('Event / Scrim ID').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('assign')
        .setDescription('Manually assign a team to a specific slot')
        .addStringOption((o) => o.setName('event_id').setDescription('Event ID').setRequired(true))
        .addIntegerOption((o) => o.setName('slot').setDescription('Slot number').setRequired(true).setMinValue(1))
        .addStringOption((o) => o.setName('team').setDescription('Team name').setRequired(true))
        .addUserOption((o) => o.setName('captain').setDescription('Team captain / IGL').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a team from a slot (auto-promotes waitlist by default)')
        .addStringOption((o) => o.setName('event_id').setDescription('Event ID').setRequired(true))
        .addIntegerOption((o) => o.setName('slot').setDescription('Slot number').setRequired(true).setMinValue(1))
        .addBooleanOption((o) => o.setName('auto_promote').setDescription('Auto-promote next waitlisted team'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('swap')
        .setDescription('Swap two slots')
        .addStringOption((o) => o.setName('event_id').setDescription('Event ID').setRequired(true))
        .addIntegerOption((o) => o.setName('slot_a').setDescription('First slot number').setRequired(true).setMinValue(1))
        .addIntegerOption((o) => o.setName('slot_b').setDescription('Second slot number').setRequired(true).setMinValue(1))
    )
    .addSubcommand((sub) =>
      sub
        .setName('reserve')
        .setDescription('Reserve a VIP/invited slot with optional expiration')
        .addStringOption((o) => o.setName('event_id').setDescription('Event ID').setRequired(true))
        .addIntegerOption((o) => o.setName('slot').setDescription('Slot number').setRequired(true).setMinValue(1))
        .addStringOption((o) => o.setName('label').setDescription('Reserved label / team name').setRequired(true))
        .addUserOption((o) => o.setName('for_user').setDescription('User reserved for'))
        .addIntegerOption((o) => o.setName('expires_minutes').setDescription('Auto-release after N minutes').setMinValue(1))
    )
    .addSubcommand((sub) =>
      sub
        .setName('lock')
        .setDescription('Lock a slot against modifications')
        .addStringOption((o) => o.setName('event_id').setDescription('Event ID').setRequired(true))
        .addIntegerOption((o) => o.setName('slot').setDescription('Slot number').setRequired(true).setMinValue(1))
    )
    .addSubcommand((sub) =>
      sub
        .setName('unlock')
        .setDescription('Unlock a previously locked slot')
        .addStringOption((o) => o.setName('event_id').setDescription('Event ID').setRequired(true))
        .addIntegerOption((o) => o.setName('slot').setDescription('Slot number').setRequired(true).setMinValue(1))
    )
    .addSubcommand((sub) =>
      sub
        .setName('waitlist')
        .setDescription('View or manage the waitlist for an event')
        .addStringOption((o) => o.setName('event_id').setDescription('Event ID').setRequired(true))
        .addStringOption((o) => o.setName('team').setDescription('Optional team name to add to waitlist'))
        .addUserOption((o) => o.setName('captain').setDescription('Team captain if adding to waitlist'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('export')
        .setDescription('Export slot list as CSV, Excel, or PNG image')
        .addStringOption((o) => o.setName('event_id').setDescription('Event ID').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('format')
            .setDescription('Export format')
            .addChoices(
              { name: 'CSV', value: 'csv' },
              { name: 'Excel (.xlsx)', value: 'xlsx' },
              { name: 'Slot Image (.png)', value: 'png' }
            )
            .setRequired(true)
        )
    ),

  async execute(interaction, { client }) {
    if (!interaction.guildId || !interaction.guild) return;
    const sub = interaction.options.getSubcommand();
    const roleIds =
      interaction.member && 'roles' in interaction.member
        ? Array.isArray(interaction.member.roles)
          ? interaction.member.roles
          : [...interaction.member.roles.cache.keys()]
        : [];

    const subject = {
      guildId: interaction.guildId,
      userId: interaction.user.id,
      roleIds,
      isGuildOwner: interaction.guild.ownerId === interaction.user.id,
      discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
    };

    const actionMap: Record<string, Parameters<typeof client.services.permissions.canPerform>[1] | null> = {
      create: 'SLOT_CREATE',
      view: null,
      assign: 'SLOT_MANAGE',
      remove: 'SLOT_MANAGE',
      swap: 'SLOT_MANAGE',
      reserve: 'SLOT_RESERVE',
      lock: 'SLOT_LOCK',
      unlock: 'SLOT_LOCK',
      waitlist: null,
      export: 'SLOT_EXPORT',
    };

    const required = actionMap[sub];
    if (required) {
      const allowed = await client.services.permissions.canPerform(subject, required);
      if (!allowed) {
        await interaction.reply({ embeds: [EmbedFactory.error('Access Denied', PERMISSION_DENIED_MESSAGE)], ephemeral: true });
        return;
      }
    }

    if (sub === 'create') {
      const name = interaction.options.getString('name', true);
      const maxSlots = interaction.options.getInteger('slots', true);
      const reserved = interaction.options.getInteger('reserved') ?? 0;
      const startsIn = interaction.options.getInteger('starts_in_minutes') ?? 120;
      const slotChannel = interaction.options.getChannel('slotlist_channel')?.id ?? interaction.channelId;
      const scheduledAt = new Date(Date.now() + startsIn * 60_000);
      const regClosesAt = new Date(Math.max(Date.now() + 60_000, scheduledAt.getTime() - 10 * 60_000));

      const scrim = await client.services.scrims.createScrim({
        guildId: interaction.guildId,
        name,
        maxSlots,
        reservedSlotsCount: reserved,
        scheduledAt,
        regClosesAt,
        registrationChannelId: interaction.channelId,
        slotlistChannelId: slotChannel,
        createdBy: interaction.user.id,
      });

      const view = await client.services.scrims.getSlotlistView(interaction.guildId, scrim.id);
      const { embed, components } = buildSlotlistEmbed(view);
      const msg = await interaction.reply({ embeds: [embed], components, fetchReply: true });
      await client.services.db.scrim.update({ where: { id: scrim.id }, data: { slotlistMessageId: msg.id } });
      return;
    }

    const eventId = interaction.options.getString('event_id', true);

    if (sub === 'view') {
      const view = await client.services.scrims.getSlotlistView(interaction.guildId, eventId);
      const { embed, components } = buildSlotlistEmbed(view);
      await interaction.reply({ embeds: [embed], components });
      return;
    }

    if (sub === 'assign') {
      const slotNumber = interaction.options.getInteger('slot', true);
      const team = interaction.options.getString('team', true);
      const captain = interaction.options.getUser('captain', true);
      const res = await client.services.slotManager.assignTeam({
        guildId: interaction.guildId,
        scrimId: eventId,
        slotNumber,
        teamName: team,
        iglDiscordId: captain.id,
        actorId: interaction.user.id,
      });
      await refreshLiveSlotlistMessage({ client }, interaction.guildId, eventId).catch(() => undefined);
      await interaction.reply({ embeds: [EmbedFactory.success('Slot Assigned', res.message)], ephemeral: true });
      return;
    }

    if (sub === 'remove') {
      const slotNumber = interaction.options.getInteger('slot', true);
      const autoPromote = interaction.options.getBoolean('auto_promote') ?? true;
      const res = await client.services.slotManager.removeTeam({
        guildId: interaction.guildId,
        scrimId: eventId,
        slotNumber,
        actorId: interaction.user.id,
        autoPromote,
      });
      await refreshLiveSlotlistMessage({ client }, interaction.guildId, eventId).catch(() => undefined);
      await interaction.reply({ embeds: [EmbedFactory.success('Slot Updated', res.message)], ephemeral: true });
      return;
    }

    if (sub === 'swap') {
      const slotA = interaction.options.getInteger('slot_a', true);
      const slotB = interaction.options.getInteger('slot_b', true);
      const res = await client.services.slotManager.swapSlots({
        guildId: interaction.guildId,
        scrimId: eventId,
        slotA,
        slotB,
        actorId: interaction.user.id,
      });
      await refreshLiveSlotlistMessage({ client }, interaction.guildId, eventId).catch(() => undefined);
      await interaction.reply({ embeds: [EmbedFactory.success('Slots Swapped', res.message)], ephemeral: true });
      return;
    }

    if (sub === 'reserve') {
      const slotNumber = interaction.options.getInteger('slot', true);
      const label = interaction.options.getString('label', true);
      const forUser = interaction.options.getUser('for_user');
      const expiresMinutes = interaction.options.getInteger('expires_minutes') ?? undefined;
      const res = await client.services.slotManager.reserveSlot({
        guildId: interaction.guildId,
        scrimId: eventId,
        slotNumber,
        label,
        reservedForDiscordId: forUser?.id,
        expiresInMinutes: expiresMinutes,
        actorId: interaction.user.id,
      });
      await refreshLiveSlotlistMessage({ client }, interaction.guildId, eventId).catch(() => undefined);
      await interaction.reply({ embeds: [EmbedFactory.success('Slot Reserved', res.message)], ephemeral: true });
      return;
    }

    if (sub === 'lock' || sub === 'unlock') {
      const slotNumber = interaction.options.getInteger('slot', true);
      const res = await client.services.slotManager.lockSlot({
        guildId: interaction.guildId,
        scrimId: eventId,
        slotNumber,
        locked: sub === 'lock',
        actorId: interaction.user.id,
      });
      await refreshLiveSlotlistMessage({ client }, interaction.guildId, eventId).catch(() => undefined);
      await interaction.reply({ embeds: [EmbedFactory.success('Slot Lock Updated', res.message)], ephemeral: true });
      return;
    }

    if (sub === 'waitlist') {
      const team = interaction.options.getString('team');
      const captain = interaction.options.getUser('captain');
      if (team) {
        const entry = await client.services.slotManager.addToWaitlist({
          guildId: interaction.guildId,
          scrimId: eventId,
          teamName: team,
          iglDiscordId: captain?.id ?? interaction.user.id,
          actorId: interaction.user.id,
        });
        await interaction.reply({
          embeds: [EmbedFactory.success('Added to Waitlist', `**${entry.teamName}** placed at position **#${entry.position}**.`)],
          ephemeral: true,
        });
        return;
      }

      const view = await client.services.slotManager.getSlotView(interaction.guildId, eventId);
      const desc =
        view.waitlist.length === 0
          ? 'Waitlist is currently empty.'
          : view.waitlist
              .map((w, i) => `\`${String(i + 1).padStart(2, '0')}\` **${w.teamName}** — <@${w.iglDiscordId}>${w.priority ? ' [PRIORITY]' : ''}`)
              .join('\n');
      await interaction.reply({ embeds: [EmbedFactory.info(`Waitlist — ${view.scrim.name}`, desc)], ephemeral: true });
      return;
    }

    if (sub === 'export') {
      const format = interaction.options.getString('format', true);
      await interaction.deferReply({ ephemeral: true });
      if (format === 'csv') {
        const csv = await client.services.slotManager.exportCsv(interaction.guildId, eventId);
        const file = new AttachmentBuilder(Buffer.from(csv, 'utf8'), { name: `infa-qt-slots-${eventId}.csv` });
        await interaction.editReply({ content: 'Slot list CSV export ready.', files: [file] });
      } else if (format === 'xlsx') {
        const buf = await client.services.slotManager.exportXlsx(interaction.guildId, eventId);
        const file = new AttachmentBuilder(buf, { name: `infa-qt-slots-${eventId}.xlsx` });
        await interaction.editReply({ content: 'Slot list Excel export ready.', files: [file] });
      } else {
        const buf = await client.services.slotManager.exportPng(interaction.guildId, eventId);
        const file = new AttachmentBuilder(buf, { name: `infa-qt-slots-${eventId}.png` });
        await interaction.editReply({ content: 'Slot list PNG image ready.', files: [file] });
      }
    }
  },
};
