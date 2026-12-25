import { ensureGuildInitialized } from '@infa-qt/db';
import { InfaError } from '@infa-qt/shared';
import type { ButtonInteraction, ChatInputCommandInteraction, GuildMember, Interaction } from 'discord.js';
import type { InfaClient } from '../client/InfaClient.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import { handleScrimButton, handleScrimModal } from '../interactions/scrimInteractions.js';
import {
  handleUScrimButton,
  handleUScrimModal,
  handleUScrimSelect,
} from '../interactions/uscrimInteractions.js';
import { handleAutomationButton } from '../interactions/automationInteractions.js';
import { handleTClearAllButton } from '../services/ModerationActions.js';
import {
  handleTAllowButton,
  handleTAllowSelect,
  handleTEsportsButton,
  handleTEsportsSelect,
  handleTPruneButton,
} from '../services/TModSuite.js';
import {
  handleMultiChannelDeleteButton,
  handleMultiChannelDeleteSelect,
  handleTourneyGroupButton,
  handleTourneyGroupModal,
  handleTourneySetupButton,
  handleTourneySetupModal,
  handleTourneySetupSelect,
  handleTourneySlotButton,
  handleTourneySlotModal,
} from '../interactions/tourneySetupInteractions.js';

const initializedGuildCache = new Set<string>();

function extractMemberRoleIds(member: ChatInputCommandInteraction['member']): string[] {
  if (!member) return [];
  if (Array.isArray(member.roles)) return member.roles;
  return [...(member as GuildMember).roles.cache.keys()];
}

async function replyWithInteractionError(interaction: Interaction, client: InfaClient, err: unknown) {
  const isKnown = err instanceof InfaError;
  const title = isKnown ? err.code.replaceAll('_', ' ') : 'Unexpected Error';
  const message = isKnown
    ? err.message
    : 'An internal error occurred while processing this interaction.';

  if (!isKnown) {
    client.services.logger.error(
      {
        err,
        interactionType: interaction.type,
        guildId: interaction.guildId,
        userId: interaction.user.id,
      },
      'Unhandled interaction error'
    );
  } else if (err.code === 'PERMISSION_DENIED' && interaction.guild && interaction.isChatInputCommand()) {
    void client.services.serverLogs
      .sendLog(
        interaction.guild,
        'securityLogChannelId',
        EmbedFactory.warning(
          'Unauthorized Command Attempt',
          `<@${interaction.user.id}> tried to execute \`/${interaction.commandName}\` without permission.`
        )
      )
      .catch(() => undefined);
  }

  if (!interaction.isRepliable()) return;

  const embed = EmbedFactory.error(title, message);
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp({ embeds: [embed], ephemeral: true }).catch(() => undefined);
  } else {
    await interaction.reply({ embeds: [embed], ephemeral: true }).catch(() => undefined);
  }
}

async function handleReportButton(interaction: ButtonInteraction, client: InfaClient): Promise<void> {
  if (!interaction.guild || !interaction.guildId || !interaction.channel) return;
  const [, action, , reporterId] = interaction.customId.split(':');
  const actorCtx = {
    guildId: interaction.guildId,
    userId: interaction.user.id,
    roleIds: extractMemberRoleIds(interaction.member),
    isGuildOwner: interaction.guild.ownerId === interaction.user.id,
    discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
  };

  if (action === 'close') {
    const isReporter = reporterId && interaction.user.id === reporterId;
    if (!isReporter) {
      await client.services.permissions.assertCanPerform(actorCtx, 'REPORT_MODERATE');
    }
    if ('permissionOverwrites' in interaction.channel && reporterId) {
      await interaction.channel.permissionOverwrites
        .edit(reporterId, { SendMessages: false })
        .catch(() => undefined);
    }
    await interaction.reply({
      embeds: [
        EmbedFactory.warning(
          'Report Closed',
          `Closed by <@${interaction.user.id}>. Reporter can no longer send messages. Staff may delete this channel once finished.`
        ),
      ],
    });
    return;
  }

  if (action === 'delete') {
    await client.services.permissions.assertCanPerform(actorCtx, 'REPORT_MODERATE');
    await interaction.reply({
      embeds: [EmbedFactory.info('Deleting Channel', 'Removing this private report channel...')],
      ephemeral: true,
    });
    await interaction.channel.delete(`Private report deleted by ${interaction.user.id}`).catch(() => undefined);
  }
}

