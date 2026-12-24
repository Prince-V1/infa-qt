import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type GuildMember,
  type ModalSubmitInteraction,
} from 'discord.js';
import type { InfaClient } from '../client/InfaClient.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import { buildSlotlistEmbed } from '../embeds/SlotlistEmbedBuilder.js';
import { refreshLiveSlotlistMessage } from '../commands/scrims/scrims.js';

function getRoleIds(member: ButtonInteraction['member'] | ModalSubmitInteraction['member']): string[] {
  if (!member) return [];
  if (Array.isArray(member.roles)) return member.roles;
  return [...(member as GuildMember).roles.cache.keys()];
}

export async function handleScrimButton(
  interaction: ButtonInteraction,
  client: InfaClient
): Promise<void> {
  const [, action, scrimId] = interaction.customId.split(':');
  if (!scrimId || !interaction.guildId) return;

  if (action === 'register') {
    const modal = new ModalBuilder()
      .setCustomId(`scrim_reg_modal:${scrimId}`)
      .setTitle('INFA QT — Scrim Registration');

    const teamNameInput = new TextInputBuilder()
      .setCustomId('team_name')
      .setLabel('Team Name')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMinLength(2)
      .setMaxLength(40)
      .setPlaceholder('e.g. Team Soul');

    const rosterInput = new TextInputBuilder()
      .setCustomId('roster')
      .setLabel('Main Player IGNs (comma-separated)')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setPlaceholder('Player1, Player2, Player3, Player4');

    const subInput = new TextInputBuilder()
      .setCustomId('substitutes')
      .setLabel('Optional Substitute IGNs (comma-separated)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setPlaceholder('Sub1, Sub2');

    const contactInput = new TextInputBuilder()
      .setCustomId('contact_info')
      .setLabel('Team Contact Info (Discord tag / phone / email)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(100)
      .setPlaceholder('Optional manager/IGL contact');

    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(teamNameInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(rosterInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(subInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(contactInput)
    );

    await interaction.showModal(modal);
    return;
  }

  if (action === 'cancel_claim') {
    const cancelled = await client.services.scrims.cancelClaim({
      guildId: interaction.guildId,
      scrimId,
      actorId: interaction.user.id,
    });
    await refreshLiveSlotlistMessage({ client }, interaction.guildId, scrimId).catch(() => undefined);

    const details = cancelled.slotNumber
      ? `Released Slot \`#${cancelled.slotNumber}\` for **${cancelled.teamName}**.`
      : `Removed **${cancelled.teamName}** from the waiting list.`;

    const promotedNote = cancelled.promotedTeam
      ? `\nWaitlist promoted: **${cancelled.promotedTeam.teamName}** (<@${cancelled.promotedTeam.iglDiscordId}>) assigned to Slot \`#${cancelled.promotedTeam.slotNumber}\`.`
      : '';

    await interaction.reply({
      embeds: [EmbedFactory.warning('Slot Claim Cancelled', `${details}${promotedNote}`)],
      ephemeral: true,
    });
    return;
  }

  if (action === 'status') {
    const status = await client.services.scrims.getRegistrationStatus(
      interaction.guildId,
      scrimId,
      interaction.user.id
    );
    const embed = status.registered
      ? EmbedFactory.info(
          `Registration Status — ${status.scrimName}`,
          `Team: **${status.teamName}**\nStatus: \`${status.status}\`\nSlot: ${status.slotNumber ? `\`#${status.slotNumber}\`` : '`Waitlisted`'}`
        )
      : EmbedFactory.info(
          `Registration Status — ${status.scrimName}`,
          `You do not have an active registration for this scrim (Lobby status: \`${status.scrimStatus}\`).`
        );
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (action === 'refresh') {
    const view = await client.services.scrims.getSlotlistView(interaction.guildId, scrimId);
    const { embed, components } = buildSlotlistEmbed(view);
    await interaction.update({ embeds: [embed], components });
  }
}

export async function handleScrimModal(
  interaction: ModalSubmitInteraction,
  client: InfaClient
): Promise<void> {
  const [, scrimId] = interaction.customId.split(':');
  if (!scrimId || !interaction.guildId) return;

  const teamName = interaction.fields.getTextInputValue('team_name');
  const rosterRaw = interaction.fields.getTextInputValue('roster');
  const subsRaw = interaction.fields.getTextInputValue('substitutes')?.trim() ?? '';
  const contactInfo = interaction.fields.getTextInputValue('contact_info')?.trim() || undefined;

  const mainPlayers = rosterRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((ign, idx) => ({ ign, isSub: false, ...(idx === 0 ? { discordId: interaction.user.id } : {}) }));

  const subPlayers = subsRaw
    ? subsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((ign) => ({ ign, isSub: true }))
    : [];

  const reg = await client.services.scrims.registerTeam({
    scrimId,
    guildId: interaction.guildId,
    teamName,
    iglDiscordId: interaction.user.id,
    contactInfo,
    roster: [...mainPlayers, ...subPlayers],
    registeredBy: interaction.user.id,
    memberRoleIds: getRoleIds(interaction.member),
    allowWaitlist: true,
  });

  await refreshLiveSlotlistMessage({ client }, interaction.guildId, scrimId).catch(() => undefined);

  const msg =
    reg.status === 'CONFIRMED'
      ? `**${reg.teamName}** has been assigned Slot \`#${reg.slotNumber}\`.`
      : `Slots are full — **${reg.teamName}** has been placed on the **Waiting List** and will auto-promote if a slot opens.`;

  await interaction.reply({
    embeds: [
      EmbedFactory.success(
        reg.status === 'CONFIRMED' ? 'Registration Confirmed' : 'Added to Waitlist',
        msg
      ),
    ],
    ephemeral: true,
  });
}
