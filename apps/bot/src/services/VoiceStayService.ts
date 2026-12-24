import {
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import { ChannelType, PermissionFlagsBits, type Guild, type VoiceBasedChannel } from 'discord.js';
import type { PrismaClient } from '@infa-qt/db';

export class VoiceStayService {
  private readonly desiredChannels = new Map<string, string>(); // guildId -> channelId

  constructor(private readonly db: PrismaClient) {}

  public getActiveChannelId(guildId: string): string | null {
    return this.desiredChannels.get(guildId) ?? null;
  }

  public async joinAndStay(guild: Guild, channel: VoiceBasedChannel): Promise<void> {
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (me && !channel.permissionsFor(me).has(PermissionFlagsBits.Connect)) {
      throw new Error(`Missing "Connect" permission for <#${channel.id}>.`);
    }

    this.desiredChannels.set(guild.id, channel.id);

    const existing = getVoiceConnection(guild.id);
    if (existing) {
      existing.destroy();
    }

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });

    // Auto-reconnect on temporary network disconnects; stay until commanded to leave
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        const stillWanted = this.desiredChannels.get(guild.id);
        if (stillWanted === channel.id) {
          connection.destroy();
          const refreshed =
            guild.channels.cache.get(stillWanted) ??
            (await guild.channels.fetch(stillWanted).catch(() => null));
          if (refreshed && refreshed.isVoiceBased()) {
            setTimeout(() => void this.joinAndStay(guild, refreshed).catch(() => undefined), 2000);
          }
        } else {
          connection.destroy();
        }
      }
    });

    await this.db.guildSettings
      .upsert({
        where: { guildId: guild.id },
        update: { stayVoiceChannelId: channel.id },
        create: { guildId: guild.id, stayVoiceChannelId: channel.id },
      })
      .catch(() => undefined);
  }

  public async leave(guildId: string): Promise<boolean> {
    const had = this.desiredChannels.delete(guildId);
    const conn = getVoiceConnection(guildId);
    if (conn) {
      conn.destroy();
    }
    await this.db.guildSettings
      .updateMany({
        where: { guildId },
        data: { stayVoiceChannelId: null },
      })
      .catch(() => undefined);
    return had || Boolean(conn);
  }

  public async restoreOnStartup(client: import('discord.js').Client): Promise<void> {
    const rows = await this.db.guildSettings
      .findMany({ where: { stayVoiceChannelId: { not: null } }, select: { guildId: true, stayVoiceChannelId: true } })
      .catch(() => []);
    for (const row of rows) {
      if (!row.stayVoiceChannelId) continue;
      const guild = client.guilds.cache.get(row.guildId);
      if (!guild) continue;
      const ch =
        guild.channels.cache.get(row.stayVoiceChannelId) ??
        (await guild.channels.fetch(row.stayVoiceChannelId).catch(() => null));
      if (ch && (ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice)) {
        await this.joinAndStay(guild, ch).catch(() => undefined);
      }
    }
  }
}
