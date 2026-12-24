import {
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
} from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

export const reminderCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('reminder')
    .setDescription('Schedule persistent one-time or recurring esports reminders.')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a scheduled reminder.')
        .addChannelOption((o) =>
          o.setName('channel').setDescription('Target channel').addChannelTypes(ChannelType.GuildText).setRequired(true)
        )
        .addIntegerOption((o) =>
          o.setName('delay_minutes').setDescription('Minutes until reminder fires').setRequired(true).setMinValue(1).setMaxValue(43200)
        )
        .addStringOption((o) => o.setName('message').setDescription('Reminder message').setRequired(true))
        .addIntegerOption((o) =>
          o.setName('repeat_minutes').setDescription('Optional repeat interval in minutes (min 5)').setMinValue(5).setMaxValue(43200)
        )
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List active reminders in this server.'))
    .addSubcommand((sub) =>
      sub
        .setName('cancel')
        .setDescription('Cancel an active reminder.')
        .addStringOption((o) => o.setName('reminder_id').setDescription('Reminder ID').setRequired(true))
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
      'SCRIM_MANAGE'
    );

    if (sub === 'create') {
      const channel = interaction.options.getChannel('channel', true);
      const reminder = await ctx.client.services.reminders.createReminder({
        guildId,
        channelId: channel.id,
        createdBy: interaction.user.id,
        message: interaction.options.getString('message', true),
        delayMinutes: interaction.options.getInteger('delay_minutes', true),
        intervalMinutes: interaction.options.getInteger('repeat_minutes') ?? undefined,
      });

      const ts = Math.floor(reminder.remindAt.getTime() / 1000);
      await interaction.reply({
        embeds: [
          EmbedFactory.success(
            'Reminder Scheduled',
            `Reminder \`${reminder.id}\` will post in <#${channel.id}> <t:${ts}:R>${reminder.intervalMinutes ? ` (repeats every ${reminder.intervalMinutes}m)` : ''}.`
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'list') {
      const list = await ctx.client.services.reminders.listActive(guildId);
      const lines =
        list.length > 0
          ? list.map(
              (r) =>
                `• \`${r.id}\` — <#${r.channelId}> <t:${Math.floor(r.remindAt.getTime() / 1000)}:R> — ${r.message.slice(0, 60)}`
            )
          : ['No active reminders scheduled.'];
      await interaction.reply({
        embeds: [EmbedFactory.info('Active Reminders', lines.join('\n'))],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'cancel') {
      const id = interaction.options.getString('reminder_id', true);
      await ctx.client.services.reminders.cancelReminder(guildId, id, interaction.user.id);
      await interaction.reply({
        embeds: [EmbedFactory.warning('Reminder Cancelled', `Stopped reminder \`${id}\`.`)],
        ephemeral: true,
      });
    }
  },
};
