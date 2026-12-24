import { SlashCommandBuilder, type ChatInputCommandInteraction, type GuildMember } from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export const playerCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('player')
    .setDescription('BGMI player profiles, verification, and server leaderboards.')
    .addSubcommand((sub) =>
      sub
        .setName('register')
        .setDescription('Create or update your BGMI player profile.')
        .addStringOption((o) => o.setName('ign').setDescription('Your BGMI in-game name').setRequired(true))
        .addStringOption((o) => o.setName('bgmi_id').setDescription('Optional BGMI Character ID'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('profile')
        .setDescription('View a BGMI player profile and stats.')
        .addUserOption((o) => o.setName('user').setDescription('Discord user (defaults to you)'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('verify')
        .setDescription('Verify a player profile in this server (Staff only).')
        .addUserOption((o) => o.setName('user').setDescription('Target player').setRequired(true))
        .addBooleanOption((o) => o.setName('verified').setDescription('Verification status (default true)'))
    )
    .addSubcommand((sub) =>
      sub.setName('leaderboard').setDescription('View top BGMI players in this server.')
    ),

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'register') {
      const profile = await ctx.client.services.profiles.upsertPlayerProfile({
        guildId,
        userId: interaction.user.id,
        username: interaction.user.username,
        ign: interaction.options.getString('ign', true),
        inGameId: interaction.options.getString('bgmi_id') ?? undefined,
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Player Profile Saved',
            `IGN: **${profile.ign}**${profile.inGameId ? ` (ID: \`${profile.inGameId}\`)` : ''}`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'profile') {
      const targetUser = interaction.options.getUser('user') ?? interaction.user;
      const p = await ctx.client.services.profiles.getPlayerProfile(guildId, targetUser.id);
      await interaction.reply({
        embeds: [
          EmbedFactory.info(
            `Player Profile — ${p.ign}`,
            `<@${p.userId}> • ${p.verified ? '`VERIFIED`' : '`UNVERIFIED`'}`
          ).addFields(
            { name: 'BGMI ID', value: `\`${p.inGameId ?? 'Not set'}\``, inline: true },
            { name: 'Matches', value: `\`${p.matchesPlayed}\``, inline: true },
            { name: 'Finishes', value: `\`${p.totalFinishes}\``, inline: true },
            { name: 'WWCDs', value: `\`${p.wwcdCount}\``, inline: true },
            { name: 'Total Points', value: `\`${p.totalPoints}\``, inline: true }
          ),
        ],
      });
      return;
    }

    if (sub === 'verify') {
      await ctx.client.services.permissions.assertCanPerform(
        {
          guildId,
          userId: interaction.user.id,
          roleIds: getRoles(interaction),
          isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
          discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
        },
        'SCRIM_MANAGE'
      );

      const targetUser = interaction.options.getUser('user', true);
      const verified = interaction.options.getBoolean('verified') ?? true;
      const updated = await ctx.client.services.profiles.verifyPlayer(
        guildId,
        targetUser.id,
        interaction.user.id,
        verified
      );

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Player Verification Updated',
            `<@${targetUser.id}> (**${updated.ign}**) is now \`${updated.verified ? 'VERIFIED' : 'UNVERIFIED'}\`.`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'leaderboard') {
      const players = await ctx.client.services.profiles.getPlayerLeaderboard(guildId, 10);
      const body =
        players.length > 0
          ? players
              .map(
                (p, i) =>
                  `${String(i + 1).padStart(2, '0')}. **${p.ign}** (<@${p.userId}>) — **${p.totalPoints}** pts • ${p.totalFinishes} finishes`
              )
              .join('\n')
          : 'No player profiles recorded yet.';

      await interaction.reply({
        embeds: [EmbedFactory.info(`Player Leaderboard — ${interaction.guild!.name}`, body)],
      });
    }
  },
};
