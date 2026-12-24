import { OAuth2Scopes, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export function buildBotInviteUrl(clientId: string): string {
  const permissions =
    PermissionFlagsBits.ManageGuild |
    PermissionFlagsBits.ManageRoles |
    PermissionFlagsBits.ManageChannels |
    PermissionFlagsBits.ManageMessages |
    PermissionFlagsBits.SendMessages |
    PermissionFlagsBits.EmbedLinks |
    PermissionFlagsBits.AttachFiles |
    PermissionFlagsBits.ReadMessageHistory |
    PermissionFlagsBits.AddReactions |
    PermissionFlagsBits.UseExternalEmojis;

  const params = new URLSearchParams({
    client_id: clientId,
    permissions: permissions.toString(),
    scope: `${OAuth2Scopes.Bot} ${OAuth2Scopes.ApplicationsCommands}`,
  });

  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

export const inviteCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('invite')
    .setDescription('Get the official INFA QT invite link for your BGMI esports server.'),
  async execute(interaction, ctx) {
    const inviteUrl = buildBotInviteUrl(ctx.client.env.DISCORD_CLIENT_ID);
    const dashboardUrl = ctx.client.env.NEXT_PUBLIC_APP_URL;

    const lines = [
      `**Add INFA QT to your Discord server:**\n[Invite INFA QT Bot](${inviteUrl})`,
      '',
      'All scrims, tournaments, OCR screenshot verification, points tables, IDP, and dashboard features are **100% free** with zero paywalls.',
    ];

    if (dashboardUrl) {
      lines.push(`\n**Web Dashboard:** ${dashboardUrl}`);
    }

    const embed = EmbedFactory.info('Invite INFA QT', lines.join('\n'));
    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};
