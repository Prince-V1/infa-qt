import {
  AttachmentBuilder,
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type TextChannel,
} from 'discord.js';
import type { BotCommand, CommandContext } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';
import { BUILTIN_SCORING_PRESETS } from '@infa-qt/shared';

function getRoles(interaction: ChatInputCommandInteraction): string[] {
  const m = interaction.member;
  if (!m) return [];
  if (Array.isArray(m.roles)) return m.roles;
  return [...(m as GuildMember).roles.cache.keys()];
}

async function assertPtAdmin(interaction: ChatInputCommandInteraction, ctx: CommandContext) {
  await ctx.client.services.permissions.assertCanPerform(
    {
      guildId: interaction.guildId!,
      userId: interaction.user.id,
      roleIds: getRoles(interaction),
      isGuildOwner: interaction.guild?.ownerId === interaction.user.id,
      discordPermissionsBitfield: interaction.memberPermissions?.bitfield,
    },
    'PT_MAKER_MANAGE'
  );
}

function formatPointsTableEmbed(
  title: string,
  rulesName: string,
  finishPt: number,
  entries: Array<{
    rank: number;
    teamName: string;
    matchScores: unknown;
    wwcdCount: number;
    totalPlacementPoints: number;
    totalFinishPoints: number;
    adjustmentPoints: number;
    totalPoints: number;
  }>
) {
  const header = 'RK  TEAM                MP  WWCD  PLAC  FIN   ADJ   TOT';
  const divider = '--------------------------------------------------------';
  const rows = entries.slice(0, 25).map((e) => {
    const mp = Array.isArray(e.matchScores) ? e.matchScores.length : 0;
    return [
      String(e.rank).padStart(2, '0'),
      e.teamName.slice(0, 18).padEnd(18, ' '),
      String(mp).padStart(2, ' '),
      String(e.wwcdCount).padStart(4, ' '),
      String(e.totalPlacementPoints).padStart(4, ' '),
      String(e.totalFinishPoints).padStart(3, ' '),
      String(e.adjustmentPoints).padStart(4, ' '),
      String(e.totalPoints).padStart(5, ' '),
    ].join('  ');
  });

  const body =
    rows.length > 0
      ? `\`\`\`\n${header}\n${divider}\n${rows.join('\n')}\n\`\`\``
      : '*No match scores entered yet.*';

  return EmbedFactory.info(title, body).addFields(
    { name: 'Scoring Rules', value: `${rulesName} (${finishPt} pt/finish)`, inline: true },
    { name: 'Teams', value: String(entries.length), inline: true }
  );
}

