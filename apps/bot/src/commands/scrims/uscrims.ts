import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import type { ScrimConfig } from '@infa-qt/db';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import { buildSlotlistEmbed } from '../../embeds/SlotlistEmbedBuilder.js';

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

export function buildUScrimsPanel(configs: ScrimConfig[], selectedId?: string) {
  const selected = configs.find((c) => c.id === selectedId) ?? configs[0];

  const embed = EmbedFactory.info(
    'INFA QT — Ultimate Scrims Control Panel',
    configs.length > 0
      ? 'Select a saved scrim configuration below to launch lobbies, pause/resume registrations, or inspect channel bindings.'
      : 'No Ultimate Scrims configurations created yet. Use `/uscrims create` to add reusable multi-channel scrim presets.'
  );

  if (selected) {
    embed.addFields(
      { name: 'Selected Config', value: `**${selected.name}** (\`${selected.id}\`)`, inline: true },
      { name: 'State', value: selected.active ? '`ACTIVE`' : '`PAUSED`', inline: true },
      {
        name: 'Slots',
        value: `${selected.defaultMaxSlots} total (${selected.reservedSlotsCount} reserved)`,
        inline: true,
      },
      {
        name: 'Registration Channels',
        value: selected.registrationChannelIds.map((id) => `<#${id}>`).join(', ') || '`None`',
        inline: false,
      },
      {
        name: 'Slotlist Channel',
        value: `<#${selected.slotlistChannelId}> • TZ: \`${selected.timezone}\``,
        inline: true,
      },
      {
        name: 'Roster Rules',
        value: `${selected.minPlayersPerTeam}-${selected.maxPlayersPerTeam} players`,
        inline: true,
      }
    );
    if (selected.customRegMessage) {
      embed.addFields({ name: 'Custom Message', value: selected.customRegMessage, inline: false });
    }
  }

  const rows: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [];

  if (configs.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId('uscrims:select')
      .setPlaceholder('Choose a scrim configuration...')
      .addOptions(
        configs.slice(0, 25).map((cfg) => ({
          label: cfg.name.slice(0, 100),
          description: `${cfg.defaultMaxSlots} slots • ${cfg.active ? 'ACTIVE' : 'PAUSED'}`,
          value: cfg.id,
          default: selected?.id === cfg.id,
        }))
      );
    rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  }

  const targetId = selected?.id ?? 'none';
  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`uscrims:launch:${targetId}`)
      .setLabel('Launch Scrim')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!selected || !selected.active),
    new ButtonBuilder()
      .setCustomId(`uscrims:toggle:${targetId}`)
      .setLabel(selected?.active ? 'Pause Config' : 'Activate Config')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId(`uscrims:delete:${targetId}`)
      .setLabel('Delete Config')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!selected),
    new ButtonBuilder()
      .setCustomId('uscrims:refresh:panel')
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Secondary)
  );
  rows.push(buttons);

  return { embed, components: rows };
}

export async function broadcastConfigPanels(
  ctx: CommandContext,
  guildId: string,
  scrimId: string,
  channelIds: string[],
  customMessage?: string | null
) {
  const view = await ctx.client.services.scrims.getSlotlistView(guildId, scrimId);
  const { embed, components } = buildSlotlistEmbed(view);

  for (const chId of channelIds) {
    const ch = await ctx.client.channels.fetch(chId).catch(() => null);
    if (ch?.isTextBased() && 'send' in ch) {
      await (ch as TextChannel)
        .send({
          content: customMessage ?? undefined,
          embeds: [embed],
          components,
        })
        .catch(() => undefined);
    }
  }
}

