import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChannelSelectMenuInteraction,
  type GuildMember,
  type Message,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import type { InfaClient } from '../client/InfaClient.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import type { TourneyMode, TourneyPerspective } from '../services/TourneySetupService.js';

interface SetupDraft {
  guildId: string;
  actorId: string;
  mode: TourneyMode;
  perspective: TourneyPerspective;
  slotsChoice: string; // "10" | "20" | "40" | "60" | "80" | "100" | "LIMITED" | "CUSTOM"
  expiresAt: number;
}

interface MultiDeleteDraft {
  guildId: string;
  actorId: string;
  channelIds: string[];
  expiresAt: number;
}

const setupDrafts = new Map<string, SetupDraft>();
const multiDeleteDrafts = new Map<string, MultiDeleteDraft>();

function formatChannelBullet(guild: NonNullable<Message['guild']>, id: string): string {
  const ch = guild.channels.cache.get(id);
  if (!ch) return `• \`${id}\` *(unknown)*`;
  if (ch.type === ChannelType.GuildCategory) return `• **${ch.name}** *(Category)*`;
  return `• <#${ch.id}> (\`${ch.name}\`)`;
}

function buildMultiDeletePickerPayload(
  draftId: string,
  guild: NonNullable<Message['guild']>,
  selectedIds: string[]
) {
  const selectRow = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(`tcdel:select:${draftId}`)
      .setPlaceholder(
        selectedIds.length > 0
          ? `${selectedIds.length} channel(s) selected — click to change`
          : 'Select 1–25 channels or categories to delete...'
      )
      .setMinValues(1)
      .setMaxValues(25)
      .setChannelTypes(
        ChannelType.GuildText,
        ChannelType.GuildVoice,
        ChannelType.GuildCategory,
        ChannelType.GuildAnnouncement,
        ChannelType.GuildStageVoice,
        ChannelType.GuildForum
      )
  );

  const buttons: ButtonBuilder[] = [];
  if (selectedIds.length > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`tcdel:confirm:${draftId}`)
        .setLabel(`Delete ${selectedIds.length} Channel${selectedIds.length === 1 ? '' : 's'}`)
        .setStyle(ButtonStyle.Danger)
    );
  }
  buttons.push(
    new ButtonBuilder()
      .setCustomId(`tcdel:cancel:${draftId}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );
  const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

  const hasCategory = selectedIds.some(
    (id) => guild.channels.cache.get(id)?.type === ChannelType.GuildCategory
  );
  const listText =
    selectedIds.length > 0
      ? selectedIds
          .slice(0, 25)
          .map((id) => formatChannelBullet(guild, id))
          .join('\n')
      : '*Use the dropdown below to pick up to **25** channels (or categories) to delete at once.*';
  const catNote = hasCategory
    ? '\n\n*Tip: Removing a category does not delete unselected channels inside it — select any child channels you also want removed.*'
    : '';
  const warnNote =
    selectedIds.length > 0 ? '\n\n**This action is permanent and cannot be undone.**' : '';

  const embed =
    selectedIds.length > 0
      ? EmbedFactory.warning(
          `Confirm Multi-Channel Deletion (${selectedIds.length})`,
          `${listText}${catNote}${warnNote}`
        )
      : EmbedFactory.info(
          'Delete Multiple Channels',
          `${listText}\n\n*Tip: You can also run \`TDelete channels #ch1 #ch2 #ch3\` with mentions or IDs.*`
        );

  return { embeds: [embed], components: [selectRow, btnRow] };
}

function getOrCreateDraft(draftId: string, guildId: string, actorId: string): SetupDraft {
  const existing = setupDrafts.get(draftId);
  if (existing && existing.expiresAt > Date.now()) return existing;
  const fresh: SetupDraft = {
    guildId,
    actorId,
    mode: 'SQUAD',
    perspective: 'TPP',
    slotsChoice: '100',
    expiresAt: Date.now() + 15 * 60_000,
  };
  setupDrafts.set(draftId, fresh);
  return fresh;
}

async function isAdminOrOwner(
  client: InfaClient,
  guildId: string,
  userId: string,
  guildOwnerId: string | undefined,
  permBitfield: bigint | undefined,
  roleIds: string[]
): Promise<boolean> {
  if (client.services.permissions.isBotOwner(userId)) return true;
  if (guildOwnerId && guildOwnerId === userId) return true;
  if (permBitfield !== undefined && (permBitfield & PermissionFlagsBits.Administrator) === PermissionFlagsBits.Administrator) {
    return true;
  }
  const settings = await client.services.db.guildSettings
    .findUnique({ where: { guildId }, select: { adminRoleIds: true } })
    .catch(() => null);
  if (!settings) return false;
  return roleIds.some((id) => settings.adminRoleIds.includes(id));
}

function extractRoles(member: ButtonInteraction['member'] | ModalSubmitInteraction['member'] | StringSelectMenuInteraction['member'] | Message['member']): string[] {
  if (!member) return [];
  if (Array.isArray(member.roles)) return member.roles;
  return [...(member as GuildMember).roles.cache.keys()];
}