export async function handleInteraction(
  interaction: Interaction,
  client: InfaClient
): Promise<void> {
  if (interaction.isAutocomplete()) {
    const command = client.commands.get(interaction.commandName);
    if (command?.autocomplete) {
      try {
        await command.autocomplete(interaction, { client });
      } catch (err) {
        client.services.logger.warn({ err, command: interaction.commandName }, 'Autocomplete failed');
      }
    }
    return;
  }

  if (
    !interaction.isChatInputCommand() &&
    !interaction.isButton() &&
    !interaction.isModalSubmit() &&
    !interaction.isStringSelectMenu() &&
    !interaction.isChannelSelectMenu()
  ) {
    return;
  }

  if (!interaction.guildId || !interaction.guild) {
    if (interaction.isRepliable()) {
      await interaction.reply({
        embeds: [EmbedFactory.error('Server Required', 'INFA QT commands must be executed inside a Discord server.')],
        ephemeral: true,
      });
    }
    return;
  }

  const scope = interaction.isChatInputCommand()
    ? interaction.commandName
    : interaction.customId.split(':')[0] ?? 'component';
  const rateKey = `${interaction.guildId}:${interaction.user.id}:${scope}`;
  const dedupeKey = `ix:${interaction.id}`;
  let releaseDedupe: (() => void) | undefined;

  try {
    client.services.rateLimiter.consume(rateKey);
    releaseDedupe = client.services.idempotency.acquire(dedupeKey);

    if (!initializedGuildCache.has(interaction.guildId)) {
      await ensureGuildInitialized(
        client.services.db,
        interaction.guildId,
        interaction.guild.name,
        interaction.guild.ownerId
      );
      initializedGuildCache.add(interaction.guildId);
    }

    if (interaction.isChatInputCommand()) {
      const command = client.commands.get(interaction.commandName);
      if (!command) return;

      if (command.requiredAction) {
        await client.services.permissions.assertCanPerform(
          {
            guildId: interaction.guildId,
            userId: interaction.user.id,
            roleIds: extractMemberRoleIds(interaction.member),
            isGuildOwner: interaction.guild.ownerId === interaction.user.id,
            discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
          },
          command.requiredAction
        );
      }

      await command.execute(interaction, { client });
      return;
    }

    if (interaction.isButton()) {
      if (interaction.customId.startsWith('scrim:')) {
        await handleScrimButton(interaction, client);
      } else if (interaction.customId.startsWith('uscrims:')) {
        await handleUScrimButton(interaction, client);
      } else if (
        interaction.customId.startsWith('ssverify:') ||
        interaction.customId.startsWith('regpanel:')
      ) {
        await handleAutomationButton(interaction, client);
      } else if (interaction.customId === 'ticket:open') {
        await client.services.tickets.handleOpenButton(interaction);
      } else if (interaction.customId.startsWith('ticket:')) {
        const [, action, ticketId] = interaction.customId.split(':');
        if ((action === 'claim' || action === 'close' || action === 'delete') && ticketId) {
          await client.services.tickets.handleTicketAction(interaction, action, ticketId);
        }
      } else if (interaction.customId.startsWith('tclearall:')) {
        await handleTClearAllButton(interaction, client);
      } else if (interaction.customId.startsWith('tallow:')) {
        await handleTAllowButton(interaction, client);
      } else if (interaction.customId.startsWith('tesports:')) {
        await handleTEsportsButton(interaction, client);
      } else if (interaction.customId.startsWith('tprune:')) {
        await handleTPruneButton(interaction, client);
      } else if (interaction.customId.startsWith('report:')) {
        await handleReportButton(interaction, client);
      } else if (interaction.customId.startsWith('tsetup:')) {
        await handleTourneySetupButton(interaction, client);
      } else if (interaction.customId.startsWith('tslot:')) {
        await handleTourneySlotButton(interaction, client);
      } else if (interaction.customId.startsWith('tgroup:')) {
        await handleTourneyGroupButton(interaction, client);
      } else if (interaction.customId.startsWith('tcdel:')) {
        await handleMultiChannelDeleteButton(interaction, client);
      }
      return;
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId.startsWith('scrim_reg_modal:')) {
        await handleScrimModal(interaction, client);
      } else if (interaction.customId.startsWith('uscrims_launch_modal:')) {
        await handleUScrimModal(interaction, client);
      } else if (interaction.customId.startsWith('tsetup_modal:')) {
        await handleTourneySetupModal(interaction, client);
      } else if (
        interaction.customId.startsWith('tslot_rename_modal:') ||
        interaction.customId.startsWith('tslot_swap_modal:')
      ) {
        await handleTourneySlotModal(interaction, client);
      } else if (
        interaction.customId.startsWith('tgroup_edit_modal:') ||
        interaction.customId.startsWith('tgroup_remove_modal:')
      ) {
        await handleTourneyGroupModal(interaction, client);
      }
      return;
    }

    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === 'uscrims:select') {
        await handleUScrimSelect(interaction, client);
      } else if (interaction.customId.startsWith('tallow:select:')) {
        await handleTAllowSelect(interaction, client);
      } else if (interaction.customId.startsWith('tesports:select:')) {
        await handleTEsportsSelect(interaction, client);
      } else if (interaction.customId.startsWith('tsetup:')) {
        await handleTourneySetupSelect(interaction, client);
      }
      return;
    }

    if (interaction.isChannelSelectMenu()) {
      if (interaction.customId.startsWith('tcdel:select:')) {
        await handleMultiChannelDeleteSelect(interaction, client);
      }
    }
  } catch (err) {
    await replyWithInteractionError(interaction, client, err);
  } finally {
    releaseDedupe?.();
  }
}