export const uscrimsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('uscrims')
    .setDescription('Ultimate Scrims — manage multiple reusable scrim configs and interactive panels.')
    .addSubcommand((sub) =>
      sub.setName('panel').setDescription('Open the interactive Ultimate Scrims management panel.')
    )
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create an independent reusable scrim configuration.')
        .addStringOption((o) => o.setName('name').setDescription('Config name (e.g. T1 Nightly)').setRequired(true))
        .addChannelOption((o) =>
          o
            .setName('reg_channel')
            .setDescription('Primary registration channel')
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
        .addChannelOption((o) =>
          o
            .setName('extra_reg_channel')
            .setDescription('Optional secondary registration channel')
            .addChannelTypes(ChannelType.GuildText)
        )
        .addIntegerOption((o) =>
          o.setName('slots').setDescription('Default total slots (default 20)').setMinValue(2).setMaxValue(100)
        )
        .addIntegerOption((o) =>
          o.setName('reserved_slots').setDescription('Default reserved slots (default 0)').setMinValue(0).setMaxValue(50)
        )
        .addRoleOption((o) => o.setName('required_role').setDescription('Required role for registration'))
        .addStringOption((o) => o.setName('custom_message').setDescription('Custom registration announcement text'))
        .addStringOption((o) => o.setName('timezone').setDescription('IANA timezone (default server timezone)'))
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('List all Ultimate Scrims configurations in this server.')
    )
    .addSubcommand((sub) =>
      sub
        .setName('launch')
        .setDescription('Launch a live scrim lobby from an Ultimate Scrims configuration.')
        .addStringOption((o) => o.setName('config_id').setDescription('Configuration').setRequired(true).setAutocomplete(true))
        .addStringOption((o) =>
          o.setName('scheduled_at').setDescription('Match ISO timestamp (e.g. 2026-12-20T15:00:00Z)').setRequired(true)
        )
        .addIntegerOption((o) =>
          o.setName('close_minutes_before').setDescription('Close registration N minutes before match (default 30)').setMinValue(5).setMaxValue(1440)
        )
        .addStringOption((o) => o.setName('lobby_name').setDescription('Optional custom lobby name'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('Pause or activate an Ultimate Scrims configuration.')
        .addStringOption((o) => o.setName('config_id').setDescription('Configuration').setRequired(true).setAutocomplete(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('Delete an Ultimate Scrims configuration.')
        .addStringOption((o) => o.setName('config_id').setDescription('Configuration').setRequired(true).setAutocomplete(true))
    ),

  async autocomplete(interaction, ctx) {
    if (!interaction.guildId) return;
    const focused = interaction.options.getFocused().toLowerCase();
    const configs = await ctx.client.services.uscrims.listConfigs(interaction.guildId);
    await interaction.respond(
      configs
        .filter((c) => c.name.toLowerCase().includes(focused) || c.id.includes(focused))
        .slice(0, 25)
        .map((c) => ({
          name: `${c.name} [${c.active ? 'ACTIVE' : 'PAUSED'}] (${c.defaultMaxSlots} slots)`,
          value: c.id,
        }))
    );
  },

  async execute(interaction, ctx) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);
    await assertManagePerm(interaction, ctx);

    if (sub === 'panel') {
      const configs = await ctx.client.services.uscrims.listConfigs(guildId);
      const { embed, components } = buildUScrimsPanel(configs);
      await interaction.reply({ embeds: [embed], components, ephemeral: true });
      return;
    }

    if (sub === 'create') {
      const reg1 = interaction.options.getChannel('reg_channel', true);
      const reg2 = interaction.options.getChannel('extra_reg_channel');
      const slotCh = interaction.options.getChannel('slotlist_channel', true);
      const role = interaction.options.getRole('required_role');
      const guildRow = await ctx.client.services.db.guild.findUnique({ where: { id: guildId } });
      const tz = interaction.options.getString('timezone') ?? guildRow?.timezone ?? 'Asia/Kolkata';

      const regChannels = Array.from(new Set([reg1.id, ...(reg2 ? [reg2.id] : [])]));

      const cfg = await ctx.client.services.uscrims.createConfig({
        guildId,
        name: interaction.options.getString('name', true),
        registrationChannelIds: regChannels,
        slotlistChannelId: slotCh.id,
        defaultMaxSlots: interaction.options.getInteger('slots') ?? 20,
        reservedSlotsCount: interaction.options.getInteger('reserved_slots') ?? 0,
        requiredRoleIds: role ? [role.id] : [],
        customRegMessage: interaction.options.getString('custom_message') ?? undefined,
        timezone: tz,
        createdBy: interaction.user.id,
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Ultimate Scrims Config Created',
            `**${cfg.name}** (\`${cfg.id}\`) saved with ${cfg.registrationChannelIds.length} registration channel(s).`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'list') {
      const configs = await ctx.client.services.uscrims.listConfigs(guildId);
      const body =
        configs.length > 0
          ? configs
              .map(
                (c) =>
                  `• **${c.name}** (\`${c.id}\`) — \`${c.active ? 'ACTIVE' : 'PAUSED'}\` • ${c.defaultMaxSlots} slots • ${c.registrationChannelIds.length} reg channel(s)`
              )
              .join('\n')
          : 'No Ultimate Scrims configurations found.';
      await interaction.reply({
        embeds: [EmbedFactory.info('Ultimate Scrims Configurations', body)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'launch') {
      const configId = interaction.options.getString('config_id', true);
      const scheduledAt = new Date(interaction.options.getString('scheduled_at', true));
      if (Number.isNaN(scheduledAt.getTime())) {
        await interaction.reply({
          embeds: [EmbedFactory.error('Invalid Date', 'Provide a valid ISO timestamp, e.g. `2026-12-20T15:00:00Z`.')],
          ephemeral: true,
        });
        return;
      }

      const { scrim, config } = await ctx.client.services.uscrims.launchScrimFromConfig({
        guildId,
        configId,
        actorId: interaction.user.id,
        scheduledAt,
        closeMinutesBefore: interaction.options.getInteger('close_minutes_before') ?? 30,
        overrideName: interaction.options.getString('lobby_name') ?? undefined,
      });

      await broadcastConfigPanels(
        ctx,
        guildId,
        scrim.id,
        config.registrationChannelIds,
        config.customRegMessage
      ).catch(() => undefined);

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Scrim Launched from Config',
            `**${scrim.name}** (\`${scrim.id}\`) is **${scrim.status}** across ${config.registrationChannelIds.length} channel(s).`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'toggle') {
      const configId = interaction.options.getString('config_id', true);
      const updated = await ctx.client.services.uscrims.toggleConfig(
        guildId,
        configId,
        interaction.user.id
      );
      await interaction.reply({
        embeds: [
          EmbedFactory.info(
            'Configuration Toggled',
            `**${updated.name}** is now \`${updated.active ? 'ACTIVE' : 'PAUSED'}\`.`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'delete') {
      const configId = interaction.options.getString('config_id', true);
      await ctx.client.services.uscrims.deleteConfig(guildId, configId, interaction.user.id);
      await interaction.reply({
        embeds: [EmbedFactory.success('Configuration Deleted', `Removed config \`${configId}\`.`)],
        ephemeral: true,
      });
    }
  },
};
