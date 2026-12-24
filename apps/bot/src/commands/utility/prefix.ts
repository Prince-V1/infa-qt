import { SlashCommandBuilder, type ChatInputCommandInteraction, type GuildMember } from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export const prefixCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('prefix')
    .setDescription('View or update the server text command prefix.')
    .addSubcommand((sub) => sub.setName('view').setDescription('Show current prefix.'))
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Set a new prefix (1-5 characters).')
        .addStringOption((o) =>
          o.setName('value').setDescription('New prefix, e.g. ! or ?').setRequired(true).setMinLength(1).setMaxLength(5)
        )
    ),

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'view') {
      const g = await ctx.client.services.db.guild.findUnique({ where: { id: guildId } });
      await interaction.reply({
        embeds: [EmbedFactory.info('Server Prefix', `Current prefix is \`${g?.prefix ?? '!'}\` (Slash commands always use \`/\`).`)],
        ephemeral: true,
      });
      return;
    }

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

    const newPrefix = interaction.options.getString('value', true).trim();
    await ctx.client.services.db.guild.update({
      where: { id: guildId },
      data: { prefix: newPrefix },
    });

    await ctx.client.services.audit.log({
      guildId,
      actorId: interaction.user.id,
      action: 'PREFIX_UPDATED',
      module: 'settings',
      metadata: { prefix: newPrefix },
    });

    await interaction.reply({
      embeds: [EmbedFactory.success('Prefix Updated', `Server prefix set to \`${newPrefix}\`.`)],
      ephemeral: true,
    });
  },
};
