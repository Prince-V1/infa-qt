import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const configCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('View or update INFA QT server configuration')
    .addStringOption((o) => o.setName('welcome_message').setDescription('Welcome message template ({user}, {server})'))
    .addStringOption((o) => o.setName('timezone').setDescription('Server timezone (e.g. Asia/Kolkata)')),
  requiredAction: 'SERVER_SETUP',

  async execute(interaction, { client }) {
    if (!interaction.guildId) return;
    const welcome = interaction.options.getString('welcome_message');
    const timezone = interaction.options.getString('timezone');

    if (welcome) {
      await client.services.db.guildSettings.upsert({
        where: { guildId: interaction.guildId },
        update: { welcomeMessage: welcome },
        create: { guildId: interaction.guildId, welcomeMessage: welcome },
      });
    }
    if (timezone) {
      await client.services.db.guild.update({ where: { id: interaction.guildId }, data: { timezone } });
    }

    const [guild, settings] = await Promise.all([
      client.services.db.guild.findUnique({ where: { id: interaction.guildId } }),
      client.services.db.guildSettings.findUnique({ where: { guildId: interaction.guildId } }),
    ]);

    const embed = EmbedFactory.info('Server Configuration').addFields(
      { name: 'Timezone', value: guild?.timezone ?? 'Asia/Kolkata', inline: true },
      { name: 'Auto-Role', value: settings?.autoRoleId ? `<@&${settings.autoRoleId}>` : 'Not set', inline: true },
      { name: 'Announcements', value: settings?.announcementChannelId ? `<#${settings.announcementChannelId}>` : 'Not set', inline: true },
      { name: 'Verification', value: settings?.verificationChannelId ? `<#${settings.verificationChannelId}>` : 'Not set', inline: true },
      { name: 'Welcome Channel', value: settings?.welcomeChannelId ? `<#${settings.welcomeChannelId}>` : 'Not set', inline: true },
      { name: 'Admin Roles', value: settings?.adminRoleIds.length ? settings.adminRoleIds.map((r) => `<@&${r}>`).join(', ') : 'None', inline: false }
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const setRoleCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('setrole')
    .setDescription('Configure INFA QT server roles')
    .addStringOption((o) =>
      o
        .setName('type')
        .setDescription('Role type')
        .setRequired(true)
        .addChoices(
          { name: 'Auto-Role (on member join)', value: 'autorole' },
          { name: 'Admin Role', value: 'admin' },
          { name: 'Manager Role', value: 'manager' },
          { name: 'Moderator Role', value: 'moderator' }
        )
    )
    .addRoleOption((o) => o.setName('role').setDescription('Discord role').setRequired(true)),
  requiredAction: 'SERVER_SETUP',

  async execute(interaction, { client }) {
    if (!interaction.guildId) return;
    const type = interaction.options.getString('type', true);
    const role = interaction.options.getRole('role', true);
    const current = await client.services.db.guildSettings.findUnique({ where: { guildId: interaction.guildId } });

    if (type === 'autorole') {
      await client.services.db.guildSettings.upsert({
        where: { guildId: interaction.guildId },
        update: { autoRoleId: role.id },
        create: { guildId: interaction.guildId, autoRoleId: role.id },
      });
    } else if (type === 'admin') {
      const next = Array.from(new Set([...(current?.adminRoleIds ?? []), role.id]));
      await client.services.db.guildSettings.upsert({
        where: { guildId: interaction.guildId },
        update: { adminRoleIds: next },
        create: { guildId: interaction.guildId, adminRoleIds: next },
      });
    } else if (type === 'manager') {
      const next = Array.from(new Set([...(current?.managerRoleIds ?? []), role.id]));
      await client.services.db.guildSettings.upsert({
        where: { guildId: interaction.guildId },
        update: { managerRoleIds: next },
        create: { guildId: interaction.guildId, managerRoleIds: next },
      });
    } else {
      const next = Array.from(new Set([...(current?.moderatorRoleIds ?? []), role.id]));
      await client.services.db.guildSettings.upsert({
        where: { guildId: interaction.guildId },
        update: { moderatorRoleIds: next },
        create: { guildId: interaction.guildId, moderatorRoleIds: next },
      });
    }

    await interaction.reply({
      embeds: [EmbedFactory.success('Role Updated', `Configured <@&${role.id}> as **${type}**.`)],
      ephemeral: true,
    });
  },
};

export const setChannelCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('setchannel')
    .setDescription('Configure INFA QT server channels')
    .addStringOption((o) =>
      o
        .setName('type')
        .setDescription('Channel type')
        .setRequired(true)
        .addChoices(
          { name: 'Announcements', value: 'announcement' },
          { name: 'Verification', value: 'verification' },
          { name: 'Welcome', value: 'welcome' },
          { name: 'Mod Logs', value: 'modlog' },
          { name: 'Scrim Logs', value: 'scrimlog' },
          { name: 'IDP Logs', value: 'idplog' },
          { name: 'Reports', value: 'report' }
        )
    )
    .addChannelOption((o) => o.setName('channel').setDescription('Target channel').setRequired(true)),
  requiredAction: 'SERVER_SETUP',

  async execute(interaction, { client }) {
    if (!interaction.guildId) return;
    const type = interaction.options.getString('type', true);
    const channel = interaction.options.getChannel('channel', true);
    const fieldMap: Record<string, string> = {
      announcement: 'announcementChannelId',
      verification: 'verificationChannelId',
      welcome: 'welcomeChannelId',
      modlog: 'modLogChannelId',
      scrimlog: 'scrimLogChannelId',
      idplog: 'idpLogChannelId',
      report: 'reportChannelId',
    };
    const field = fieldMap[type]!;
    await client.services.db.guildSettings.upsert({
      where: { guildId: interaction.guildId },
      update: { [field]: channel.id },
      create: { guildId: interaction.guildId, [field]: channel.id },
    });
    await interaction.reply({
      embeds: [EmbedFactory.success('Channel Updated', `Set **${type}** channel to <#${channel.id}>.`)],
      ephemeral: true,
    });
  },
};

export const profileCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription('View your or another player BGMI esports profile')
    .addUserOption((o) => o.setName('user').setDescription('Target Discord user')),

  async execute(interaction, { client }) {
    if (!interaction.guildId) return;
    const target = interaction.options.getUser('user') ?? interaction.user;
    const profile = await client.services.db.playerProfile.findUnique({
      where: { guildId_userId: { guildId: interaction.guildId, userId: target.id } },
    });

    if (!profile) {
      await interaction.reply({
        embeds: [EmbedFactory.info('Player Profile', `<@${target.id}> has not created a BGMI profile yet. Use \`/player set\` to register.`)],
        ephemeral: true,
      });
      return;
    }

    const embed = EmbedFactory.info(`${profile.ign} — Player Profile`).addFields(
      { name: 'Discord', value: `<@${target.id}>`, inline: true },
      { name: 'BGMI UID', value: profile.inGameId ?? 'Not set', inline: true },
      { name: 'Verified', value: profile.verified ? 'Yes' : 'No', inline: true },
      { name: 'Matches', value: String(profile.matchesPlayed), inline: true },
      { name: 'Finishes', value: String(profile.totalFinishes), inline: true },
      { name: 'Total Points', value: String(profile.totalPoints), inline: true }
    );
    await interaction.reply({ embeds: [embed] });
  },
};