function buildSetupWizardPayload(draftId: string, draft: SetupDraft) {
  const modeRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`tsetup:mode:${draftId}`)
      .setPlaceholder(`Mode: ${draft.mode}`)
      .addOptions(
        { label: 'Squad (4 Players)', value: 'SQUAD', default: draft.mode === 'SQUAD' },
        { label: 'Duo (2 Players)', value: 'DUO', default: draft.mode === 'DUO' },
        { label: 'Solo (1 Player)', value: 'SOLO', default: draft.mode === 'SOLO' }
      )
  );

  const perspRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`tsetup:persp:${draftId}`)
      .setPlaceholder(`Perspective: ${draft.perspective}`)
      .addOptions(
        { label: 'TPP (Third Person)', value: 'TPP', default: draft.perspective === 'TPP' },
        { label: 'FPP (First Person)', value: 'FPP', default: draft.perspective === 'FPP' }
      )
  );

  const slotsRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`tsetup:slots:${draftId}`)
      .setPlaceholder(`Slots: ${draft.slotsChoice}`)
      .addOptions(
        { label: '10 Slots (1 Group)', value: '10', default: draft.slotsChoice === '10' },
        { label: '20 Slots (1 Group)', value: '20', default: draft.slotsChoice === '20' },
        { label: '40 Slots (2 Groups)', value: '40', default: draft.slotsChoice === '40' },
        { label: '60 Slots (3 Groups)', value: '60', default: draft.slotsChoice === '60' },
        { label: '80 Slots (4 Groups)', value: '80', default: draft.slotsChoice === '80' },
        { label: '100 Slots (5 Groups)', value: '100', default: draft.slotsChoice === '100' },
        { label: 'Limited (Auto-expanding Groups)', value: 'LIMITED', default: draft.slotsChoice === 'LIMITED' },
        { label: 'Custom Slot Count', value: 'CUSTOM', default: draft.slotsChoice === 'CUSTOM' }
      )
  );

  const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`tsetup:launch:${draftId}`)
      .setLabel('Enter Details & Create Tournament')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`tsetup:cancel:${draftId}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );

  const embed = EmbedFactory.info(
    'Tournament Setup Wizard',
    `Select **Mode**, **Perspective**, and **Slots**, then click **Enter Details & Create Tournament**.\n\n` +
      `• **Mode:** \`${draft.mode}\`\n` +
      `• **Perspective:** \`${draft.perspective}\`\n` +
      `• **Slots:** \`${draft.slotsChoice}\`\n\n` +
      `Creates **2 roles**, **9 public channels** (only \`queries\` open initially), a **private \`#confirmed-teams\` channel**, and private **20-team group channels**.`
  );

  return { embeds: [embed], components: [modeRow, perspRow, slotsRow, btnRow] };
}

/**
 * Handles text commands:
 * - "TTournament Setup" (opens interactive wizard)
 * - "Tgroups public <prefix>" / "Tgroups private <prefix>" (toggles group channel visibility)
 * - "Tslotpanel <prefix>" (posts/refreshes the Slot Manager panel inside an existing tournament)
 * - "TDelete channels [#ch1 #ch2 ...]" (deletes up to 25 selected channels at once, with confirmation)
 */