export const ptmakerCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('ptmaker')
    .setDescription('Automated BGMI points table generator, tie-breakers, and CSV export.')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a new BGMI points table.')
        .addStringOption((o) => o.setName('title').setDescription('Points table title').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('preset')
            .setDescription('Scoring preset')
            .addChoices(
              { name: 'BGMI Official 10-Point', value: 'bgmi_10pt' },
              { name: 'BGMI Classic 15-Point', value: 'bgmi_15pt' }
            )
        )
        .addStringOption((o) => o.setName('tournament_id').setDescription('Optional linked Tournament ID'))
    )
    .addSubcommand((sub) =>
      sub
        .setName('add_score')
        .setDescription('Record a team match placement & finishes into a points table.')
        .addStringOption((o) => o.setName('table_id').setDescription('Points Table').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('team_name').setDescription('Team name').setRequired(true))
        .addIntegerOption((o) => o.setName('match_number').setDescription('Match number').setRequired(true).setMinValue(1).setMaxValue(50))
        .addIntegerOption((o) => o.setName('placement').setDescription('Placement rank (1-32)').setRequired(true).setMinValue(1).setMaxValue(32))
        .addIntegerOption((o) => o.setName('finishes').setDescription('Finish count').setRequired(true).setMinValue(0).setMaxValue(99))
    )
    .addSubcommand((sub) =>
      sub
        .setName('adjust')
        .setDescription('Apply a manual penalty or bonus point adjustment.')
        .addStringOption((o) => o.setName('table_id').setDescription('Points Table').setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName('team_name').setDescription('Team name').setRequired(true))
        .addNumberOption((o) => o.setName('delta').setDescription('Points delta (e.g. -5 or +2)').setRequired(true).setMinValue(-100).setMaxValue(100))
        .addStringOption((o) => o.setName('reason').setDescription('Audit reason').setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription('View sorted BGMI standings for a points table.')
        .addStringOption((o) => o.setName('table_id').setDescription('Points Table').setRequired(true).setAutocomplete(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('export')
        .setDescription('Export sorted standings as a downloadable CSV file.')
        .addStringOption((o) => o.setName('table_id').setDescription('Points Table').setRequired(true).setAutocomplete(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName('publish')
        .setDescription('Publish the formatted points table embed to a channel.')
        .addStringOption((o) => o.setName('table_id').setDescription('Points Table').setRequired(true).setAutocomplete(true))
        .addChannelOption((o) => o.setName('channel').setDescription('Target channel').addChannelTypes(ChannelType.GuildText).setRequired(true))
    ),

  async autocomplete(interaction, ctx) {
    if (!interaction.guildId) return;
    const focused = interaction.options.getFocused().toLowerCase();
    const tables = await ctx.client.services.db.pointsTable.findMany({
      where: { guildId: interaction.guildId },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    await interaction.respond(
      tables
        .filter((t) => t.title.toLowerCase().includes(focused) || t.id.includes(focused))
        .slice(0, 25)
        .map((t) => ({ name: t.title, value: t.id }))
    );
  },

  async execute(interaction, ctx: CommandContext) {
    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'create') {
      await assertPtAdmin(interaction, ctx);
      const presetKey = interaction.options.getString('preset') ?? 'bgmi_10pt';
      const table = await ctx.client.services.ptmaker.createTable({
        guildId,
        title: interaction.options.getString('title', true),
        createdBy: interaction.user.id,
        tournamentId: interaction.options.getString('tournament_id') ?? undefined,
        presetKey,
      });
      await interaction.reply({
        embeds: [
          EmbedFactory.success('Points Table Created', `**${table.title}** (\`${table.id}\`) ready using **${BUILTIN_SCORING_PRESETS[presetKey]?.name ?? 'Default'}**.`),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'add_score') {
      await assertPtAdmin(interaction, ctx);
      const { table, rules } = await ctx.client.services.ptmaker.recordTeamMatchScore({
        guildId,
        pointsTableId: interaction.options.getString('table_id', true),
        teamName: interaction.options.getString('team_name', true),
        matchNumber: interaction.options.getInteger('match_number', true),
        placement: interaction.options.getInteger('placement', true),
        finishes: interaction.options.getInteger('finishes', true),
        actorId: interaction.user.id,
      });

      await interaction.reply({
        embeds: [
          formatPointsTableEmbed(table.title, rules.name, rules.finishPointValue, table.entries),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'adjust') {
      await assertPtAdmin(interaction, ctx);
      const { table, rules } = await ctx.client.services.ptmaker.adjustTeamPoints({
        guildId,
        pointsTableId: interaction.options.getString('table_id', true),
        teamName: interaction.options.getString('team_name', true),
        deltaPoints: interaction.options.getNumber('delta', true),
        reason: interaction.options.getString('reason', true),
        actorId: interaction.user.id,
      });

      await interaction.reply({
        embeds: [
          formatPointsTableEmbed(table.title, rules.name, rules.finishPointValue, table.entries),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'view') {
      const { table, rules } = await ctx.client.services.ptmaker.getTable(
        guildId,
        interaction.options.getString('table_id', true)
      );
      await interaction.reply({
        embeds: [
          formatPointsTableEmbed(table.title, rules.name, rules.finishPointValue, table.entries),
        ],
      });
      return;
    }

    if (sub === 'export') {
      const tableId = interaction.options.getString('table_id', true);
      const csv = await ctx.client.services.ptmaker.exportCsv(guildId, tableId);
      const file = new AttachmentBuilder(Buffer.from(csv, 'utf8'), {
        name: `infa-qt-standings-${tableId}.csv`,
      });
      await interaction.reply({
        embeds: [EmbedFactory.success('Standings Exported', 'Attached CSV standings export.')],
        files: [file],
        ephemeral: true,
      });
      return;
    }

    if (sub === 'publish') {
      await assertPtAdmin(interaction, ctx);
      const tableId = interaction.options.getString('table_id', true);
      const channel = interaction.options.getChannel('channel', true) as TextChannel;
      const { table, rules } = await ctx.client.services.ptmaker.getTable(guildId, tableId);
      const embed = formatPointsTableEmbed(
        table.title,
        rules.name,
        rules.finishPointValue,
        table.entries
      );
      const msg = await channel.send({ embeds: [embed] });
      await ctx.client.services.db.pointsTable.update({
        where: { id: tableId },
        data: { publishedChannelId: channel.id, publishedMessageId: msg.id },
      });
      await interaction.reply({
        embeds: [EmbedFactory.success('Points Table Published', `Posted standings in <#${channel.id}>.`)],
        ephemeral: true,
      });
    }
  },
};
