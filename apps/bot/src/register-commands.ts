import { REST, Routes } from 'discord.js';
import { createLogger } from '@infa-qt/shared';
import { loadBotEnv } from './config/env.js';
import { buildAllCommands } from './commands/registry.js';

const logger = createLogger('command-registrar');

async function main() {
  const env = loadBotEnv();
  const commands = buildAllCommands().map((c) => c.data.toJSON());

  const rest = new REST({ version: '10' }).setToken(env.DISCORD_TOKEN);

  if (env.DISCORD_DEV_GUILD_ID) {
    logger.info(
      { guildId: env.DISCORD_DEV_GUILD_ID, count: commands.length },
      'Registering guild slash commands'
    );
    await rest.put(
      Routes.applicationGuildCommands(env.DISCORD_CLIENT_ID, env.DISCORD_DEV_GUILD_ID),
      { body: commands }
    );
  } else {
    logger.info({ count: commands.length }, 'Registering global slash commands');
    await rest.put(Routes.applicationCommands(env.DISCORD_CLIENT_ID), { body: commands });
  }

  logger.info('Slash commands registered successfully.');
}

main().catch((err) => {
  logger.error({ err }, 'Failed to register slash commands');
  process.exitCode = 1;
});
