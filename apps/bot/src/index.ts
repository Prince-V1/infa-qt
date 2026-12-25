import { setDefaultResultOrder } from 'node:dns';
import { setDefaultAutoSelectFamily } from 'node:net';

// Prevent Node 20/22 IPv6 Happy Eyeballs stalls on cloud containers (Render/Docker)
setDefaultResultOrder('ipv4first');
setDefaultAutoSelectFamily(false);

import { ensureGuildInitialized, prisma } from '@infa-qt/db';
import { Events, REST, Routes, type Guild } from 'discord.js';
import { loadBotEnv, parseOwnerIds } from './config/env.js';
import { InfaClient } from './client/InfaClient.js';
import { buildAllCommands } from './commands/registry.js';
import { handleInteraction } from './events/interactionCreate.js';
import { handleRegistrationReaction } from './interactions/automationInteractions.js';
import { EmbedFactory } from './embeds/EmbedFactory.js';
import { renderWelcomeMessage } from './commands/utility/serverSettings.js';
import { startBotHealthServer } from './server/healthServer.js';
import { handleAllTCommands, isBotOwnerOrAdminForMentionEveryone } from './services/TModSuite.js';
import { handleTTournamentTextCommand } from './interactions/tourneySetupInteractions.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDatabase(client: InfaClient, maxAttempts = 12): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      client.services.logger.info({ attempt }, 'Database connection verified');
      return;
    } catch (err) {
      const delayMs = Math.min(30_000, 1000 * 2 ** (attempt - 1));
      client.services.logger.warn(
        { err, attempt, maxAttempts, retryInMs: delayMs },
        'Database not reachable yet; retrying...'
      );
      if (attempt === maxAttempts) throw err;
      await sleep(delayMs);
    }
  }
}

async function autoRegisterSlashCommands(client: InfaClient): Promise<void> {
  const commands = buildAllCommands().map((c) => c.data.toJSON());
  const rest = new REST({ version: '10' }).setToken(client.env.DISCORD_TOKEN);
  if (client.env.DISCORD_DEV_GUILD_ID) {
    await rest.put(
      Routes.applicationGuildCommands(client.env.DISCORD_CLIENT_ID, client.env.DISCORD_DEV_GUILD_ID),
      { body: commands }
    );
    client.services.logger.info(
      { guildId: client.env.DISCORD_DEV_GUILD_ID, count: commands.length },
      'Auto-registered guild slash commands'
    );
  } else {
    await rest.put(Routes.applicationCommands(client.env.DISCORD_CLIENT_ID), { body: commands });
    client.services.logger.info({ count: commands.length }, 'Auto-registered global slash commands');
  }
}

async function syncGuildRoles(guild: Guild): Promise<number> {
  const roles = [...guild.roles.cache.values()].filter((r) => r.id !== guild.id);
  for (const role of roles) {
    await prisma.serverRole
      .upsert({
        where: { guildId_roleId: { guildId: guild.id, roleId: role.id } },
        update: { name: role.name, color: role.color, position: role.position },
        create: {
          guildId: guild.id,
          roleId: role.id,
          name: role.name,
          color: role.color,
          position: role.position,
        },
      })
      .catch(() => undefined);
  }
  return roles.length;
}

async function recoverPendingState(client: InfaClient) {
  const [pendingJobs, activeReminders, activeIdps] = await Promise.all([
    client.services.db.scheduledJob.count({ where: { status: 'PENDING' } }),
    client.services.db.reminder.count({ where: { active: true } }),
    client.services.db.idpDispatch.count({ where: { status: 'ACTIVE' } }),
  ]);

  client.services.logger.info(
    { pendingJobs, activeReminders, activeIdps },
    'Startup recovery check completed'
  );
}

async function loginWithRetry(client: InfaClient, maxRetries: number): Promise<void> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await client.login(client.env.DISCORD_TOKEN);
      return;
    } catch (err) {
      const delayMs = Math.min(60_000, 2000 * 2 ** (attempt - 1));
      client.services.logger.error(
        { err, attempt, maxRetries, retryInMs: delayMs },
        'Discord Gateway login failed; retrying with backoff'
      );
      if (attempt === maxRetries) throw err;
      await sleep(delayMs);
    }
  }
}

