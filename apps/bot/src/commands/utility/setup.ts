import { SlashCommandBuilder, ChannelType, type Guild as DiscordGuild } from 'discord.js';
import type { PrismaClient } from '@infa-qt/db';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export interface SetupConfigInput {
  guildId: string;
  actorId: string;
  timezone?: string;
  managerRoleId?: string;
  moderatorRoleId?: string;
  modLogChannelId?: string;
  scrimLogChannelId?: string;
  idpLogChannelId?: string;
  reportChannelId?: string;
  scrimCategoryId?: string;
  tournamentCategoryId?: string;
  defaultScoringPresetId?: string;
}

export async function applyGuildSetup(db: PrismaClient, input: SetupConfigInput) {
  const existing = await db.guildSettings.findUnique({
    where: { guildId: input.guildId },
  });

  const managerRoleIds = new Set(existing?.managerRoleIds ?? []);
  if (input.managerRoleId) managerRoleIds.add(input.managerRoleId);

  const moderatorRoleIds = new Set(existing?.moderatorRoleIds ?? []);
  if (input.moderatorRoleId) moderatorRoleIds.add(input.moderatorRoleId);

  if (input.timezone) {
    await db.guild.update({
      where: { id: input.guildId },
      data: { timezone: input.timezone },
    });
  }

  return db.guildSettings.upsert({
    where: { guildId: input.guildId },
    create: {
      guildId: input.guildId,
      managerRoleIds: [...managerRoleIds],
      moderatorRoleIds: [...moderatorRoleIds],
      modLogChannelId: input.modLogChannelId,
      scrimLogChannelId: input.scrimLogChannelId,
      idpLogChannelId: input.idpLogChannelId,
      reportChannelId: input.reportChannelId,
      scrimCategoryId: input.scrimCategoryId,
      tournamentCategoryId: input.tournamentCategoryId,
      defaultScoringPresetId: input.defaultScoringPresetId,
    },
    update: {
      managerRoleIds: [...managerRoleIds],
      moderatorRoleIds: [...moderatorRoleIds],
      ...(input.modLogChannelId !== undefined ? { modLogChannelId: input.modLogChannelId } : {}),
      ...(input.scrimLogChannelId !== undefined ? { scrimLogChannelId: input.scrimLogChannelId } : {}),
      ...(input.idpLogChannelId !== undefined ? { idpLogChannelId: input.idpLogChannelId } : {}),
      ...(input.reportChannelId !== undefined ? { reportChannelId: input.reportChannelId } : {}),
      ...(input.scrimCategoryId !== undefined ? { scrimCategoryId: input.scrimCategoryId } : {}),
      ...(input.tournamentCategoryId !== undefined
        ? { tournamentCategoryId: input.tournamentCategoryId }
        : {}),
      ...(input.defaultScoringPresetId !== undefined
        ? { defaultScoringPresetId: input.defaultScoringPresetId }
        : {}),
    },
  });
}

function formatChannelMention(id?: string | null): string {
  return id ? `<#${id}>` : '`Not configured`';
}

function formatRoleMentions(ids: string[]): string {
  return ids.length > 0 ? ids.map((id) => `<@&${id}>`).join(', ') : '`None`';
}

