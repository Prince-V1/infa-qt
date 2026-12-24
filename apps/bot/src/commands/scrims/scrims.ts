import {
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import { buildSlotlistEmbed } from '../../embeds/SlotlistEmbedBuilder.js';
import type { RosterPlayerInput } from '../../services/ScrimService.js';

function getMemberRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

async function assertManagePerm(interaction: ChatInputCommandInteraction, ctx: CommandContext) {
  await ctx.client.services.permissions.assertCanPerform(
    {
      guildId: interaction.guildId!,
      userId: interaction.user.id,
      roleIds: getMemberRoles(interaction),
      isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
      discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
    },
    'SCRIM_MANAGE'
  );
}

export async function refreshLiveSlotlistMessage(
  ctx: CommandContext,
  guildId: string,
  scrimId: string
): Promise<void> {
  const view = await ctx.client.services.scrims.getSlotlistView(guildId, scrimId);
  const { embed, components } = buildSlotlistEmbed(view);

  const channel = await ctx.client.channels
    .fetch(view.scrim.slotlistChannelId)
    .catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const textChannel = channel as TextChannel;
  if (view.scrim.slotlistMessageId) {
    const existing = await textChannel.messages
      .fetch(view.scrim.slotlistMessageId)
      .catch(() => null);
    if (existing) {
      await existing.edit({ embeds: [embed], components });
      return;
    }
  }

  const posted = await textChannel.send({ embeds: [embed], components });
  await ctx.client.services.db.scrim.update({
    where: { id: scrimId },
    data: { slotlistMessageId: posted.id },
  });
}

function parseRosterString(raw: string, iglId: string): RosterPlayerInput[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((ign, idx) => ({
      ign,
      ...(idx === 0 ? { discordId: iglId } : {}),
    }));
}

export const scrimsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('scrims')
    .setDescription('Complete BGMI scrims creation, slot allocation, and automation.')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a new scrim lobby with automated slotlist tracking.')
        .addStringOption((o) => o.setName('name').setDescription('Scrim name').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('scheduled_at')
            .setDescription('Match ISO date/time (e.g. 2026-12-20T14:30:00Z)')
            .setRequired(true)
        )
        .addIntegerOption((o) =>
          o.setName('slots').setDescription('Total slots (2-100)').setRequired(true).setMinValue(2).setMaxValue(100)
        )
        .addChannelOption((o) =>
          o
            .setName('reg_channel')
            .setDescription('Registration channel')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true)
        )
        .addChannelOption((o) =>
          o
            .setName('slotlist_channel')
            .setDescription('Slotlist embed channel')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true)
        )
        .addIntegerOption((o) =>
          o.setName('reserved_slots').setDescription('Pre-reserved slots count').setMinValue(0).setMaxValue(50)
        )
        .addIntegerOption((o) =>
          o.setName('close_minutes_before').setDescription('Close registration N minutes before match (default 30)').setMinValue(5).setMaxValue(1440)
        )
        .addRoleOption((o) =>
          o.setName('required_role').setDescription('Role required to register')
        )
        .addIntegerOption((o) =>
          o.setName('min_players').setDescription('Min players per roster (default 4)').setMinValue(1).setMaxValue(6)
        )
        .addStringOption((o) =>
          o.setName('match_info').setDescription('Map rotation, rules, or room schedule details')
        )
        .addStringOption((o) =>
          o.setName('timezone').setDescription('IANA timezone (defaults to server timezone)')
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('manage')
        .setDescription('Manage scrim status, slot assignments, or publish registration panel.')
        .addStringOption((o) => o.setName('scrim_id').setDescription('Target scrim').setRequired(true).setAutocomplete(true))
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('Management action')
            .setRequired(true)
            .addChoices(
              { name: 'Open Registration', value: 'open' },
              { name: 'Close Registration', value: 'close' },
              { name: 'Mark Completed', value: 'complete' },
              { name: 'Cancel Scrim', value: 'cancel' },
              { name: 'Assign Slot Manually', value: 'assign_slot' },
              { name: 'Kick / Clear Slot', value: 'kick_slot' },
              { name: 'Post Registration Panel', value: 'post_panel' }
            )
        )
        .addIntegerOption((o) => o.setName('slot_number').setDescription('Slot number (for assign/kick)').setMinValue(1).setMaxValue(100))
        .addStringOption((o) => o.setName('team_name').setDescription('Team name (for manual assign)'))
        .addUserOption((o) => o.setName('igl').setDescription('Team IGL (for manual assign)'))
        .addStringOption((o) => o.setName('roster').setDescription('Comma-separated player IGNs (for manual assign)'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('Delete a scrim and all associated slots.')
        .addStringOption((o) => o.setName('scrim_id').setDescription('Target scrim').setRequired(true).setAutocomplete(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('reserve')
        .setDescription('Reserve a specific slot number for an invited team.')
        .addStringOption((o) => o.setName('scrim_id').setDescription('Target scrim').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('slot_number').setDescription('Slot number').setRequired(true).setMinValue(1).setMaxValue(100))
        .addStringOption((o) => o.setName('label').setDescription('Reserved label (e.g. Invited Tier-1)').setRequired(true))
        .addUserOption((o) => o.setName('reserved_for').setDescription('Optional IGL allowed to claim this reserved slot'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('slotlist')
        .setDescription('Display or publish the updated slotlist embed for a scrim.')
        .addStringOption((o) => o.setName('scrim_id').setDescription('Target scrim').setRequired(true).setAutocomplete(true))
        .addBooleanOption((o) => o.setName('publish').setDescription('Update/post in the configured slotlist channel'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('slotinfo')
        .setDescription('Inspect team roster, IGL, and status for a specific slot.')
        .addStringOption((o) => o.setName('scrim_id').setDescription('Target scrim').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('slot_number').setDescription('Slot number').setRequired(true).setMinValue(1).setMaxValue(100))
    )
    .addSubcommand((sub) =>
      sub
        .setName('ban')
        .setDescription('Ban a Discord user or team tag from scrim registrations.')
        .addStringOption((o) => o.setName('reason').setDescription('Ban reason').setRequired(true))
        .addUserOption((o) => o.setName('user').setDescription('Discord user to ban'))
        .addStringOption((o) => o.setName('team_tag').setDescription('Team name or tag to ban'))
        .addIntegerOption((o) => o.setName('days').setDescription('Duration in days (omit for permanent)').setMinValue(1).setMaxValue(365))
    )
    .addSubcommand((sub) =>
      sub
        .setName('unban')
        .setDescription('Revoke an active scrim ban.')
        .addUserOption((o) => o.setName('user').setDescription('Discord user to unban'))
        .addStringOption((o) => o.setName('team_tag').setDescription('Team name or tag to unban'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('settings')
        .setDescription('Update scrim eligibility, roster limits, or match info.')
        .addStringOption((o) => o.setName('scrim_id').setDescription('Target scrim').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('min_players').setDescription('Minimum players per team').setMinValue(1).setMaxValue(6))
        .addIntegerOption((o) => o.setName('max_players').setDescription('Maximum players per team').setMinValue(1).setMaxValue(6))
        .addRoleOption((o) => o.setName('required_role').setDescription('Required Discord role'))
        .addStringOption((o) => o.setName('match_info').setDescription('Updated match details'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('history')
        .setDescription('View recent scrim lobbies and participation counts.')
        .addIntegerOption((o) => o.setName('limit').setDescription('Number of scrims to show (1-25)').setMinValue(1).setMaxValue(25))
    ),

  async autocomplete(interaction, ctx) {
    if (!interaction.guildId) return;
    const focused = interaction.options.getFocused().toLowerCase();
    const scrims = await ctx.client.services.db.scrim.findMany({
      where: { guildId: interaction.guildId },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    await interaction.respond(
      scrims
        .filter((s) => s.name.toLowerCase().includes(focused) || s.id.includes(focused))
        .slice(0, 25)
        .map((s) => ({ name: `${s.name} [${s.status}]`, value: s.id }))
    );
  },

  async execute(interaction, ctx) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'create') {
      await assertManagePerm(interaction, ctx);
      const scheduledAt = new Date(interaction.options.getString('scheduled_at', true));
      if (Number.isNaN(scheduledAt.getTime())) {
        await interaction.reply({
          embeds: [EmbedFactory.error('Invalid Date', 'Provide a valid ISO timestamp, e.g. `2026-12-20T15:00:00Z`.')],
          ephemeral: true,
        });
        return;
      }

      const closeMins = interaction.options.getInteger('close_minutes_before') ?? 30;
      const regClosesAt = new Date(scheduledAt.getTime() - closeMins * 60_000);
      const regCh = interaction.options.getChannel('reg_channel', true);
      const slotCh = interaction.options.getChannel('slotlist_channel', true);
      const guildRow = await ctx.client.services.db.guild.findUnique({ where: { id: guildId } });
      const timezone = interaction.options.getString('timezone') ?? guildRow?.timezone ?? 'Asia/Kolkata';

      const scrim = await ctx.client.services.scrims.createScrim({
        guildId,
        name: interaction.options.getString('name', true),
        timezone,
        scheduledAt,
        regClosesAt,
        maxSlots: interaction.options.getInteger('slots', true),
        reservedSlotsCount: interaction.options.getInteger('reserved_slots') ?? 0,
        minPlayersPerTeam: interaction.options.getInteger('min_players') ?? 4,
        requiredRoleId: interaction.options.getRole('required_role')?.id,
        registrationChannelId: regCh.id,
        slotlistChannelId: slotCh.id,
        matchInfo: interaction.options.getString('match_info') ?? undefined,
        createdBy: interaction.user.id,
      });

      await refreshLiveSlotlistMessage(ctx, guildId, scrim.id).catch(() => undefined);

      await interaction.reply({
        embeds: [
          EmbedFactory.success('Scrim Created', `**${scrim.name}** (\`${scrim.id}\`) is now **${scrim.status}**.`)
            .addFields(
              { name: 'Slots', value: `${scrim.maxSlots} total (${scrim.reservedSlotsCount} reserved)`, inline: true },
              { name: 'Slotlist Channel', value: `<#${scrim.slotlistChannelId}>`, inline: true }
            ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'manage') {
      await assertManagePerm(interaction, ctx);
      const scrimId = interaction.options.getString('scrim_id', true);
      const action = interaction.options.getString('action', true);

      if (action === 'open' || action === 'close' || action === 'complete' || action === 'cancel') {
        const statusMap = {
          open: 'OPEN',
          close: 'CLOSED',
          complete: 'COMPLETED',
          cancel: 'CANCELLED',
        } as const;
        const updated = await ctx.client.services.scrims.updateStatus(
          guildId,
          scrimId,
          statusMap[action],
          interaction.user.id
        );
        await refreshLiveSlotlistMessage(ctx, guildId, scrimId).catch(() => undefined);
        await interaction.reply({
          embeds: [EmbedFactory.success('Scrim Updated', `**${updated.name}** status changed to \`${updated.status}\`.`)],
          ephemeral: true,
        });
        return;
      }

      if (action === 'assign_slot') {
        const slotNumber = interaction.options.getInteger('slot_number');
        const teamName = interaction.options.getString('team_name');
        const igl = interaction.options.getUser('igl');
        const rosterRaw = interaction.options.getString('roster');
        if (!slotNumber || !teamName || !igl || !rosterRaw) {
          await interaction.reply({
            embeds: [EmbedFactory.error('Missing Parameters', 'Provide `slot_number`, `team_name`, `igl`, and `roster` for manual assignment.')],
            ephemeral: true,
          });
          return;
        }
        const res = await ctx.client.services.scrims.assignManualSlot({
          guildId,
          scrimId,
          slotNumber,
          teamName,
          iglDiscordId: igl.id,
          roster: parseRosterString(rosterRaw, igl.id),
          actorId: interaction.user.id,
        });
        await refreshLiveSlotlistMessage(ctx, guildId, scrimId).catch(() => undefined);
        await interaction.reply({
          embeds: [EmbedFactory.success('Slot Assigned', `Assigned **${res.teamName}** to Slot \`#${res.slotNumber}\`.`)],
          ephemeral: true,
        });
        return;
      }

      if (action === 'kick_slot') {
        const slotNumber = interaction.options.getInteger('slot_number');
        if (!slotNumber) {
          await interaction.reply({
            embeds: [EmbedFactory.error('Missing Parameter', 'Provide `slot_number` to clear.')],
            ephemeral: true,
          });
          return;
        }
        const cancelled = await ctx.client.services.scrims.cancelClaim({
          guildId,
          scrimId,
          actorId: interaction.user.id,
          targetSlotNumber: slotNumber,
          adminOverride: true,
        });
        await refreshLiveSlotlistMessage(ctx, guildId, scrimId).catch(() => undefined);
        await interaction.reply({
          embeds: [EmbedFactory.warning('Slot Cleared', `Removed **${cancelled.teamName}** from Slot \`#${cancelled.slotNumber}\`.`)],
          ephemeral: true,
        });
        return;
      }

      if (action === 'post_panel') {
        const view = await ctx.client.services.scrims.getSlotlistView(guildId, scrimId);
        const { embed, components } = buildSlotlistEmbed(view);
        const ch = await ctx.client.channels.fetch(view.scrim.registrationChannelId).catch(() => null);
        if (ch?.isTextBased()) {
          await (ch as TextChannel).send({ embeds: [embed], components });
        }
        await interaction.reply({
          embeds: [EmbedFactory.success('Registration Panel Posted', `Posted interactive panel in <#${view.scrim.registrationChannelId}>.`)],
          ephemeral: true,
        });
        return;
      }
    }

    if (sub === 'delete') {
      await assertManagePerm(interaction, ctx);
      const scrimId = interaction.options.getString('scrim_id', true);
      await ctx.client.services.scrims.deleteScrim(guildId, scrimId, interaction.user.id);
      await interaction.reply({
        embeds: [EmbedFactory.success('Scrim Deleted', `Scrim \`${scrimId}\` and all its slots were removed.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'reserve') {
      await assertManagePerm(interaction, ctx);
      const scrimId = interaction.options.getString('scrim_id', true);
      const slotNumber = interaction.options.getInteger('slot_number', true);
      const label = interaction.options.getString('label', true);
      const reservedFor = interaction.options.getUser('reserved_for');
      await ctx.client.services.scrims.reserveSlot({
        guildId,
        scrimId,
        slotNumber,
        label,
        reservedForDiscordId: reservedFor?.id,
        actorId: interaction.user.id,
      });
      await refreshLiveSlotlistMessage(ctx, guildId, scrimId).catch(() => undefined);
      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Slot Reserved',
            `Slot \`#${slotNumber}\` reserved for **${label}**${reservedFor ? ` (<@${reservedFor.id}>)` : ''}.`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'slotlist') {
      const scrimId = interaction.options.getString('scrim_id', true);
      const publish = interaction.options.getBoolean('publish') ?? false;
      const view = await ctx.client.services.scrims.getSlotlistView(guildId, scrimId);
      const { embed, components } = buildSlotlistEmbed(view);
      if (publish) {
        await assertManagePerm(interaction, ctx);
        await refreshLiveSlotlistMessage(ctx, guildId, scrimId);
      }
      await interaction.reply({ embeds: [embed], components, ephemeral: !publish });
      return;
    }

    if (sub === 'slotinfo') {
      const scrimId = interaction.options.getString('scrim_id', true);
      const slotNumber = interaction.options.getInteger('slot_number', true);
      const view = await ctx.client.services.scrims.getSlotlistView(guildId, scrimId);
      const slot = view.slots.find((s) => s.slotNumber === slotNumber);
      if (!slot) {
        await interaction.reply({
          embeds: [EmbedFactory.error('Slot Not Found', `Slot #${slotNumber} does not exist.`)],
          ephemeral: true,
        });
        return;
      }

      const embed = EmbedFactory.info(`${view.scrim.name} — Slot #${slotNumber}`)
        .addFields({ name: 'Status', value: `\`${slot.status}\``, inline: true });

      if (slot.registration) {
        const roster = Array.isArray(slot.registration.roster)
          ? (slot.registration.roster as Array<{ ign: string }>).map((p) => `• ${p.ign}`).join('\n')
          : 'N/A';
        embed.addFields(
          { name: 'Team', value: slot.registration.teamName, inline: true },
          { name: 'IGL', value: `<@${slot.registration.iglDiscordId}>`, inline: true },
          { name: 'Roster', value: roster }
        );
      } else if (slot.isReserved) {
        embed.addFields({ name: 'Reserved Label', value: slot.reservedLabel ?? 'Reserved' });
      }

      await interaction.reply({ embeds: [embed], ephemeral: true });
      return;
    }

    if (sub === 'ban') {
      await assertManagePerm(interaction, ctx);
      const ban = await ctx.client.services.scrims.ban({
        guildId,
        actorId: interaction.user.id,
        discordId: interaction.options.getUser('user')?.id,
        teamTag: interaction.options.getString('team_tag') ?? undefined,
        reason: interaction.options.getString('reason', true),
        days: interaction.options.getInteger('days') ?? undefined,
      });
      await interaction.reply({
        embeds: [EmbedFactory.warning('Scrim Ban Active', `Ban \`${ban.id}\` recorded. Reason: ${ban.reason}`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'unban') {
      await assertManagePerm(interaction, ctx);
      const count = await ctx.client.services.scrims.unban({
        guildId,
        actorId: interaction.user.id,
        discordId: interaction.options.getUser('user')?.id,
        teamTag: interaction.options.getString('team_tag') ?? undefined,
      });
      await interaction.reply({
        embeds: [EmbedFactory.success('Scrim Unban', `Revoked ${count} active ban(s).`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'settings') {
      await assertManagePerm(interaction, ctx);
      const scrimId = interaction.options.getString('scrim_id', true);
      const updated = await ctx.client.services.scrims.updateSettings({
        guildId,
        scrimId,
        actorId: interaction.user.id,
        minPlayersPerTeam: interaction.options.getInteger('min_players') ?? undefined,
        maxPlayersPerTeam: interaction.options.getInteger('max_players') ?? undefined,
        requiredRoleId: interaction.options.getRole('required_role')?.id,
        matchInfo: interaction.options.getString('match_info') ?? undefined,
      });
      await refreshLiveSlotlistMessage(ctx, guildId, scrimId).catch(() => undefined);
      await interaction.reply({
        embeds: [EmbedFactory.success('Scrim Settings Updated', `Updated configuration for **${updated.name}**.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'history') {
      const limit = interaction.options.getInteger('limit') ?? 10;
      const items = await ctx.client.services.scrims.getHistory(guildId, limit);
      const lines =
        items.length > 0
          ? items.map(
              (s) =>
                `• **${s.name}** (\`${s.id}\`) — \`${s.status}\` • ${s._count.registrations}/${s.maxSlots} teams • <t:${Math.floor(s.scheduledAt.getTime() / 1000)}:d>`
            )
          : ['No scrims recorded yet.'];
      await interaction.reply({
        embeds: [EmbedFactory.info('Scrim History', lines.join('\n'))],
        ephemeral: true,
      });
    }
  },
};