export async function handleTTournamentTextCommand(
  message: Message,
  client: InfaClient
): Promise<boolean> {
  if (!message.guild || !message.guildId || message.author.bot) return false;
  const trimmed = message.content.trim();

  const isSetupTrigger = /^t\s*tournament\s+setup$/i.test(trimmed) || /^ttournamentsetup$/i.test(trimmed);
  const groupToggleMatch = trimmed.match(/^tgroups\s+(public|private)\s+([a-z0-9-]+)$/i);
  const slotPanelMatch = trimmed.match(/^tslotpanel\s+([a-z0-9-]+)$/i);
  const deleteChannelsMatch = trimmed.match(/^t\s*delete(?:\s+channels?)?(?:\s+(.+))?$/i);
  if (!isSetupTrigger && !groupToggleMatch && !slotPanelMatch && !deleteChannelsMatch) return false;

  const allowed = await isAdminOrOwner(
    client,
    message.guildId,
    message.author.id,
    message.guild.ownerId,
    message.member?.permissions.bitfield,
    extractRoles(message.member)
  );
  if (!allowed) {
    await message
      .reply({ embeds: [EmbedFactory.error('Permission Denied', 'Only the **Bot Owner** or **Server Admin** can use this command.')] })
      .catch(() => undefined);
    return true;
  }

  if (deleteChannelsMatch) {
    await message.guild.channels.fetch().catch(() => undefined);
    const argsRaw = (deleteChannelsMatch[1] ?? '').trim();
    const mentionedIds = [...argsRaw.matchAll(/<#(\d{17,20})>/g)].map((m) => m[1]!);
    const rawIds = [...argsRaw.matchAll(/\b(\d{17,20})\b/g)].map((m) => m[1]!);
    const uniqueValidIds = [...new Set([...mentionedIds, ...rawIds])]
      .filter((id) => message.guild!.channels.cache.has(id))
      .slice(0, 25);

    if (argsRaw.length > 0 && uniqueValidIds.length === 0) {
      await message.reply({
        embeds: [
          EmbedFactory.warning(
            'No Valid Channels Found',
            'Usage: `TDelete channels` (opens picker) or `TDelete channels #ch1 #ch2`.'
          ),
        ],
      });
      return true;
    }

    const draftId = `${message.guildId}_${Date.now().toString(36)}`;
    multiDeleteDrafts.set(draftId, {
      guildId: message.guildId,
      actorId: message.author.id,
      channelIds: uniqueValidIds,
      expiresAt: Date.now() + 10 * 60_000,
    });

    await message.reply(buildMultiDeletePickerPayload(draftId, message.guild, uniqueValidIds));
    return true;
  }

  if (slotPanelMatch) {
    try {
      const res = await client.services.tourneySetup.repostSlotManagerPanel(
        message.guild,
        slotPanelMatch[1]!
      );
      await message.reply({
        embeds: [
          EmbedFactory.success(
            'Slot Manager & Group Panels Posted',
            `Posted the interactive **Tourney Slot Manager** panel in <#${res.channelId}> for **${res.tourney.name}**.\nRefreshed **${res.groupsRefreshed}** group slotlist panel(s).`
          ),
        ],
      });
    } catch (err) {
      await message.reply({
        embeds: [EmbedFactory.error('Post Failed', err instanceof Error ? err.message : 'Failed to post slot manager panel.')],
      });
    }
    return true;
  }

  if (groupToggleMatch) {
    const makePublic = groupToggleMatch[1]!.toLowerCase() === 'public';
    const prefix = groupToggleMatch[2]!;
    try {
      const res = await client.services.tourneySetup.toggleGroupsVisibility(
        message.guild,
        prefix,
        makePublic
      );
      await message.reply({
        embeds: [
          EmbedFactory.success(
            `Groups Set to ${makePublic ? 'PUBLIC' : 'PRIVATE'}`,
            `Updated **${res.updatedCount}** group channel(s) for **${res.tourney.name}** (\`${res.tourney.prefix}\`).\n*Note: \`#confirmed-teams\` remains private (Owner/Admin only).*`
          ),
        ],
      });
    } catch (err) {
      await message.reply({
        embeds: [EmbedFactory.error('Update Failed', err instanceof Error ? err.message : 'Failed to update group visibility.')],
      });
    }
    return true;
  }

  const draftId = `${message.guildId}_${Date.now().toString(36)}`;
  const draft = getOrCreateDraft(draftId, message.guildId, message.author.id);
  await message.reply(buildSetupWizardPayload(draftId, draft));
  return true;
}

export async function handleTourneySetupSelect(
  interaction: StringSelectMenuInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, field, draftId] = interaction.customId.split(':');
  if (!draftId) return;

  const draft = getOrCreateDraft(draftId, interaction.guildId, interaction.user.id);
  if (draft.actorId !== interaction.user.id && !client.services.permissions.isBotOwner(interaction.user.id)) {
    await interaction.reply({ embeds: [EmbedFactory.error('Not Your Setup', 'Only the admin who opened this wizard can edit it.')], ephemeral: true });
    return;
  }

  const val = interaction.values[0];
  if (field === 'mode' && (val === 'SOLO' || val === 'DUO' || val === 'SQUAD')) {
    draft.mode = val;
  } else if (field === 'persp' && (val === 'TPP' || val === 'FPP')) {
    draft.perspective = val;
  } else if (field === 'slots' && val) {
    draft.slotsChoice = val;
  }
  draft.expiresAt = Date.now() + 15 * 60_000;

  await interaction.update(buildSetupWizardPayload(draftId, draft));
}

export async function handleTourneySetupButton(
  interaction: ButtonInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, action, draftId] = interaction.customId.split(':');
  if (!draftId) return;

  const allowed = await isAdminOrOwner(
    client,
    interaction.guildId,
    interaction.user.id,
    interaction.guild.ownerId,
    interaction.memberPermissions?.bitfield,
    extractRoles(interaction.member)
  );
  if (!allowed) {
    await interaction.reply({ embeds: [EmbedFactory.error('Permission Denied', "You don't have permission to use this.")], ephemeral: true });
    return;
  }

  if (action === 'cancel') {
    setupDrafts.delete(draftId);
    await interaction.update({ embeds: [EmbedFactory.info('Setup Cancelled', 'Tournament setup was cancelled.')], components: [] });
    return;
  }

  if (action === 'launch') {
    const draft = getOrCreateDraft(draftId, interaction.guildId, interaction.user.id);
    const modal = new ModalBuilder()
      .setCustomId(`tsetup_modal:${draftId}`)
      .setTitle('Tournament Setup Details');

    const nameInput = new TextInputBuilder()
      .setCustomId('name')
      .setLabel('Tournament Name')
      .setPlaceholder('INFERNO ARC 30K Cup')
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    const prefixInput = new TextInputBuilder()
      .setCustomId('prefix')
      .setLabel('Channel & Role Prefix (e.g. 30k)')
      .setPlaceholder('30k')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(14)
      .setRequired(true);

    const gameInput = new TextInputBuilder()
      .setCustomId('game')
      .setLabel('Game Name')
      .setValue('BGMI')
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    const prizeInput = new TextInputBuilder()
      .setCustomId('prize')
      .setLabel('Prize Pool (Amount & Type)')
      .setPlaceholder('₹30,000 Cash')
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    const instaSlotsLabel =
      draft.slotsChoice === 'CUSTOM'
        ? 'Instagram Handle | Slot Count (e.g. infernoarc.in | 60)'
        : 'Instagram Handle to Verify';
    const instaSlotsInput = new TextInputBuilder()
      .setCustomId('insta_slots')
      .setLabel(instaSlotsLabel.slice(0, 45))
      .setValue(draft.slotsChoice === 'CUSTOM' ? 'infernoarc.in | 60' : 'infernoarc.in')
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(nameInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(prefixInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(gameInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(prizeInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(instaSlotsInput)
    );

    await interaction.showModal(modal);
  }
}

export async function handleTourneySetupModal(
  interaction: ModalSubmitInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, draftId] = interaction.customId.split(':');
  if (!draftId) return;

  const allowed = await isAdminOrOwner(
    client,
    interaction.guildId,
    interaction.user.id,
    interaction.guild.ownerId,
    interaction.memberPermissions?.bitfield,
    extractRoles(interaction.member)
  );
  if (!allowed) {
    await interaction.reply({ embeds: [EmbedFactory.error('Permission Denied', "You don't have permission to run this setup.")], ephemeral: true });
    return;
  }

  const draft = getOrCreateDraft(draftId, interaction.guildId, interaction.user.id);
  const name = interaction.fields.getTextInputValue('name').trim();
  const prefix = interaction.fields.getTextInputValue('prefix').trim();
  const gameName = interaction.fields.getTextInputValue('game').trim();
  const prizePool = interaction.fields.getTextInputValue('prize').trim();
  const instaSlotsRaw = interaction.fields.getTextInputValue('insta_slots').trim();

  let instaHandle = instaSlotsRaw;
  let totalSlots: number | null = null;
  if (draft.slotsChoice === 'LIMITED') {
    totalSlots = null;
  } else if (draft.slotsChoice === 'CUSTOM') {
    const [hPart, sPart] = instaSlotsRaw.split('|').map((s) => s.trim());
    instaHandle = hPart || 'infernoarc.in';
    const parsedSlots = Number(sPart);
    if (!Number.isInteger(parsedSlots) || parsedSlots < 2 || parsedSlots > 500) {
      await interaction.reply({
        embeds: [EmbedFactory.error('Invalid Slot Count', 'Provide slots after `|`, e.g. `infernoarc.in | 60` (2–500).')],
        ephemeral: true,
      });
      return;
    }
    totalSlots = parsedSlots;
  } else {
    totalSlots = Number(draft.slotsChoice) || 100;
  }

  await interaction.deferReply({ ephemeral: true });
  try {
    const created = await client.services.tourneySetup.createTournamentSuite({
      guild: interaction.guild,
      actorId: interaction.user.id,
      name,
      gameName,
      mode: draft.mode,
      perspective: draft.perspective,
      totalSlots,
      prizePool,
      prefix,
      instaHandle,
    });
    setupDrafts.delete(draftId);

    const groupCount = totalSlots === null ? '1 (auto-expands every 20 teams)' : String(Math.ceil(totalSlots / 20));
    await interaction.editReply({
      embeds: [
        EmbedFactory.success(
          `Tournament Created — ${created.name}`,
          `Prefix: \`${created.prefix}\` • ID: \`${created.shortCode}\`\n` +
            `Roles: <@&${created.ssVerifyRoleId}> → <@&${created.confirmedTeamRoleId}>\n\n` +
            `**Public Channels (only \`queries\` unlocked initially):**\n` +
            `<#${created.infoChannelId}> <#${created.updateChannelId}> <#${created.scheduleChannelId}> <#${created.roadmapChannelId}>\n` +
            `<#${created.howToRegisterChannelId}> <#${created.ssVerifyChannelId}> <#${created.registerHereChannelId}>\n` +
            `<#${created.slotManagerChannelId}> <#${created.queriesChannelId}>\n\n` +
            `**Private (Owner/Admin only):** <#${created.confirmedTeamsChannelId}> + **${groupCount}** group channel(s).\n` +
            `*Toggle groups public later with:* \`Tgroups public ${created.prefix}\``
        ),
      ],
    });
  } catch (err) {
    await interaction.editReply({
      embeds: [EmbedFactory.error('Tournament Setup Failed', err instanceof Error ? err.message : 'Unexpected setup error.')],
    });
  }
}

// ---- Tourney Slot Manager Buttons & Modals ----
export async function handleTourneySlotButton(
  interaction: ButtonInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, action, tourneyId] = interaction.customId.split(':');
  if (!tourneyId) return;

  const tourney = await client.services.db.managedTournament.findUnique({ where: { id: tourneyId } });
  if (!tourney) {
    await interaction.reply({ embeds: [EmbedFactory.error('Not Found', 'This tournament no longer exists.')], ephemeral: true });
    return;
  }

  const roles = extractRoles(interaction.member);
  const admin = await isAdminOrOwner(
    client,
    interaction.guildId,
    interaction.user.id,
    interaction.guild.ownerId,
    interaction.memberPermissions?.bitfield,
    roles
  );

  // Swap Groups is strictly OWNER / ADMIN ONLY
  if (action === 'swap') {
    if (!admin) {
      await interaction.reply({
        embeds: [EmbedFactory.error('Owner / Admin Only', 'Only the **Bot Owner** or **Server Admin** can swap groups.')],
        ephemeral: true,
      });
      return;
    }
    const modal = new ModalBuilder()
      .setCustomId(`tslot_swap_modal:${tourney.id}`)
      .setTitle('Swap Two Teams (Groups/Slots)');
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('team_a')
          .setLabel('First Team Number (e.g. 1)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('team_b')
          .setLabel('Second Team Number (e.g. 25)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return;
  }

  // Remaining actions require <prefix> | Confirmed Team role (or Admin/Owner)
  if (!admin && !roles.includes(tourney.confirmedTeamRoleId)) {
    await interaction.reply({
      embeds: [
        EmbedFactory.error(
          'Role Required',
          `You need the <@&${tourney.confirmedTeamRoleId}> role to use this option.`
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (action === 'mygroup') {
    const team = await client.services.db.managedTournamentTeam.findUnique({
      where: { tourneyId_ownerId: { tourneyId: tourney.id, ownerId: interaction.user.id } },
    });
    if (!team) {
      await interaction.reply({
        embeds: [EmbedFactory.warning('No Slot Found', 'You do not have a confirmed team slot in this tournament.')],
        ephemeral: true,
      });
      return;
    }
    const roster = team.playerIds.map((id) => `<@${id}>`).join(' ');
    await interaction.reply({
      embeds: [
        EmbedFactory.info(
          `Team #${team.teamNumber} — ${team.teamName}`,
          `**Group:** Group ${team.groupNumber}\n**Slot:** Slot ${team.slotNumber}\n**Owner:** <@${team.ownerId}>\n**Players:** ${roster}`
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (action === 'rename') {
    const modal = new ModalBuilder()
      .setCustomId(`tslot_rename_modal:${tourney.id}`)
      .setTitle('Change Team Name');
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('new_name')
          .setLabel('New Unique Team Name')
          .setMaxLength(60)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return;
  }

  if (action === 'cancel') {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`tslot:cancel_confirm:${tourney.id}`)
        .setLabel('Confirm Cancel (Irreversible)')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`tslot:cancel_abort:${tourney.id}`)
        .setLabel('Keep My Slot')
        .setStyle(ButtonStyle.Secondary)
    );
    await interaction.reply({
      embeds: [
        EmbedFactory.warning(
          'Confirm Slot Cancellation',
          `Are you sure you want to cancel your slot in **${tourney.name}**?\n**This action is irreversible** and frees your slot & player tags immediately.`
        ),
      ],
      components: [row],
      ephemeral: true,
    });
    return;
  }

  if (action === 'cancel_abort') {
    await interaction.update({
      embeds: [EmbedFactory.info('Cancelled Aborted', 'Your slot is safe and unchanged.')],
      components: [],
    });
    return;
  }

  if (action === 'cancel_confirm') {
    await interaction.deferUpdate();
    const res = await client.services.tourneySetup.cancelTeamSlot(tourney.id, interaction.user.id);
    if (!res.ok) {
      await interaction.editReply({
        embeds: [EmbedFactory.error('Cancel Failed', res.reason)],
        components: [],
      });
      return;
    }
    await client.services.tourneySetup.syncDiscordAfterCancel(interaction.guild, res.tourney, res.team);
    await interaction.editReply({
      embeds: [
        EmbedFactory.success(
          'Slot Cancelled',
          `**Team #${res.team.teamNumber} — ${res.team.teamName}** has been removed. Group ${res.team.groupNumber}, Slot ${res.team.slotNumber} is now open.`
        ),
      ],
      components: [],
    });
  }
}

export async function handleTourneySlotModal(
  interaction: ModalSubmitInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [prefix, tourneyId] = interaction.customId.split(':');
  if (!tourneyId) return;

  if (prefix === 'tslot_rename_modal') {
    const newName = interaction.fields.getTextInputValue('new_name').trim();
    await interaction.deferReply({ ephemeral: true });
    const res = await client.services.tourneySetup.renameTeam(tourneyId, interaction.user.id, newName);
    if (!res.ok) {
      await interaction.editReply({ embeds: [EmbedFactory.error('Rename Failed', res.reason)] });
      return;
    }
    await client.services.tourneySetup.syncDiscordAfterRename(interaction.guild, res.tourney, res.team);
    await interaction.editReply({
      embeds: [
        EmbedFactory.success(
          'Team Name Updated',
          `Team #${res.team.teamNumber} is now **${res.team.teamName}** (Group ${res.team.groupNumber}, Slot ${res.team.slotNumber}).`
        ),
      ],
    });
    return;
  }

  if (prefix === 'tslot_swap_modal') {
    const allowed = await isAdminOrOwner(
      client,
      interaction.guildId,
      interaction.user.id,
      interaction.guild.ownerId,
      interaction.memberPermissions?.bitfield,
      extractRoles(interaction.member)
    );
    if (!allowed) {
      await interaction.reply({ embeds: [EmbedFactory.error('Owner / Admin Only', "You don't have permission to swap groups.")], ephemeral: true });
      return;
    }

    const numA = Number(interaction.fields.getTextInputValue('team_a').trim().replace('#', ''));
    const numB = Number(interaction.fields.getTextInputValue('team_b').trim().replace('#', ''));
    if (!Number.isInteger(numA) || !Number.isInteger(numB) || numA < 1 || numB < 1) {
      await interaction.reply({ embeds: [EmbedFactory.error('Invalid Numbers', 'Enter valid positive team numbers (e.g., `1` and `25`).')], ephemeral: true });
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    const res = await client.services.tourneySetup.swapTeams(tourneyId, numA, numB);
    if (!res.ok) {
      await interaction.editReply({ embeds: [EmbedFactory.error('Swap Failed', res.reason)] });
      return;
    }
    await client.services.tourneySetup.syncDiscordAfterSwap(interaction.guild, res.tourney, res.teamA, res.teamB);
    await interaction.editReply({
      embeds: [
        EmbedFactory.success(
          'Groups Swapped',
          `**Team #${res.teamA.teamNumber} (${res.teamA.teamName})** → Group ${res.teamA.groupNumber}, Slot ${res.teamA.slotNumber}\n` +
            `**Team #${res.teamB.teamNumber} (${res.teamB.teamName})** → Group ${res.teamB.groupNumber}, Slot ${res.teamB.slotNumber}`
        ),
      ],
    });
  }
}

export async function handleMultiChannelDeleteSelect(
  interaction: ChannelSelectMenuInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, , draftId] = interaction.customId.split(':');
  if (!draftId) return;

  const draft = multiDeleteDrafts.get(draftId);
  if (!draft || draft.expiresAt <= Date.now()) {
    await interaction.reply({
      embeds: [EmbedFactory.error('Expired', 'This delete menu has expired. Run `TDelete channels` again.')],
      ephemeral: true,
    });
    return;
  }

  const allowed = await isAdminOrOwner(
    client,
    interaction.guildId,
    interaction.user.id,
    interaction.guild.ownerId,
    interaction.memberPermissions?.bitfield,
    extractRoles(interaction.member)
  );
  if (!allowed || (draft.actorId !== interaction.user.id && !client.services.permissions.isBotOwner(interaction.user.id))) {
    await interaction.reply({
      embeds: [EmbedFactory.error('Permission Denied', 'Only the admin who started this command can select channels.')],
      ephemeral: true,
    });
    return;
  }

  await interaction.guild.channels.fetch().catch(() => undefined);
  draft.channelIds = [...new Set(interaction.values)].filter((id) =>
    interaction.guild!.channels.cache.has(id)
  );
  draft.expiresAt = Date.now() + 10 * 60_000;

  await interaction.update(buildMultiDeletePickerPayload(draftId, interaction.guild, draft.channelIds));
}

export async function handleMultiChannelDeleteButton(
  interaction: ButtonInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, action, draftId] = interaction.customId.split(':');
  if (!draftId) return;

  const allowed = await isAdminOrOwner(
    client,
    interaction.guildId,
    interaction.user.id,
    interaction.guild.ownerId,
    interaction.memberPermissions?.bitfield,
    extractRoles(interaction.member)
  );
  if (!allowed) {
    await interaction.reply({
      embeds: [EmbedFactory.error('Permission Denied', 'Only the **Bot Owner** or **Server Admin** can delete channels.')],
      ephemeral: true,
    });
    return;
  }

  const draft = multiDeleteDrafts.get(draftId);
  if (action === 'cancel') {
    multiDeleteDrafts.delete(draftId);
    await interaction.update({
      embeds: [EmbedFactory.info('Deletion Cancelled', 'No channels were deleted.')],
      components: [],
    });
    return;
  }

  if (action === 'confirm') {
    if (!draft || draft.expiresAt <= Date.now() || draft.channelIds.length === 0) {
      await interaction.update({
        embeds: [EmbedFactory.warning('Expired', 'This selection expired or is empty. Run `TDelete channels` again.')],
        components: [],
      });
      return;
    }

    if (draft.actorId !== interaction.user.id && !client.services.permissions.isBotOwner(interaction.user.id)) {
      await interaction.reply({
        embeds: [EmbedFactory.error('Not Your Prompt', 'Only the admin who ran `TDelete channels` can confirm it.')],
        ephemeral: true,
      });
      return;
    }

    const targets = [...new Set(draft.channelIds)];
    multiDeleteDrafts.delete(draftId);
    await interaction.guild.channels.fetch().catch(() => undefined);

    const buttonChannelIncluded = targets.includes(interaction.channelId);
    await interaction.update({
      embeds: [EmbedFactory.info('Deleting Channels...', `Removing **${targets.length}** selected channel(s)...`)],
      components: [],
    });

    const deletedIds: string[] = [];
    let failedCount = 0;

    // Delete all other selected channels first so we can still edit the reply cleanly
    for (const id of targets) {
      if (id === interaction.channelId) continue;
      const ch = interaction.guild.channels.cache.get(id);
      if (!ch) continue;
      const ok = await ch
        .delete(`TDelete channels by ${interaction.user.id}`)
        .then(() => true)
        .catch(() => false);
      if (ok) deletedIds.push(id);
      else failedCount++;
    }

    // Clean up any matching tournament DB entries for deleted groups or categories
    if (deletedIds.length > 0) {
      await client.services.db.managedTournamentGroup
        .deleteMany({ where: { channelId: { in: deletedIds } } })
        .catch(() => undefined);
      await client.services.db.managedTournament
        .deleteMany({
          where: {
            guildId: interaction.guildId,
            OR: [
              { publicCategoryId: { in: deletedIds } },
              { privateCategoryId: { in: deletedIds } },
            ],
          },
        })
        .catch(() => undefined);
      client.services.tourneySetup.invalidateCache();
    }

    if (buttonChannelIncluded) {
      const currentCh = interaction.guild.channels.cache.get(interaction.channelId);
      if (currentCh) {
        const ok = await currentCh
          .delete(`TDelete channels by ${interaction.user.id}`)
          .then(() => true)
          .catch(() => false);
        if (ok) {
          await client.services.db.managedTournamentGroup
            .deleteMany({ where: { channelId: interaction.channelId } })
            .catch(() => undefined);
          client.services.tourneySetup.invalidateCache();
          return;
        }
        failedCount++;
      }
    }

    const failedNote = failedCount > 0 ? `\n*${failedCount} channel(s) could not be deleted (missing permissions or already removed).*` : '';
    await interaction
      .editReply({
        embeds: [
          EmbedFactory.success(
            'Channels Deleted',
            `Deleted **${deletedIds.length}** channel(s).${failedNote}`
          ),
        ],
        components: [],
      })
      .catch(() => undefined);
  }
}

// ---- Group Slotlist Buttons & Modals ----
export async function handleTourneyGroupButton(
  interaction: ButtonInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [, action, tourneyId, groupStr] = interaction.customId.split(':');
  const groupNumber = Number(groupStr);
  if (!tourneyId || !Number.isInteger(groupNumber) || groupNumber < 1) return;

  const tourney = await client.services.db.managedTournament.findUnique({ where: { id: tourneyId } });
  if (!tourney) {
    await interaction.reply({ embeds: [EmbedFactory.error('Not Found', 'This tournament no longer exists.')], ephemeral: true });
    return;
  }

  if (action === 'refresh') {
    await interaction.deferReply({ ephemeral: true });
    await client.services.tourneySetup.refreshGroupEmbed(interaction.guild, tourney.id, groupNumber);
    await interaction.editReply({
      embeds: [EmbedFactory.success('Slotlist Refreshed', `Updated **Group ${groupNumber}** slotlist live.`)],
    });
    return;
  }

  const allowed = await isAdminOrOwner(
    client,
    interaction.guildId,
    interaction.user.id,
    interaction.guild.ownerId,
    interaction.memberPermissions?.bitfield,
    extractRoles(interaction.member)
  );
  if (!allowed) {
    await interaction.reply({
      embeds: [EmbedFactory.error('Owner / Admin Only', 'Only the **Bot Owner** or **Server Admin** can manage group slotlists.')],
      ephemeral: true,
    });
    return;
  }

  if (action === 'syncroles') {
    await interaction.deferReply({ ephemeral: true });
    const teams = await client.services.db.managedTournamentTeam.findMany({
      where: { tourneyId: tourney.id, groupNumber },
      orderBy: { slotNumber: 'asc' },
    });
    let assigned = 0;
    let alreadyHad = 0;
    let missing = 0;
    for (const t of teams) {
      const member = await interaction.guild.members.fetch(t.ownerId).catch(() => null);
      if (!member) {
        missing++;
        continue;
      }
      if (member.roles.cache.has(tourney.confirmedTeamRoleId)) {
        alreadyHad++;
      } else {
        const ok = await member.roles
          .add(tourney.confirmedTeamRoleId, `Group ${groupNumber} role sync by ${interaction.user.id}`)
          .then(() => true)
          .catch(() => false);
        if (ok) assigned++;
        else missing++;
      }
    }
    await interaction.editReply({
      embeds: [
        EmbedFactory.success(
          `Roles Synced — Group ${groupNumber}`,
          `Checked **${teams.length}** team(s) for <@&${tourney.confirmedTeamRoleId}>:\n• Assigned: **${assigned}**\n• Already had role: **${alreadyHad}**\n• Skipped / left server: **${missing}**`
        ),
      ],
    });
    return;
  }

  if (action === 'edit') {
    const modal = new ModalBuilder()
      .setCustomId(`tgroup_edit_modal:${tourney.id}:${groupNumber}`)
      .setTitle(`Edit Group ${groupNumber} Slotlist`);
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('slot_number')
          .setLabel('Slot Number (1–20)')
          .setPlaceholder('1')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(2)
          .setRequired(true)
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('new_name')
          .setLabel('New Unique Team Name')
          .setPlaceholder('Team INFERNO ARC')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(60)
          .setRequired(true)
      )
    );
    await interaction.showModal(modal);
    return;
  }

  if (action === 'remove') {
    const modal = new ModalBuilder()
      .setCustomId(`tgroup_remove_modal:${tourney.id}:${groupNumber}`)
      .setTitle(`Remove Team — Group ${groupNumber}`);
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('slot_number')
          .setLabel('Slot Number to Remove (1–20)')
          .setPlaceholder('1')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(2)
          .setRequired(true)
      )
    );
    await interaction.showModal(modal);
  }
}

export async function handleTourneyGroupModal(
  interaction: ModalSubmitInteraction,
  client: InfaClient
): Promise<void> {
  if (!interaction.guild || !interaction.guildId) return;
  const [prefix, tourneyId, groupStr] = interaction.customId.split(':');
  const groupNumber = Number(groupStr);
  if (!tourneyId || !Number.isInteger(groupNumber) || groupNumber < 1) return;

  const allowed = await isAdminOrOwner(
    client,
    interaction.guildId,
    interaction.user.id,
    interaction.guild.ownerId,
    interaction.memberPermissions?.bitfield,
    extractRoles(interaction.member)
  );
  if (!allowed) {
    await interaction.reply({
      embeds: [EmbedFactory.error('Owner / Admin Only', 'Only the **Bot Owner** or **Server Admin** can edit group slotlists.')],
      ephemeral: true,
    });
    return;
  }

  const slotNumber = Number(interaction.fields.getTextInputValue('slot_number').trim().replace(/^0+/, '') || '0');
  if (!Number.isInteger(slotNumber) || slotNumber < 1 || slotNumber > 20) {
    await interaction.reply({
      embeds: [EmbedFactory.error('Invalid Slot Number', 'Enter a slot number between **1** and **20**.')],
      ephemeral: true,
    });
    return;
  }

  if (prefix === 'tgroup_edit_modal') {
    const newName = interaction.fields.getTextInputValue('new_name').trim();
    await interaction.deferReply({ ephemeral: true });
    const res = await client.services.tourneySetup.editSlotTeamName(
      tourneyId,
      groupNumber,
      slotNumber,
      newName
    );
    if (!res.ok) {
      await interaction.editReply({ embeds: [EmbedFactory.error('Edit Failed', res.reason)] });
      return;
    }
    await client.services.tourneySetup.syncDiscordAfterRename(interaction.guild, res.tourney, res.team);
    await interaction.editReply({
      embeds: [
        EmbedFactory.success(
          'Slot Updated',
          `Group ${groupNumber}, Slot ${String(slotNumber).padStart(2, '0')} (Team #${res.team.teamNumber}) renamed to **${res.team.teamName}**.`
        ),
      ],
    });
    return;
  }

  if (prefix === 'tgroup_remove_modal') {
    await interaction.deferReply({ ephemeral: true });
    const res = await client.services.tourneySetup.removeTeamBySlot(
      tourneyId,
      groupNumber,
      slotNumber
    );
    if (!res.ok) {
      await interaction.editReply({ embeds: [EmbedFactory.error('Remove Failed', res.reason)] });
      return;
    }
    await client.services.tourneySetup.syncDiscordAfterCancel(interaction.guild, res.tourney, res.team);
    await interaction.editReply({
      embeds: [
        EmbedFactory.success(
          'Team Removed',
          `Removed **Team #${res.team.teamNumber} — ${res.team.teamName}** from Group ${groupNumber}, Slot ${String(slotNumber).padStart(2, '0')}.\nSlot is now reset to ❌ and player tags are released.`
        ),
      ],
    });
  }
}
