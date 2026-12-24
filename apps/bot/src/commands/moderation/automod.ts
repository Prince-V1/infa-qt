import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import { parseAutomodConfig } from '../../services/AutomodService.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export const automodCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('automod')
    .setDescription('Configure INFA QT server auto-moderation and moderation utilities.')
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('Enable or disable automated message moderation.')
        .addBooleanOption((o) => o.setName('enabled').setDescription('True to enable, false to disable').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('config')
        .setDescription('Configure anti-invite, mention limits, blocked words, or exempt roles.')
        .addBooleanOption((o) => o.setName('anti_invite').setDescription('Block unauthorized Discord invite links'))
        .addIntegerOption((o) => o.setName('max_mentions').setDescription('Max mentions per message (0 disables)').setMinValue(0).setMaxValue(50))
        .addStringOption((o) => o.setName('blocked_words').setDescription('Comma-separated blocked words/phrases'))
        .addRoleOption((o) => o.setName('exempt_role').setDescription('Role exempt from automod'))
    )
    .addSubcommand((sub) => sub.setName('status').setDescription('View current AutoMod configuration.'))
    .addSubcommand((sub) =>
      sub
        .setName('purge')
        .setDescription('Bulk delete recent messages in the current channel.')
        .addIntegerOption((o) => o.setName('count').setDescription('Number of messages (1-100)').setRequired(true).setMinValue(1).setMaxValue(100))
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
      'AUTOMOD_MANAGE'
    );

    if (sub === 'toggle') {
      const enabled = interaction.options.getBoolean('enabled', true);
      await ctx.client.services.automod.setEnabled(guildId, enabled, interaction.user.id);
      await interaction.reply({
        embeds: [
          EmbedFactory.success('AutoMod Updated', `AutoMod is now **${enabled ? 'ENABLED' : 'DISABLED'}**.`),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'config') {
      const antiInvite = interaction.options.getBoolean('anti_invite');
      const maxMentions = interaction.options.getInteger('max_mentions');
      const blockedRaw = interaction.options.getString('blocked_words');
      const exemptRole = interaction.options.getRole('exempt_role');

      const existing = await ctx.client.services.db.guildSettings.findUnique({ where: { guildId } });
      const cur = parseAutomodConfig(existing?.automodConfig);
      const exemptRoleIds = new Set(cur.exemptRoleIds);
      if (exemptRole) exemptRoleIds.add(exemptRole.id);

      const { config } = await ctx.client.services.automod.updateConfig(
        guildId,
        {
          ...(antiInvite !== null ? { antiInvite } : {}),
          ...(maxMentions !== null ? { maxMentions } : {}),
          ...(blockedRaw !== null
            ? {
                blockedWords: blockedRaw
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              }
            : {}),
          exemptRoleIds: [...exemptRoleIds],
        },
        interaction.user.id
      );

      await interaction.reply({
        embeds: [
          EmbedFactory.success('AutoMod Configuration Saved').addFields(
            { name: 'Anti-Invite', value: config.antiInvite ? '`On`' : '`Off`', inline: true },
            { name: 'Max Mentions', value: `\`${config.maxMentions}\``, inline: true },
            { name: 'Blocked Words', value: `\`${config.blockedWords.length}\``, inline: true }
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'status') {
      const settings = await ctx.client.services.db.guildSettings.findUnique({ where: { guildId } });
      const cfg = parseAutomodConfig(settings?.automodConfig);
      await interaction.reply({
        embeds: [
          EmbedFactory.info('AutoMod Status').addFields(
            { name: 'State', value: settings?.automodEnabled ? '`ENABLED`' : '`DISABLED`', inline: true },
            { name: 'Anti-Invite', value: cfg.antiInvite ? '`On`' : '`Off`', inline: true },
            { name: 'Max Mentions', value: `\`${cfg.maxMentions}\``, inline: true },
            { name: 'Exempt Roles', value: cfg.exemptRoleIds.length ? cfg.exemptRoleIds.map((r) => `<@&${r}>`).join(', ') : 'None' }
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'purge') {
      const count = interaction.options.getInteger('count', true);
      const ch = interaction.channel as TextChannel | null;
      if (!ch || !('bulkDelete' in ch)) {
        await interaction.reply({
          embeds: [EmbedFactory.error('Unsupported Channel', 'Cannot bulk delete messages in this channel.')],
          ephemeral: true,
        });
        return;
      }
      const deleted = await ch.bulkDelete(count, true);
      await ctx.client.services.audit.log({
        guildId,
        actorId: interaction.user.id,
        action: 'CHANNEL_MESSAGES_PURGED',
        module: 'moderation',
        targetId: ch.id,
        metadata: { count: deleted.size },
      });
      await interaction.reply({
        embeds: [EmbedFactory.success('Messages Purged', `Deleted **${deleted.size}** message(s).`)],
        ephemeral: true,
      });
    }
  },
};
