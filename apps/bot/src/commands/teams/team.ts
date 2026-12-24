import { SlashCommandBuilder, type ChatInputCommandInteraction, type GuildMember } from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export const teamCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('team')
    .setDescription('BGMI esports team profiles, verification, and server leaderboards.')
    .addSubcommand((sub) =>
      sub
        .setName('register')
        .setDescription('Create or update your BGMI team profile and roster.')
        .addStringOption((o) => o.setName('name').setDescription('Team name').setRequired(true))
        .addStringOption((o) => o.setName('roster').setDescription('Comma-separated IGNs (IGL first)').setRequired(true))
        .addStringOption((o) => o.setName('tag').setDescription('Short team tag (e.g. SOUL)'))
        .addStringOption((o) => o.setName('contact').setDescription('Optional manager/IGL contact'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('profile')
        .setDescription('View a BGMI team profile, roster, and stats.')
        .addStringOption((o) => o.setName('name').setDescription('Team name or ID').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('verify')
        .setDescription('Verify an esports team in this server (Staff only).')
        .addStringOption((o) => o.setName('name').setDescription('Team name or ID').setRequired(true))
        .addBooleanOption((o) => o.setName('verified').setDescription('Verification status (default true)'))
    )
    .addSubcommand((sub) =>
      sub.setName('leaderboard').setDescription('View top ranked BGMI teams in this server.')
    ),

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'register') {
      const roster = interaction.options
        .getString('roster', true)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const team = await ctx.client.services.profiles.upsertTeam({
        guildId,
        name: interaction.options.getString('name', true),
        tag: interaction.options.getString('tag') ?? undefined,
        iglUserId: interaction.user.id,
        contactInfo: interaction.options.getString('contact') ?? undefined,
        rosterIgns: roster,
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Team Profile Saved',
            `**${team.name}**${team.tag ? ` [${team.tag}]` : ''} registered with ${team.roster.length} roster member(s).`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'profile') {
      const team = await ctx.client.services.profiles.getTeam(
        guildId,
        interaction.options.getString('name', true)
      );
      const rosterLines =
        team.roster.length > 0
          ? team.roster.map((m) => `• **${m.ign}** (\`${m.role}\`)`).join('\n')
          : 'No roster members added.';

      await interaction.reply({
        embeds: [
          EmbedFactory.info(
            `${team.name}${team.tag ? ` [${team.tag}]` : ''}`,
            `Status: ${team.verified ? '`VERIFIED`' : '`UNVERIFIED`'}`
          ).addFields(
            { name: 'IGL', value: `<@${team.iglUserId}>`, inline: true },
            { name: 'Matches', value: `\`${team.matchesPlayed}\``, inline: true },
            { name: 'Total Points', value: `\`${team.totalPoints}\` (${team.wwcdCount} WWCD)`, inline: true },
            { name: 'Roster', value: rosterLines, inline: false }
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

      const verified = interaction.options.getBoolean('verified') ?? true;
      const updated = await ctx.client.services.profiles.verifyTeam(
        guildId,
        interaction.options.getString('name', true),
        interaction.user.id,
        verified
      );
      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Team Verification Updated',
            `**${updated.name}** is now \`${updated.verified ? 'VERIFIED' : 'UNVERIFIED'}\`.`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'leaderboard') {
      const teams = await ctx.client.services.profiles.getTeamLeaderboard(guildId, 10);
      const body =
        teams.length > 0
          ? teams
              .map(
                (t, i) =>
                  `${String(i + 1).padStart(2, '0')}. **${t.name}** ${t.verified ? '[V]' : ''} — **${t.totalPoints}** pts • ${t.wwcdCount} WWCD • ${t.totalFinishes} finishes`
              )
              .join('\n')
          : 'No team profiles recorded yet.';

      await interaction.reply({
        embeds: [EmbedFactory.info(`Team Leaderboard — ${interaction.guild!.name}`, body)],
      });
    }
  },
};
