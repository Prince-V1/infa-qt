import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type EmbedBuilder,
} from 'discord.js';
import type { ScrimSlotlistView } from '../services/ScrimService.js';
import { EmbedFactory } from './EmbedFactory.js';

export function buildSlotlistEmbed(view: ScrimSlotlistView): {
  embed: EmbedBuilder;
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const { scrim, slots, waitlist, counts } = view;
  const scheduledTs = Math.floor(scrim.scheduledAt.getTime() / 1000);
  const closesTs = Math.floor(scrim.regClosesAt.getTime() / 1000);

  const lines = slots.map((slot) => {
    const num = String(slot.slotNumber).padStart(2, '0');
    const isLocked = (slot as { isLocked?: boolean }).isLocked || slot.status === 'LOCKED';
    if (slot.status === 'CONFIRMED' && slot.registration) {
      return `\`${num}\` — **${slot.registration.teamName.toUpperCase()}**${isLocked ? ' [LOCKED]' : ''}`;
    }
    if (slot.status === 'RESERVED') {
      return `\`${num}\` — RESERVED${slot.reservedLabel ? ` (${slot.reservedLabel})` : ''}`;
    }
    if (isLocked) {
      return `\`${num}\` — LOCKED`;
    }
    return `\`${num}\` — AVAILABLE`;
  });

  const slotBody = lines.join('\n').slice(0, 3900);

  const tone =
    scrim.status === 'OPEN'
      ? 'brand'
      : scrim.status === 'PAUSED'
        ? 'warning'
        : scrim.status === 'COMPLETED'
          ? 'success'
          : scrim.status === 'CANCELLED'
            ? 'danger'
            : 'neutral';

  const embed = EmbedFactory.create({
    title: `INFA QT — ${scrim.name}`,
    description: slotBody || 'No slots configured.',
    tone,
    footerSuffix: `ID: ${scrim.id} • TZ: ${scrim.timezone}`,
  }).addFields(
    { name: 'Registration Status', value: `\`${scrim.status}\``, inline: true },
    {
      name: 'Statistics',
      value: [
        `Total: **${counts.total}**`,
        `Filled: **${counts.confirmed}**`,
        `Available: **${counts.available}**`,
        `Reserved: **${counts.reserved}**`,
        `Waitlisted: **${counts.waitlisted}**`,
      ].join(' • '),
      inline: true,
    },
    {
      name: 'Schedule',
      value: `Match: <t:${scheduledTs}:F> (\`${scrim.timezone}\`)\nCloses: <t:${closesTs}:R>`,
      inline: false,
    }
  );

  if (waitlist.length > 0) {
    const wlText = waitlist
      .slice(0, 8)
      .map((w, idx) => `${idx + 1}. **${w.teamName}** (<@${w.iglDiscordId}>)`)
      .join('\n');
    embed.addFields({ name: 'Waitlisted Teams', value: wlText, inline: false });
  }

  if (scrim.matchInfo) {
    embed.addFields({ name: 'Match Information', value: scrim.matchInfo, inline: false });
  }

  const isFinished = scrim.status === 'COMPLETED' || scrim.status === 'CANCELLED';
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`scrim:register:${scrim.id}`)
      .setLabel(counts.available === 0 ? 'Join Waitlist' : 'Claim Slot')
      .setStyle(ButtonStyle.Success)
      .setDisabled(scrim.status !== 'OPEN'),
    new ButtonBuilder()
      .setCustomId(`scrim:cancel_claim:${scrim.id}`)
      .setLabel('Cancel Claim')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(isFinished),
    new ButtonBuilder()
      .setCustomId(`scrim:status:${scrim.id}`)
      .setLabel('My Status')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`scrim:refresh:${scrim.id}`)
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embed, components: [row] };
}