async function bootstrap() {
  const env = loadBotEnv();
  const ownerIds = parseOwnerIds(env.OWNER_ID, env.BOT_OWNER_IDS);
  const client = new InfaClient(env, prisma, ownerIds);

  client.registerCommands(buildAllCommands());

  // Start health & internal bridge server immediately so cloud hosts detect liveness
  const healthPort = env.BOT_HEALTH_PORT ?? env.PORT ?? 3001;
  const healthServer = startBotHealthServer(client, {
    port: healthPort,
    internalSecret: env.INTERNAL_API_SECRET,
    onSyncRoles: async (guildId: string) => {
      const guild = await client.guilds.fetch(guildId);
      await guild.roles.fetch();
      return syncGuildRoles(guild);
    },
  });

  // Graceful shutdown state to avoid double teardown
  let shuttingDown = false;
  const shutdown = async (signal: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    client.services.logger.info({ signal, exitCode }, 'Shutting down INFA QT bot cleanly...');

    const hardTimeout = setTimeout(() => {
      client.services.logger.error('Shutdown timed out after 10s; forcing exit');
      process.exit(exitCode || 1);
    }, 10_000);
    hardTimeout.unref();

    try {
      client.services.music.destroyAll();
      client.services.scheduler.stop();
      await healthServer.close();
      client.destroy();
      await prisma.$disconnect();
      clearTimeout(hardTimeout);
      process.exit(exitCode);
    } catch (err) {
      client.services.logger.error({ err }, 'Error during graceful shutdown');
      clearTimeout(hardTimeout);
      process.exit(exitCode || 1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT', 0));
  process.on('SIGTERM', () => void shutdown('SIGTERM', 0));

  process.on('unhandledRejection', (reason) => {
    client.services.logger.error({ reason }, 'Unhandled promise rejection (contained)');
  });

  process.on('uncaughtException', (err) => {
    client.services.logger.fatal({ err }, 'Uncaught exception; triggering graceful restart exit');
    void shutdown('uncaughtException', 1);
  });

  // Discord Gateway resilience & automatic reconnect monitoring
  client.on(Events.ShardDisconnect, (event, shardId) => {
    client.services.logger.warn({ shardId, code: event.code }, 'Discord shard disconnected');
  });

  client.on(Events.ShardReconnecting, (shardId) => {
    client.services.logger.info({ shardId }, 'Discord shard reconnecting automatically...');
  });

  client.on(Events.ShardResume, (shardId, replayedEvents) => {
    client.services.logger.info({ shardId, replayedEvents }, 'Discord shard resumed session');
  });

  client.on(Events.ShardError, (err, shardId) => {
    client.services.logger.error({ err, shardId }, 'Discord shard WebSocket error');
  });

  client.on(Events.Invalidated, () => {
    client.services.logger.fatal('Discord Gateway session invalidated; exiting for clean restart');
    void shutdown('SessionInvalidated', 1);
  });

  client.on(Events.Warn, (info) => {
    client.services.logger.warn({ info }, 'Discord client warning');
  });

  client.on(Events.Error, (err) => {
    client.services.logger.error({ err }, 'Discord client error');
  });

  client.once(Events.ClientReady, async (readyClient) => {
    client.services.logger.info(
      {
        tag: readyClient.user.tag,
        guilds: readyClient.guilds.cache.size,
        commands: client.commands.size,
      },
      'INFA QT connected to Discord Gateway'
    );

    if (env.AUTO_REGISTER_COMMANDS) {
      await autoRegisterSlashCommands(client).catch((err) => {
        client.services.logger.error({ err }, 'Auto slash-command registration failed');
      });
    }

    for (const guild of readyClient.guilds.cache.values()) {
      await ensureGuildInitialized(prisma, guild.id, guild.name, guild.ownerId);
      await syncGuildRoles(guild);
    }

    await recoverPendingState(client);
    await client.services.voiceStay.restoreOnStartup(readyClient).catch(() => undefined);
    client.services.scheduler.start();
  });

  client.on(Events.GuildCreate, async (guild) => {
    await ensureGuildInitialized(prisma, guild.id, guild.name, guild.ownerId);
    await syncGuildRoles(guild);
    client.services.logger.info({ guildId: guild.id, name: guild.name }, 'Joined new guild');
  });

  client.on(Events.GuildRoleCreate, async (role) => {
    await syncGuildRoles(role.guild);
    await client.services.serverLogs.logRoleChange('CREATED', role).catch(() => undefined);
  });

  client.on(Events.GuildRoleUpdate, async (oldRole, newRole) => {
    await syncGuildRoles(newRole.guild);
    await client.services.serverLogs.logRoleChange('UPDATED', newRole, oldRole).catch(() => undefined);
  });

  client.on(Events.GuildRoleDelete, async (role) => {
    await prisma.serverRole
      .deleteMany({ where: { guildId: role.guild.id, roleId: role.id } })
      .catch(() => undefined);
    await client.services.serverLogs.logRoleChange('DELETED', role).catch(() => undefined);
  });

  client.on(Events.ChannelCreate, async (channel) => {
    await client.services.serverLogs.logChannelChange('CREATED', channel).catch(() => undefined);
  });

  client.on(Events.ChannelUpdate, async (oldChannel, newChannel) => {
    await client.services.serverLogs.logChannelChange('UPDATED', newChannel, oldChannel).catch(() => undefined);
  });

  client.on(Events.ChannelDelete, async (channel) => {
    await client.services.serverLogs.logChannelChange('DELETED', channel).catch(() => undefined);
  });

  client.on(Events.MessageDelete, async (message) => {
    await client.services.serverLogs.logMessageDelete(message).catch(() => undefined);
  });

  client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
    await client.services.serverLogs.logMessageEdit(oldMessage, newMessage).catch(() => undefined);
  });

  client.on(Events.MessageBulkDelete, async (messages, channel) => {
    if ('guild' in channel && channel.guild) {
      await client.services.serverLogs.logBulkDelete(channel.guild, channel.id, messages.size).catch(() => undefined);
    }
  });

  client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
    await client.services.serverLogs.logVoiceState(oldState, newState).catch(() => undefined);
  });

  client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
    await client.services.serverLogs.logMemberRoleUpdate(oldMember, newMember).catch(() => undefined);
  });

  client.on(Events.GuildMemberRemove, async (member) => {
    await client.services.serverLogs.logMemberLeave(member).catch(() => undefined);
  });

  client.on(Events.GuildBanAdd, async (ban) => {
    await client.services.serverLogs.logBanChange('BANNED', ban).catch(() => undefined);
  });

  client.on(Events.GuildBanRemove, async (ban) => {
    await client.services.serverLogs.logBanChange('UNBANNED', ban).catch(() => undefined);
  });

  client.on(Events.GuildEmojiCreate, async (emoji) => {
    await client.services.serverLogs.logEmojiChange('CREATED', emoji).catch(() => undefined);
  });

  client.on(Events.GuildEmojiDelete, async (emoji) => {
    await client.services.serverLogs.logEmojiChange('DELETED', emoji).catch(() => undefined);
  });

  client.on(Events.GuildEmojiUpdate, async (oldEmoji, newEmoji) => {
    await client.services.serverLogs.logEmojiChange('UPDATED', newEmoji, oldEmoji).catch(() => undefined);
  });

  client.on(Events.GuildDelete, async (guild) => {
    await prisma.guild
      .updateMany({ where: { id: guild.id }, data: { active: false } })
      .catch((err) => client.services.logger.warn({ err, guildId: guild.id }, 'GuildDelete sync failed'));
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    await handleInteraction(interaction, client);
  });

  client.on(Events.MessageReactionAdd, async (reaction, user) => {
    await handleRegistrationReaction(reaction, user, client, 'ADD');
    await client.services.serverLogs.logReaction('ADDED', reaction, user).catch(() => undefined);
  });

  client.on(Events.MessageReactionRemove, async (reaction, user) => {
    await handleRegistrationReaction(reaction, user, client, 'REMOVE');
    await client.services.serverLogs.logReaction('REMOVED', reaction, user).catch(() => undefined);
  });

  client.on(Events.MessageCreate, async (message) => {
    if (message.author.bot || !message.guildId || !message.guild) return;

    // Cache every message immediately so edits/deletes ALWAYS show real content in #message-logs
    client.services.serverLogs.messageCache.set(message);

    // Log sent message (author, channel, content, attachments) to #message-logs
    void client.services.serverLogs.logMessageSent(message).catch(() => undefined);

    // Handle all T-prefix moderation & control commands (Tallow, Tban, Tkick, Trole, Tlock, Tclear, Tjoinvc, etc.)
    const handledT = await handleAllTCommands(message, client).catch(() => false);
    if (handledT) return;

    // Handle TTournament Setup & Tgroups public|private <prefix> (Admin / Bot Owner only)
    const handledTourneyCmd = await handleTTournamentTextCommand(message, client).catch(() => false);
    if (handledTourneyCmd) return;

    // Handle all A-prefix music commands (Aplay, A3d, Alofi, Abassboost, Anightcore, Askip, etc.)
    const handledMusic = await client.services.music.handlePrefixCommand(message, client).catch(() => false);
    if (handledMusic) return;

    // Security check: unauthorized @everyone / @here pings
    if (message.mentions.everyone) {
      const canPing = await isBotOwnerOrAdminForMentionEveryone(message, client);
      if (!canPing) {
        await client.services.serverLogs
          .sendLog(
            message.guild,
            'securityLogChannelId',
            EmbedFactory.error(
              'Unauthorized @everyone / @here Attempt',
              `<@${message.author.id}> tried mentioning everyone in <#${message.channelId}> without \`MENTION_EVERYONE\` permission.`
            )
          )
          .catch(() => undefined);
        await message.delete().catch(() => undefined);
        return;
      }
    }

    // Handle tournament #ss-verify (4 unique SS) & #register-here (Team Name + unique tags)
    const handledTourneyMsg = await client.services.tourneySetup.handleMessage(message).catch(() => false);
    if (handledTourneyMsg) return;

    // Handle 4-screenshot verification channel & confirmed teams ✅ auto-react
    void client.services.ssChannelVerify.handleMessage(message).catch(() => undefined);

    // Auto-react with 👑 when Bot Owner (or custom user) is mentioned
    void client.services.autoReact.handleMessage(message).catch(() => undefined);

    const roleIds = message.member ? [...message.member.roles.cache.keys()] : [];
    const mentionCount =
      message.mentions.users.size + message.mentions.roles.size + (message.mentions.everyone ? 5 : 0);

    const check = await client.services.automod.checkMessage({
      guildId: message.guildId,
      userId: message.author.id,
      content: message.content,
      mentionCount,
      memberRoleIds: roleIds,
    });

    if (check.violated) {
      await message.delete().catch(() => undefined);
      if (check.modLogChannelId) {
        const logCh = await client.channels.fetch(check.modLogChannelId).catch(() => null);
        if (logCh?.isTextBased() && 'send' in logCh) {
          await logCh
            .send({
              content: `[AutoMod] Deleted message by <@${message.author.id}> in <#${message.channelId}>: ${check.reason}`,
            })
            .catch(() => undefined);
        }
      }
    }
  });

  client.on(Events.GuildMemberAdd, async (member) => {
    // Log join + suspicious new-account / bot-add security alerts
    void client.services.serverLogs.logMemberJoin(member).catch(() => undefined);

    const settings = await prisma.guildSettings
      .findUnique({ where: { guildId: member.guild.id } })
      .catch(() => null);
    if (!settings) return;

    if (settings.autoRoleId) {
      await member.roles.add(settings.autoRoleId).catch((err) => {
        client.services.logger.warn(
          { err, guildId: member.guild.id, userId: member.id, roleId: settings.autoRoleId },
          'Auto-role assignment failed'
        );
      });
    }

    if (!settings.welcomeChannelId || !settings.welcomeMessage) return;

    const ch = await client.channels.fetch(settings.welcomeChannelId).catch(() => null);
    if (!ch?.isTextBased() || !('send' in ch)) return;

    const text = renderWelcomeMessage(settings.welcomeMessage, {
      userId: member.id,
      username: member.user.username,
      serverName: member.guild.name,
      memberCount: member.guild.memberCount,
    });
    await ch
      .send({
        embeds: [EmbedFactory.info(`Welcome to ${member.guild.name}`, text)],
      })
      .catch(() => undefined);
  });

  // Wait for PostgreSQL readiness before logging into Discord Gateway
  await waitForDatabase(client);
  await loginWithRetry(client, env.BOT_LOGIN_MAX_RETRIES);
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal bootstrap error:', err);
  process.exit(1);
});
