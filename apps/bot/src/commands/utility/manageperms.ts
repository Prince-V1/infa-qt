import { SlashCommandBuilder, type ChatInputCommandInteraction, type GuildMember } from 'discord.js';
import { PERMISSION_ACTIONS, type PermissionAction } from '@infa-qt/shared';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export const managepermsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('manageperms')
    .setDescription('Configure role-based access control overrides for INFA QT commands.')
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Allow or deny a role for a specific permission action.')
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('Permission action')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addRoleOption((o) => o.setName('allow_role').setDescription('Grant this role access'))
        .addRoleOption((o) => o.setName('deny_role').setDescription('Explicitly deny this role'))
        .addBooleanOption((o) =>
          o.setName('require_discord_perms').setDescription('Also require default Discord permissions if role is missing')
        )
    )
    .addSubcommand((sub) => sub.setName('view').setDescription('Inspect configured role overrides.'))
    .addSubcommand((sub) =>
      sub
        .setName('reset')
        .setDescription('Clear custom overrides for an action.')
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('Permission action')
            .setRequired(true)
            .setAutocomplete(true)
        )
    ),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().toUpperCase();
    const matches = PERMISSION_ACTIONS.filter((a) => a.includes(focused)).slice(0, 25);
    await interaction.respond(matches.map((a) => ({ name: a, value: a })));
  },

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

    if (sub === 'set') {
      const action = interaction.options.getString('action', true).toUpperCase() as PermissionAction;
      if (!PERMISSION_ACTIONS.includes(action)) {
        await interaction.reply({
          embeds: [EmbedFactory.error('Invalid Action', `Valid permission actions:\n\`${PERMISSION_ACTIONS.join('`, `')}\``)],
          ephemeral: true,
        });
        return;
      }
      const allowRole = interaction.options.getRole('allow_role');
      const denyRole = interaction.options.getRole('deny_role');
      const reqDiscord = interaction.options.getBoolean('require_discord_perms');

      const existing = await ctx.client.services.db.commandPermission.findUnique({
        where: { guildId_action: { guildId, action } },
      });

      const allowed = new Set(existing?.allowedRoleIds ?? []);
      const denied = new Set(existing?.deniedRoleIds ?? []);
      if (allowRole) {
        allowed.add(allowRole.id);
        denied.delete(allowRole.id);
      }
      if (denyRole) {
        denied.add(denyRole.id);
        allowed.delete(denyRole.id);
      }

      await ctx.client.services.db.commandPermission.upsert({
        where: { guildId_action: { guildId, action } },
        create: {
          guildId,
          action,
          allowedRoleIds: [...allowed],
          deniedRoleIds: [...denied],
          requireDiscordPerms: reqDiscord ?? false,
        },
        update: {
          allowedRoleIds: [...allowed],
          deniedRoleIds: [...denied],
          ...(reqDiscord !== null ? { requireDiscordPerms: reqDiscord } : {}),
        },
      });

      await ctx.client.services.audit.log({
        guildId,
        actorId: interaction.user.id,
        action: 'PERMISSIONS_UPDATED',
        module: 'settings',
        targetId: action,
        metadata: { allowRoleId: allowRole?.id, denyRoleId: denyRole?.id },
      });

      await interaction.reply({
        embeds: [EmbedFactory.success('Permission Override Saved', `Updated RBAC rules for \`${action}\`.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'view') {
      const overrides = await ctx.client.services.db.commandPermission.findMany({ where: { guildId } });
      const lines =
        overrides.length > 0
          ? overrides.map(
              (o) =>
                `• \`${o.action}\` — Allow: ${o.allowedRoleIds.map((r) => `<@&${r}>`).join(', ') || 'None'} | Deny: ${o.deniedRoleIds.map((r) => `<@&${r}>`).join(', ') || 'None'}`
            )
          : ['Using default Discord & Manager Role permissions.'];
      await interaction.reply({
        embeds: [EmbedFactory.info('Command Permission Overrides', lines.join('\n'))],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'reset') {
      const action = interaction.options.getString('action', true);
      await ctx.client.services.db.commandPermission.deleteMany({ where: { guildId, action } });
      await ctx.client.services.audit.log({
        guildId,
        actorId: interaction.user.id,
        action: 'PERMISSIONS_RESET',
        module: 'settings',
        targetId: action,
      });
      await interaction.reply({
        embeds: [EmbedFactory.warning('Override Cleared', `Reset \`${action}\` back to default server permissions.`)],
        ephemeral: true,
      });
    }
  },
};
