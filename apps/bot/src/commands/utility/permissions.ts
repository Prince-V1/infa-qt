import { SlashCommandBuilder } from 'discord.js';
import { PERMISSION_ACTIONS, ROLE_TEMPLATES, type PermissionAction } from '@infa-qt/shared';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const permissionsCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('permissions')
    .setDescription('Configure role-based bot permissions (RBAC)')
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('List all configured role permissions')
    )
    .addSubcommand((sub) =>
      sub
        .setName('grant')
        .setDescription('Grant a bot permission to a Discord role')
        .addRoleOption((o) => o.setName('role').setDescription('Target Discord role').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('permission')
            .setDescription('Permission key (e.g. SCRIM_MANAGE, SLOT_MANAGE, SS_VERIFY_REVIEW)')
            .setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('revoke')
        .setDescription('Revoke a bot permission from a Discord role')
        .addRoleOption((o) => o.setName('role').setDescription('Target Discord role').setRequired(true))
        .addStringOption((o) => o.setName('permission').setDescription('Permission key').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('template')
        .setDescription('Apply a role permission template')
        .addRoleOption((o) => o.setName('role').setDescription('Target Discord role').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('template')
            .setDescription('Template preset')
            .setRequired(true)
            .addChoices(
              { name: 'Tournament Manager', value: 'TOURNAMENT_MANAGER' },
              { name: 'Scrim Manager', value: 'SCRIM_MANAGER' },
              { name: 'Slot Manager', value: 'SLOT_MANAGER' },
              { name: 'Moderator', value: 'MODERATOR' },
              { name: 'Verification Manager', value: 'VERIFICATION_MANAGER' },
              { name: 'Member', value: 'MEMBER' }
            )
        )
    ),
  requiredAction: 'PERMISSIONS_MANAGE',

  async execute(interaction, { client }) {
    if (!interaction.guildId) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'list') {
      const { rolePermissions } = await client.services.permissions.listRolePermissions(interaction.guildId);
      const entries = Object.entries(rolePermissions);
      const desc =
        entries.length === 0
          ? 'No custom role permissions configured yet. Use `/permissions template` or `/permissions grant`.'
          : entries.map(([roleId, perms]) => `<@&${roleId}> (\`${roleId}\`): ${perms.join(', ')}`).join('\n\n');
      await interaction.reply({ embeds: [EmbedFactory.info('Server Role Permissions', desc.slice(0, 3900))], ephemeral: true });
      return;
    }

    const role = interaction.options.getRole('role', true);

    if (sub === 'template') {
      const tplKey = interaction.options.getString('template', true);
      const applied = await client.services.permissions.applyRoleTemplate(
        interaction.guildId,
        role.id,
        tplKey,
        interaction.user.id
      );
      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Template Applied',
            `Applied **${ROLE_TEMPLATES[tplKey]?.label ?? tplKey}** to <@&${role.id}>:\n\`${applied.join('`, `')}\``
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const perm = interaction.options.getString('permission', true).toUpperCase() as PermissionAction;
    if (!PERMISSION_ACTIONS.includes(perm)) {
      await interaction.reply({
        embeds: [EmbedFactory.error('Invalid Permission', `Valid keys:\n\`${PERMISSION_ACTIONS.join('`, `')}\``)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'grant') {
      await client.services.db.rolePermission.upsert({
        where: { guildId_roleId_permission: { guildId: interaction.guildId, roleId: role.id, permission: perm } },
        update: { grantedBy: interaction.user.id },
        create: { guildId: interaction.guildId, roleId: role.id, permission: perm, grantedBy: interaction.user.id },
      });
      await interaction.reply({
        embeds: [EmbedFactory.success('Permission Granted', `Granted \`${perm}\` to <@&${role.id}>.`)],
        ephemeral: true,
      });
      return;
    }

    await client.services.db.rolePermission.deleteMany({
      where: { guildId: interaction.guildId, roleId: role.id, permission: perm },
    });
    await interaction.reply({
      embeds: [EmbedFactory.success('Permission Revoked', `Revoked \`${perm}\` from <@&${role.id}>.`)],
      ephemeral: true,
    });
  },
};