export const setupCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Configure INFA QT roles, log channels, categories, and defaults for this server.')
    .addSubcommand((sub) =>
      sub
        .setName('configure')
        .setDescription('Set or update INFA QT server configuration.')
        .addRoleOption((opt) =>
          opt.setName('manager_role').setDescription('Add an esports manager role (scrims & tournaments)')
        )
        .addRoleOption((opt) =>
          opt.setName('moderator_role').setDescription('Add a moderator role (reports & automod)')
        )
        .addChannelOption((opt) =>
          opt
            .setName('mod_log_channel')
            .setDescription('Channel for moderation & server activity logs')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
        .addChannelOption((opt) =>
          opt
            .setName('scrim_log_channel')
            .setDescription('Channel for scrim & slotlist audit logs')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
        .addChannelOption((opt) =>
          opt
            .setName('idp_log_channel')
            .setDescription('Staff-only channel for IDP dispatch audit notifications (no passwords)')
            .addChannelTypes(ChannelType.GuildText)
        )
        .addChannelOption((opt) =>
          opt
            .setName('report_channel')
            .setDescription('Staff channel for incoming player/team reports')
            .addChannelTypes(ChannelType.GuildText)
        )
        .addChannelOption((opt) =>
          opt
            .setName('scrim_category')
            .setDescription('Default Discord category for scrim channels')
            .addChannelTypes(ChannelType.GuildCategory)
        )
        .addChannelOption((opt) =>
          opt
            .setName('tournament_category')
            .setDescription('Default Discord category for tournament channels')
            .addChannelTypes(ChannelType.GuildCategory)
        )
        .addStringOption((opt) =>
          opt
            .setName('timezone')
            .setDescription('IANA timezone (e.g., Asia/Kolkata, UTC)')
            .setMaxLength(50)
        )
        .addStringOption((opt) =>
          opt
            .setName('scoring_preset')
            .setDescription('Default BGMI scoring preset')
            .addChoices(
              { name: 'BGMI Official 10-Point', value: 'preset_bgmi_10pt' },
              { name: 'BGMI Classic 15-Point', value: 'preset_bgmi_15pt' }
            )
        )
    )
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('View the current INFA QT server configuration.')
    ),
  requiredAction: 'SERVER_SETUP',
  async execute(interaction, ctx) {
    const guild = interaction.guild as DiscordGuild;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'configure') {
      const timezone = interaction.options.getString('timezone') ?? undefined;
      if (timezone) {
        try {
          Intl.DateTimeFormat(undefined, { timeZone: timezone });
        } catch {
          await interaction.reply({
            embeds: [
              EmbedFactory.error(
                'Invalid Timezone',
                `\`${timezone}\` is not a valid IANA timezone (example: \`Asia/Kolkata\`, \`UTC\`).`
              ),
            ],
            ephemeral: true,
          });
          return;
        }
      }

      const updated = await applyGuildSetup(ctx.client.services.db, {
        guildId: guild.id,
        actorId: interaction.user.id,
        timezone,
        managerRoleId: interaction.options.getRole('manager_role')?.id,
        moderatorRoleId: interaction.options.getRole('moderator_role')?.id,
        modLogChannelId: interaction.options.getChannel('mod_log_channel')?.id,
        scrimLogChannelId: interaction.options.getChannel('scrim_log_channel')?.id,
        idpLogChannelId: interaction.options.getChannel('idp_log_channel')?.id,
        reportChannelId: interaction.options.getChannel('report_channel')?.id,
        scrimCategoryId: interaction.options.getChannel('scrim_category')?.id,
        tournamentCategoryId: interaction.options.getChannel('tournament_category')?.id,
        defaultScoringPresetId: interaction.options.getString('scoring_preset') ?? undefined,
      });

      await ctx.client.services.audit.log({
        guildId: guild.id,
        actorId: interaction.user.id,
        action: 'SERVER_SETUP_UPDATED',
        module: 'settings',
        targetId: guild.id,
        metadata: {
          timezone,
          managerRolesCount: updated.managerRoleIds.length,
          moderatorRolesCount: updated.moderatorRoleIds.length,
        },
      });

      const embed = EmbedFactory.success(
        'Server Configuration Updated',
        `INFA QT settings saved for **${guild.name}**. All features are 100% free and active.`
      ).addFields(
        { name: 'Manager Roles', value: formatRoleMentions(updated.managerRoleIds), inline: true },
        { name: 'Moderator Roles', value: formatRoleMentions(updated.moderatorRoleIds), inline: true },
        { name: 'Mod Log Channel', value: formatChannelMention(updated.modLogChannelId), inline: true },
        { name: 'Scrim Log Channel', value: formatChannelMention(updated.scrimLogChannelId), inline: true },
        { name: 'IDP Log Channel', value: formatChannelMention(updated.idpLogChannelId), inline: true },
        { name: 'Report Channel', value: formatChannelMention(updated.reportChannelId), inline: true }
      );

      await interaction.reply({ embeds: [embed], ephemeral: true });
      return;
    }

    const [guildRow, settings] = await Promise.all([
      ctx.client.services.db.guild.findUnique({ where: { id: guild.id } }),
      ctx.client.services.db.guildSettings.findUnique({ where: { guildId: guild.id } }),
    ]);

    const embed = EmbedFactory.info(
      `Setup Overview — ${guild.name}`,
      'Current INFA QT operational bindings for this server.'
    ).addFields(
      { name: 'Timezone', value: `\`${guildRow?.timezone ?? 'Asia/Kolkata'}\``, inline: true },
      { name: 'Prefix', value: `\`${guildRow?.prefix ?? '!'}\``, inline: true },
      {
        name: 'AutoMod',
        value: settings?.automodEnabled ? '`Enabled`' : '`Disabled`',
        inline: true,
      },
      {
        name: 'Manager Roles',
        value: formatRoleMentions(settings?.managerRoleIds ?? []),
        inline: true,
      },
      {
        name: 'Moderator Roles',
        value: formatRoleMentions(settings?.moderatorRoleIds ?? []),
        inline: true,
      },
      {
        name: 'Default Scoring',
        value: `\`${settings?.defaultScoringPresetId ?? 'preset_bgmi_10pt'}\``,
        inline: true,
      },
      { name: 'Mod Logs', value: formatChannelMention(settings?.modLogChannelId), inline: true },
      { name: 'Scrim Logs', value: formatChannelMention(settings?.scrimLogChannelId), inline: true },
      { name: 'Report Channel', value: formatChannelMention(settings?.reportChannelId), inline: true }
    );

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};
