import {
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export function renderWelcomeMessage(
  template: string,
  params: { userId: string; username: string; serverName: string; memberCount: number }
): string {
  return template
    .replaceAll('{user}', `<@${params.userId}>`)
    .replaceAll('{username}', params.username)
    .replaceAll('{server}', params.serverName)
    .replaceAll('{memberCount}', String(params.memberCount));
}

export const serverSettingsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('server-settings')
    .setDescription('Configure server timezone, welcome messages, categories, and roles.')
    .addSubcommand((sub) => sub.setName('view').setDescription('View all server settings.'))
    .addSubcommand((sub) =>
      sub
        .setName('welcome')
        .setDescription('Configure custom welcome messages for joining members.')
        .addChannelOption((o) =>
          o.setName('channel').setDescription('Welcome channel').addChannelTypes(ChannelType.GuildText).setRequired(true)
        )
        .addStringOption((o) =>
          o
            .setName('message')
            .setDescription('Template (supports {user}, {username}, {server}, {memberCount})')
            .setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('timezone')
        .setDescription('Set the server default IANA timezone (e.g. Asia/Kolkata).')
        .addStringOption((o) => o.setName('value').setDescription('IANA timezone').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('categories')
        .setDescription('Set default Discord categories for scrims and tournaments.')
        .addChannelOption((o) =>
          o.setName('scrim_category').setDescription('Scrim category').addChannelTypes(ChannelType.GuildCategory)
        )
        .addChannelOption((o) =>
          o
            .setName('tournament_category')
            .setDescription('Tournament category')
            .addChannelTypes(ChannelType.GuildCategory)
        )
    ),

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    await ctx.client.services.permissions.assertCanPerform(
      {
        guildId,
        userId: interaction.user.id,
        roleIds: getRoles(interaction),
        isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
        discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
      },
      'SERVER_SETUP'
    );

    if (sub === 'welcome') {
      const channel = interaction.options.getChannel('channel', true);
      const message = interaction.options.getString('message', true).trim();

      await ctx.client.services.db.guildSettings.upsert({
        where: { guildId },
        create: { guildId, welcomeChannelId: channel.id, welcomeMessage: message },
        update: { welcomeChannelId: channel.id, welcomeMessage: message },
      });

      await ctx.client.services.audit.log({
        guildId,
        actorId: interaction.user.id,
        action: 'WELCOME_SETTINGS_UPDATED',
        module: 'settings',
        metadata: { channelId: channel.id },
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Welcome Settings Saved',
            `Welcome messages enabled in <#${channel.id}>.\nPreview: ${renderWelcomeMessage(message, {
              userId: interaction.user.id,
              username: interaction.user.username,
              serverName: interaction.guild!.name,
              memberCount: interaction.guild!.memberCount,
            })}`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'timezone') {
      const tz = interaction.options.getString('value', true).trim();
      try {
        Intl.DateTimeFormat(undefined, { timeZone: tz });
      } catch {
        await interaction.reply({
          embeds: [
            EmbedFactory.error('Invalid Timezone', `\`${tz}\` is not a valid IANA timezone (e.g. \`Asia/Kolkata\`).`),
          ],
          ephemeral: true,
        });
        return;
      }

      await ctx.client.services.db.guild.update({
        where: { id: guildId },
        data: { timezone: tz },
      });

      await ctx.client.services.audit.log({
        guildId,
        actorId: interaction.user.id,
        action: 'TIMEZONE_UPDATED',
        module: 'settings',
        metadata: { timezone: tz },
      });

      await interaction.reply({
        embeds: [EmbedFactory.success('Timezone Updated', `Server timezone set to \`${tz}\`.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'categories') {
      const scrimCat = interaction.options.getChannel('scrim_category');
      const tourneyCat = interaction.options.getChannel('tournament_category');

      const updated = await ctx.client.services.db.guildSettings.upsert({
        where: { guildId },
        create: {
          guildId,
          scrimCategoryId: scrimCat?.id,
          tournamentCategoryId: tourneyCat?.id,
        },
        update: {
          ...(scrimCat ? { scrimCategoryId: scrimCat.id } : {}),
          ...(tourneyCat ? { tournamentCategoryId: tourneyCat.id } : {}),
        },
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success('Categories Updated').addFields(
            { name: 'Scrim Category', value: updated.scrimCategoryId ? `<#${updated.scrimCategoryId}>` : '`Not set`', inline: true },
            {
              name: 'Tournament Category',
              value: updated.tournamentCategoryId ? `<#${updated.tournamentCategoryId}>` : '`Not set`',
              inline: true,
            }
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const [guildRow, settings] = await Promise.all([
      ctx.client.services.db.guild.findUnique({ where: { id: guildId } }),
      ctx.client.services.db.guildSettings.findUnique({ where: { guildId } }),
    ]);

    await interaction.reply({
      embeds: [
        EmbedFactory.info(`Server Settings — ${interaction.guild!.name}`).addFields(
          { name: 'Prefix', value: `\`${guildRow?.prefix ?? '!'}\``, inline: true },
          { name: 'Timezone', value: `\`${guildRow?.timezone ?? 'Asia/Kolkata'}\``, inline: true },
          { name: 'AutoMod', value: settings?.automodEnabled ? '`Enabled`' : '`Disabled`', inline: true },
          {
            name: 'Welcome Channel',
            value: settings?.welcomeChannelId ? `<#${settings.welcomeChannelId}>` : '`Not set`',
            inline: true,
          },
          {
            name: 'Scrim Category',
            value: settings?.scrimCategoryId ? `<#${settings.scrimCategoryId}>` : '`Not set`',
            inline: true,
          },
          {
            name: 'Tournament Category',
            value: settings?.tournamentCategoryId ? `<#${settings.tournamentCategoryId}>` : '`Not set`',
            inline: true,
          }
        ),
      ],
      ephemeral: true,
    });
  },
};
