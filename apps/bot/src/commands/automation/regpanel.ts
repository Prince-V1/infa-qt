import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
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
      roleIds: getRoles(interaction),
      isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
      discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
    },
    'SCRIM_MANAGE'
  );
}

export function buildRegistrationPanelPayload(panel: {
  id: string;
  title: string;
  description: string;
  mode: string;
  emoji: string | null;
  maxEntries: number;
  status: string;
  entriesCount: number;
}) {
  const embed = EmbedFactory.create({
    title: panel.title,
    description: panel.description,
    tone: panel.status === 'ACTIVE' ? 'brand' : 'neutral',
    footerSuffix: `Panel ID: ${panel.id}`,
  }).addFields(
    { name: 'Entries', value: `\`${panel.entriesCount} / ${panel.maxEntries}\``, inline: true },
    { name: 'Mode', value: `\`${panel.mode}\``, inline: true },
    { name: 'Status', value: `\`${panel.status}\``, inline: true }
  );

  if (panel.mode === 'BUTTON') {
    const disabled = panel.status !== 'ACTIVE' || panel.entriesCount >= panel.maxEntries;
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`regpanel:join:${panel.id}`)
        .setLabel('Join Registration')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`regpanel:leave:${panel.id}`)
        .setLabel('Leave')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(panel.status !== 'ACTIVE')
    );
    return { embeds: [embed], components: [row] };
  }

  return { embeds: [embed], components: [] };
}

export const regpanelCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('regpanel')
    .setDescription('Configurable button & reaction registration panels.')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Publish a custom button or reaction registration panel.')
        .addStringOption((o) => o.setName('title').setDescription('Panel title').setRequired(true))
        .addStringOption((o) => o.setName('description').setDescription('Registration instructions').setRequired(true))
        .addChannelOption((o) =>
          o.setName('channel').setDescription('Target channel').addChannelTypes(ChannelType.GuildText).setRequired(true)
        )
        .addIntegerOption((o) => o.setName('max_entries').setDescription('Maximum entries').setRequired(true).setMinValue(1).setMaxValue(500))
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('Interaction mode')
            .addChoices({ name: 'Interactive Buttons', value: 'BUTTON' }, { name: 'Emoji Reaction', value: 'REACTION' })
        )
        .addStringOption((o) => o.setName('emoji').setDescription('Reaction emoji (default ✅)'))
        .addRoleOption((o) => o.setName('required_role').setDescription('Restrict registration to this role'))
        .addRoleOption((o) => o.setName('auto_role').setDescription('Role automatically granted on join'))
        .addStringOption((o) => o.setName('confirm_message').setDescription('Custom confirmation message'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('close')
        .setDescription('Close an active registration panel.')
        .addStringOption((o) => o.setName('panel_id').setDescription('Panel ID').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('List registration panels in this server.')
    ),

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'create') {
      await assertManagePerm(interaction, ctx);
      const channel = interaction.options.getChannel('channel', true) as TextChannel;
      const mode = (interaction.options.getString('mode') ?? 'BUTTON') as 'BUTTON' | 'REACTION';
      const emoji = interaction.options.getString('emoji') ?? '✅';
      const requiredRole = interaction.options.getRole('required_role');

      const panel = await ctx.client.services.regPanels.createPanel({
        guildId,
        title: interaction.options.getString('title', true),
        description: interaction.options.getString('description', true),
        mode,
        emoji,
        maxEntries: interaction.options.getInteger('max_entries', true),
        allowedRoleIds: requiredRole ? [requiredRole.id] : [],
        autoRoleId: interaction.options.getRole('auto_role')?.id,
        customConfirmMessage: interaction.options.getString('confirm_message') ?? undefined,
        channelId: channel.id,
        createdBy: interaction.user.id,
      });

      const payload = buildRegistrationPanelPayload({ ...panel, entriesCount: 0 });
      const sent = await channel.send(payload);
      await ctx.client.services.regPanels.attachMessageId(panel.id, sent.id);

      if (mode === 'REACTION') {
        await sent.react(emoji).catch(() => undefined);
      }

      await interaction.reply({
        embeds: [EmbedFactory.success('Registration Panel Created', `Published panel \`${panel.id}\` in <#${channel.id}>.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'close') {
      await assertManagePerm(interaction, ctx);
      const panelId = interaction.options.getString('panel_id', true);
      const closed = await ctx.client.services.regPanels.closePanel(guildId, panelId, interaction.user.id);
      await interaction.reply({
        embeds: [EmbedFactory.warning('Panel Closed', `Registration panel **${closed.title}** closed.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'list') {
      const panels = await ctx.client.services.db.registrationPanel.findMany({
        where: { guildId },
        orderBy: { createdAt: 'desc' },
        take: 15,
        include: { _count: { select: { entries: true } } },
      });
      const lines =
        panels.length > 0
          ? panels.map((p) => `• \`${p.id}\` — **${p.title}** (${p.mode}, \`${p.status}\`, ${p._count.entries}/${p.maxEntries})`)
          : ['No registration panels created yet.'];
      await interaction.reply({
        embeds: [EmbedFactory.info('Registration Panels', lines.join('\n'))],
        ephemeral: true,
      });
    }
  },
};
