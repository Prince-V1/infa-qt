import { SlashCommandBuilder } from 'discord.js';
import type { BotCommand } from '../../types/command.js';
import { EmbedFactory } from '../../embeds/EmbedFactory.js';

export const helpCommand: BotCommand = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Browse INFA QT esports commands and modules.')
    .addStringOption((opt) =>
      opt
        .setName('module')
        .setDescription('Filter commands by module')
        .addChoices(
          { name: 'Scrims', value: 'scrims' },
          { name: 'Tournaments', value: 'tournaments' },
          { name: 'Verification & Points', value: 'automation' },
          { name: 'Reports & Server', value: 'server' }
        )
    ),
  async execute(interaction) {
    const moduleChoice = interaction.options.getString('module');

    const sections: Record<string, { title: string; body: string }> = {
      scrims: {
        title: 'Scrims & Ultimate Scrims',
        body: [
          '`/scrims create|manage|delete|reserve` — Scrim lifecycle & slot allocation',
          '`/scrims slotlist|slotinfo|ban|unban|settings|history` — Slotlists, bans & logs',
          '`/uscrims` — Interactive multi-config Ultimate Scrims panels',
        ].join('\n'),
      },
      tournaments: {
        title: 'Tournament Management',
        body: [
          '`/tournament create` — Create a multi-group tournament with custom scoring',
          '`/tournament manage` — Advance status, close registration, or assign groups',
          '`/tournament register` / `/tournament teams`',
          '`/tournament results` / `/tournament standings`',
          '`/tournament settings` / `/tournament delete`',
        ].join('\n'),
      },
      automation: {
        title: 'Automation & Match Ops',
        body: [
          '`/ssverify` — AI-assisted match screenshot verification & review queue',
          '`/ptmaker` — Automated BGMI points table & tie-breaker generator',
          '`/idp` — Secure room ID & password dispatch with auto-delete',
        ].join('\n'),
      },
      server: {
        title: 'Foundation, Reports & Server Management',
        body: [
          '`/setup`, `/ping`, `/stats`, `/invite`, `/serverinfo`, `/botinfo`, `/help`',
          '`/report create|list|view|resolve|stats|history` — Player/team report workflow',
          '`/manageperms`, `/automod`, `/embed`, `/reminder`, `/prefix`, `/logs`, `/server-settings`',
        ].join('\n'),
      },
    };

    const embed = EmbedFactory.info(
      'INFA QT Command Directory',
      'Competitive BGMI esports operations platform.'
    );

    if (moduleChoice && sections[moduleChoice]) {
      embed.addFields({
        name: sections[moduleChoice].title,
        value: sections[moduleChoice].body,
      });
    } else {
      for (const sec of Object.values(sections)) {
        embed.addFields({ name: sec.title, value: sec.body });
      }
    }

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};
