import {
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

async function assertIdpPerm(interaction: ChatInputCommandInteraction, ctx: CommandContext) {
  await ctx.client.services.permissions.assertCanPerform(
    {
      guildId: interaction.guildId!,
      userId: interaction.user.id,
      roleIds: getRoles(interaction),
      isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
      discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
    },
    'IDP_DISPATCH'
  );
}

export const idpCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('idp')
    .setDescription('Secure BGMI Room ID & Password distribution with automatic deletion.')
    .addSubcommand((sub) =>
      sub
        .setName('send')
        .setDescription('Share room credentials to a restricted channel with auto-delete timer.')
        .addChannelOption((o) =>
          o.setName('channel').setDescription('Authorized channel').addChannelTypes(ChannelType.GuildText).setRequired(true)
        )
        .addStringOption((o) => o.setName('room_id').setDescription('BGMI Room ID').setRequired(true))
        .addStringOption((o) => o.setName('password').setDescription('BGMI Room Password').setRequired(true))
        .addIntegerOption((o) =>
          o.setName('ttl_minutes').setDescription('Auto-delete after N minutes (default 30)').setMinValue(1).setMaxValue(1440)
        )
        .addStringOption((o) => o.setName('map').setDescription('Map name (e.g. Erangel)'))
        .addRoleOption((o) => o.setName('ping_role').setDescription('Authorized team role to ping'))
        .addStringOption((o) =>
          o
            .setName('context_type')
            .setDescription('Context type')
            .addChoices(
              { name: 'Scrim', value: 'SCRIM' },
              { name: 'Tournament', value: 'TOURNAMENT' },
              { name: 'Custom', value: 'CUSTOM' }
            )
        )
        .addStringOption((o) => o.setName('context_id').setDescription('Optional Scrim/Tournament ID'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('revoke')
        .setDescription('Immediately delete an active room credential message.')
        .addStringOption((o) => o.setName('dispatch_id').setDescription('IDP Dispatch ID').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub.setName('history').setDescription('View IDP distribution audit log (credentials are never stored).')
    ),

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);
    await assertIdpPerm(interaction, ctx);

    if (sub === 'send') {
      const channel = interaction.options.getChannel('channel', true) as TextChannel;
      const roomId = interaction.options.getString('room_id', true);
      const password = interaction.options.getString('password', true);
      const ttlMinutes = interaction.options.getInteger('ttl_minutes') ?? 30;
      const mapName = interaction.options.getString('map') ?? 'Classic';
      const pingRole = interaction.options.getRole('ping_role');
      const contextType = (interaction.options.getString('context_type') ?? 'CUSTOM') as
        | 'SCRIM'
        | 'TOURNAMENT'
        | 'CUSTOM';
      const contextId = interaction.options.getString('context_id') ?? undefined;

      const expiresAtTs = Math.floor((Date.now() + ttlMinutes * 60_000) / 1000);
      const embed = EmbedFactory.create({
        title: 'Match Room Credentials (IDP)',
        description: `Do not leak these room details outside authorized teams.\nAuto-deletes <t:${expiresAtTs}:R>.`,
        tone: 'brand',
      }).addFields(
        { name: 'Map', value: `\`${mapName}\``, inline: true },
        { name: 'Room ID', value: `\`${roomId}\``, inline: true },
        { name: 'Password', value: `\`${password}\``, inline: true }
      );

      const sent = await channel.send({
        content: pingRole ? `<@&${pingRole.id}>` : undefined,
        embeds: [embed],
      });

      const dispatch = await ctx.client.services.idp.recordDispatch({
        guildId,
        contextType,
        contextId,
        channelId: channel.id,
        messageId: sent.id,
        allowedRoleIds: pingRole ? [pingRole.id] : [],
        dispatchedBy: interaction.user.id,
        ttlMinutes,
      });

      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'IDP Dispatched',
            `Room credentials posted in <#${channel.id}> (Dispatch \`${dispatch.id}\`). Message will auto-delete <t:${expiresAtTs}:R>. Credentials were not logged.`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'revoke') {
      const dispatchId = interaction.options.getString('dispatch_id', true);
      const record = await ctx.client.services.db.idpDispatch.findUnique({ where: { id: dispatchId } });
      if (!record || record.guildId !== guildId) {
        await interaction.reply({
          embeds: [EmbedFactory.error('Not Found', 'IDP dispatch record not found.')],
          ephemeral: true,
        });
        return;
      }

      const ch = await ctx.client.channels.fetch(record.channelId).catch(() => null);
      if (ch?.isTextBased()) {
        const msg = await (ch as TextChannel).messages.fetch(record.messageId).catch(() => null);
        await msg?.delete().catch(() => undefined);
      }

      await ctx.client.services.idp.markDeleted(dispatchId, 'DELETED');
      await interaction.reply({
        embeds: [EmbedFactory.warning('IDP Revoked', `Deleted room credential message for dispatch \`${dispatchId}\`.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'history') {
      const rows = await ctx.client.services.idp.listHistory(guildId, 15);
      const lines =
        rows.length > 0
          ? rows.map(
              (r) =>
                `• \`${r.id}\` — <#${r.channelId}> • \`${r.status}\` • by <@${r.dispatchedBy}> • expires <t:${Math.floor(r.expiresAt.getTime() / 1000)}:R>`
            )
          : ['No IDP distributions recorded yet.'];

      await interaction.reply({
        embeds: [EmbedFactory.info('IDP Distribution Audit Log', lines.join('\n'))],
        ephemeral: true,
      });
    }
  },
};
