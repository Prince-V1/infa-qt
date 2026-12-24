import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type GuildMember,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import type { InfaClient } from '../client/InfaClient.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import { broadcastConfigPanels, buildUScrimsPanel } from '../commands/scrims/uscrims.js';

function getRoleIds(
  member: ButtonInteraction['member'] | ModalSubmitInteraction['member'] | StringSelectMenuInteraction['member']
): string[] {
  if (!member) return [];
  if (Array.isArray(member.roles)) return member.roles;
  return [...(member as GuildMember).roles.cache.keys()];
}

async function assertManage(
  interaction: ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction,
  client: InfaClient
) {
  await client.services.permissions.assertCanPerform(
    {
      guildId: interaction.guildId!,
      userId: interaction.user.id,
      roleIds: getRoleIds(interaction.member),
      isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
      discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
    },
    'SCRIM_MANAGE'
  );
}

export async function handleUScrimSelect(
  interaction: StringSelectMenuInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guildId) return;
  await assertManage(interaction, client);
  const selectedId = interaction.values[0];
  const configs = await client.services.uscrims.listConfigs(interaction.guildId);
  const { embed, components } = buildUScrimsPanel(configs, selectedId);
  await interaction.update({ embeds: [embed], components });
}

export async function handleUScrimButton(
  interaction: ButtonInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guildId) return;
  await assertManage(interaction, client);

  const [, action, configId] = interaction.customId.split(':');

  if (action === 'refresh') {
    const configs = await client.services.uscrims.listConfigs(interaction.guildId);
    const { embed, components } = buildUScrimsPanel(configs);
    await interaction.update({ embeds: [embed], components });
    return;
  }

  if (!configId || configId === 'none') return;

  if (action === 'launch') {
    const modal = new ModalBuilder()
      .setCustomId(`uscrims_launch_modal:${configId}`)
      .setTitle('Launch Ultimate Scrim');

    const scheduleInput = new TextInputBuilder()
      .setCustomId('scheduled_at')
      .setLabel('Match ISO Time (e.g. 2026-12-20T15:00:00Z)')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setValue(new Date(Date.now() + 3_600_000).toISOString());

    const lobbyNameInput = new TextInputBuilder()
      .setCustomId('lobby_name')
      .setLabel('Optional Lobby Name Override')
      .setStyle(TextInputStyle.Short)
      .setRequired(false);

    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(scheduleInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(lobbyNameInput)
    );

    await interaction.showModal(modal);
    return;
  }

  if (action === 'toggle') {
    await client.services.uscrims.toggleConfig(interaction.guildId, configId, interaction.user.id);
    const configs = await client.services.uscrims.listConfigs(interaction.guildId);
    const { embed, components } = buildUScrimsPanel(configs, configId);
    await interaction.update({ embeds: [embed], components });
    return;
  }

  if (action === 'delete') {
    await client.services.uscrims.deleteConfig(interaction.guildId, configId, interaction.user.id);
    const configs = await client.services.uscrims.listConfigs(interaction.guildId);
    const { embed, components } = buildUScrimsPanel(configs);
    await interaction.update({ embeds: [embed], components });
  }
}

export async function handleUScrimModal(
  interaction: ModalSubmitInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guildId) return;
  await assertManage(interaction, client);

  const [, configId] = interaction.customId.split(':');
  if (!configId) return;

  const scheduledStr = interaction.fields.getTextInputValue('scheduled_at');
  const scheduledAt = new Date(scheduledStr);
  if (Number.isNaN(scheduledAt.getTime())) {
    await interaction.reply({
      embeds: [EmbedFactory.error('Invalid Date', 'Provide a valid ISO timestamp.')],
      ephemeral: true,
    });
    return;
  }

  const overrideName = interaction.fields.getTextInputValue('lobby_name')?.trim() || undefined;
  const { scrim, config } = await client.services.uscrims.launchScrimFromConfig({
    guildId: interaction.guildId,
    configId,
    actorId: interaction.user.id,
    scheduledAt,
    overrideName,
  });

  await broadcastConfigPanels(
    { client },
    interaction.guildId,
    scrim.id,
    config.registrationChannelIds,
    config.customRegMessage
  ).catch(() => undefined);

  await interaction.reply({
    embeds: [
      EmbedFactory.success(
        'Scrim Launched',
        `**${scrim.name}** (\`${scrim.id}\`) is now **${scrim.status}**.`
      ),
    ],
    ephemeral: true,
  });
}
