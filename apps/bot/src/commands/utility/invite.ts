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
    .setDescription('Find out how to invite INFA QT to your Discord server.'),
  async execute(interaction, ctx) {
    const ownerId = ctx.client.env.OWNER_ID?.trim() || '1313536541225910364';

    const lines = [
      `To invite **INFA QT** to your server, please contact <@${ownerId}> (\`${ownerId}\`).`,
      '',
      'Private access only — invite links are not shared publicly.',
    ];

    const embed = EmbedFactory.info('Invite INFA QT', lines.join('\n'));
    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};
