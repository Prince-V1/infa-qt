import type {
  ButtonInteraction,
  GuildMember,
  MessageReaction,
  PartialMessageReaction,
  PartialUser,
  TextChannel,
  User,
} from 'discord.js';
import type { InfaClient } from '../client/InfaClient.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import { buildRegistrationPanelPayload } from '../commands/automation/regpanel.js';

function getMemberRoleIds(member: ButtonInteraction['member']): string[] {
  if (!member) return [];
  if (Array.isArray(member.roles)) return member.roles;
  return [...(member as GuildMember).roles.cache.keys()];
}

export async function handleAutomationButton(
  interaction: ButtonInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guildId) return;

  if (interaction.customId.startsWith('ssverify:')) {
    const [, action, verificationId] = interaction.customId.split(':');
    if (!verificationId) return;

    await client.services.permissions.assertCanPerform(
      {
        guildId: interaction.guildId,
        userId: interaction.user.id,
        roleIds: getMemberRoleIds(interaction.member),
        isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
        discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
      },
      'SS_VERIFY_REVIEW'
    );

    const decision = action === 'approve' ? 'APPROVED' : 'REJECTED';
    const updated = await client.services.ssverify.reviewVerification({
      guildId: interaction.guildId,
      verificationId,
      decision,
      reviewerId: interaction.user.id,
      notes: `Reviewed via Discord action button by ${interaction.user.tag}`,
    });

    await interaction.reply({
      embeds: [
        decision === 'APPROVED'
          ? EmbedFactory.success('Verification Approved', `Report \`${updated.id}\` approved by <@${interaction.user.id}>.`)
          : EmbedFactory.warning('Verification Rejected', `Report \`${updated.id}\` rejected by <@${interaction.user.id}>.`),
      ],
    });
    return;
  }

  if (interaction.customId.startsWith('regpanel:')) {
    const [, action, panelId] = interaction.customId.split(':');
    if (!panelId) return;

    if (action === 'join') {
      const { panel, count } = await client.services.regPanels.joinPanel({
        panelId,
        userId: interaction.user.id,
        memberRoleIds: getMemberRoleIds(interaction.member),
      });

      if (panel.autoRoleId && interaction.guild) {
        const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
        await member?.roles.add(panel.autoRoleId).catch(() => undefined);
      }

      const payload = buildRegistrationPanelPayload({ ...panel, entriesCount: count });
      await interaction.message.edit(payload).catch(() => undefined);

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Registration Confirmed',
            panel.customConfirmMessage ?? `You are registered on **${panel.title}** (${count}/${panel.maxEntries}).`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (action === 'leave') {
      const { panel, remaining } = await client.services.regPanels.leavePanel(panelId, interaction.user.id);
      if (panel.autoRoleId && interaction.guild) {
        const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
        await member?.roles.remove(panel.autoRoleId).catch(() => undefined);
      }

      const payload = buildRegistrationPanelPayload({ ...panel, entriesCount: remaining });
      await interaction.message.edit(payload).catch(() => undefined);

      await interaction.reply({
        embeds: [EmbedFactory.warning('Registration Removed', `You have left **${panel.title}**.`)],
        ephemeral: true,
      });
    }
  }
}

export async function handleRegistrationReaction(
  reaction: MessageReaction | PartialMessageReaction,
  user: User | PartialUser,
  client: InfaClient,
  type: 'ADD' | 'REMOVE'
): Promise<void> {
  if (user.bot) return;
  if (reaction.partial) {
    await reaction.fetch().catch(() => undefined);
  }
  const message = reaction.message;
  if (!message.guildId || !message.guild) return;

  const panel = await client.services.db.registrationPanel.findFirst({
    where: {
      guildId: message.guildId,
      messageId: message.id,
      mode: 'REACTION',
      status: 'ACTIVE',
    },
  });
  if (!panel) return;

  const expectedEmoji = panel.emoji ?? '✅';
  const reactedEmoji = reaction.emoji.name ?? reaction.emoji.toString();
  if (reactedEmoji !== expectedEmoji && reaction.emoji.toString() !== expectedEmoji) return;

  try {
    if (type === 'ADD') {
      const member = await message.guild.members.fetch(user.id).catch(() => null);
      const roleIds = member ? [...member.roles.cache.keys()] : [];
      const { count } = await client.services.regPanels.joinPanel({
        panelId: panel.id,
        userId: user.id,
        memberRoleIds: roleIds,
      });
      if (panel.autoRoleId && member) {
        await member.roles.add(panel.autoRoleId).catch(() => undefined);
      }
      const payload = buildRegistrationPanelPayload({ ...panel, entriesCount: count });
      await (message as unknown as { edit: (p: typeof payload) => Promise<unknown> }).edit(payload).catch(() => undefined);
    } else {
      const { remaining } = await client.services.regPanels.leavePanel(panel.id, user.id);
      const member = await message.guild.members.fetch(user.id).catch(() => null);
      if (panel.autoRoleId && member) {
        await member.roles.remove(panel.autoRoleId).catch(() => undefined);
      }
      const payload = buildRegistrationPanelPayload({ ...panel, entriesCount: remaining });
      await (message as unknown as { edit: (p: typeof payload) => Promise<unknown> }).edit(payload).catch(() => undefined);
    }
  } catch (err) {
    client.services.logger.debug({ err, panelId: panel.id, userId: user.id }, 'Reaction registration rejected');
    if (type === 'ADD') {
      await reaction.users.remove(user.id).catch(() => undefined);
    }
  }
}
