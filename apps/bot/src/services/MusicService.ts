import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type AudioResource,
  type VoiceConnection,
} from '@discordjs/voice';
import { Quality, SearchType, Ytdl } from '@distube/ytdl-core';
import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type Message,
  type VoiceBasedChannel,
} from 'discord.js';
import type { InfaClient } from '../client/InfaClient.js';
import { EmbedFactory } from '../embeds/EmbedFactory.js';
import {
  AUDIO_FILTER_ARGS,
  AUDIO_FILTER_LABELS,
  formatTrackDuration,
  parseAMusicCommand,
  type AudioFilterMode,
} from './musicParser.js';

const require = createRequire(import.meta.url);
function resolveFfmpegPath(): string {
  try {
    const bin = require('ffmpeg-static') as string | null;
    if (bin) return bin;
  } catch {
    // Fallback to system ffmpeg on PATH
  }
  return 'ffmpeg';
}

export interface MusicTrack {
  title: string;
  url: string;
  author: string;
  durationSec: number;
  thumbnailUrl?: string;
  requestedById: string;
}

interface GuildMusicState {
  guildId: string;
  textChannelId: string;
  voiceChannelId: string;
  player: AudioPlayer;
  queue: MusicTrack[];
  current: MusicTrack | null;
  resource: AudioResource | null;
  ffmpeg: ChildProcessWithoutNullStreams | null;
  sourceStream: NodeJS.ReadableStream | null;
  filter: AudioFilterMode;
  volume: number; // 0..1.5
  trackStartedAtMs: number;
  accumulatedMs: number;
  pausedAtMs: number | null;
  suppressNextIdle: boolean;
}

export class MusicService {
  private readonly ytdl: Ytdl;
  private readonly ffmpegPath: string;
  private readonly states = new Map<string, GuildMusicState>();

  constructor(options?: { ytCookie?: string }) {
    this.ytdl = new Ytdl(
      options?.ytCookie ? { cookie: options.ytCookie } : undefined
    );
    this.ffmpegPath = resolveFfmpegPath();
  }

  public destroyAll(): void {
    for (const guildId of [...this.states.keys()]) {
      this.cleanupPlayback(guildId);
    }
  }

  private getOrCreateState(guild: Guild, voiceChannelId: string, textChannelId: string): GuildMusicState {
    const existing = this.states.get(guild.id);
    if (existing) {
      existing.voiceChannelId = voiceChannelId;
      existing.textChannelId = textChannelId;
      return existing;
    }

    const player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });

    const state: GuildMusicState = {
      guildId: guild.id,
      textChannelId,
      voiceChannelId,
      player,
      queue: [],
      current: null,
      resource: null,
      ffmpeg: null,
      sourceStream: null,
      filter: 'normal',
      volume: 1.0,
      trackStartedAtMs: 0,
      accumulatedMs: 0,
      pausedAtMs: null,
      suppressNextIdle: false,
    };

    player.on(AudioPlayerStatus.Idle, () => {
      if (state.suppressNextIdle) {
        state.suppressNextIdle = false;
        return;
      }
      this.killCurrentProcesses(state);
      state.current = null;
      state.resource = null;
      state.accumulatedMs = 0;
      state.pausedAtMs = null;

      const next = state.queue.shift();
      if (next) {
        void this.playTrack(guild, state, next, 0).catch(async (err) => {
          const ch = guild.channels.cache.get(state.textChannelId);
          if (ch?.isTextBased() && 'send' in ch) {
            await ch
              .send({
                embeds: [
                  EmbedFactory.error(
                    'Playback Error',
                    err instanceof Error ? err.message : 'Could not stream the next track.'
                  ),
                ],
              })
              .catch(() => undefined);
          }
        });
      }
    });

    player.on('error', (err) => {
      // eslint-disable-next-line no-console
      console.warn('[music] AudioPlayer error', err.message);
      this.killCurrentProcesses(state);
    });

    this.states.set(guild.id, state);
    return state;
  }

  private killCurrentProcesses(state: GuildMusicState): void {
    try {
      if (state.sourceStream && 'destroy' in state.sourceStream && typeof state.sourceStream.destroy === 'function') {
        state.sourceStream.destroy();
      }
    } catch {
      // ignore
    }
    state.sourceStream = null;

    if (state.ffmpeg) {
      try {
        state.ffmpeg.kill('SIGKILL');
      } catch {
        // ignore
      }
      state.ffmpeg = null;
    }
  }

  private cleanupPlayback(guildId: string): void {
    const state = this.states.get(guildId);
    if (!state) return;
    state.suppressNextIdle = true;
    state.queue = [];
    state.current = null;
    state.resource = null;
    this.killCurrentProcesses(state);
    state.player.stop(true);
    this.states.delete(guildId);
  }

  private getElapsedMs(state: GuildMusicState): number {
    if (!state.current) return 0;
    if (state.pausedAtMs !== null) return state.accumulatedMs;
    return state.accumulatedMs + Math.max(0, Date.now() - state.trackStartedAtMs);
  }

  private async ensureVoiceConnection(guild: Guild, channel: VoiceBasedChannel, state: GuildMusicState): Promise<VoiceConnection> {
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (me) {
      const perms = channel.permissionsFor(me);
      if (!perms.has(PermissionFlagsBits.Connect) || !perms.has(PermissionFlagsBits.Speak)) {
        throw new Error(`INFA QT needs **"Connect"** and **"Speak"** permissions in <#${channel.id}>.`);
      }
    }

    let connection = getVoiceConnection(guild.id);
    if (!connection || connection.joinConfig.channelId !== channel.id || connection.state.status === VoiceConnectionStatus.Destroyed) {
      connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: false,
      });
    }

    if (connection.state.status !== VoiceConnectionStatus.Ready) {
      await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    }

    connection.subscribe(state.player);
    return connection;
  }

  private async resolveTrack(query: string, requestedById: string): Promise<MusicTrack> {
    const trimmed = query.trim();
    const isUrl = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(trimmed);

    if (isUrl) {
      const info = await this.ytdl.getInfo(trimmed);
      const thumbs = info.videoDetails.thumbnails;
      return {
        title: info.videoDetails.title,
        url: info.videoDetails.url ?? trimmed,
        author: info.videoDetails.author?.name ?? 'YouTube',
        durationSec: Number(info.videoDetails.lengthSeconds ?? 0),
        thumbnailUrl: thumbs?.[thumbs.length - 1]?.url,
        requestedById,
      };
    }

    const results = await this.ytdl.search(trimmed, {
      type: SearchType.Video,
      limit: 1,
    });
    const first = results[0];
    if (!first) {
      throw new Error(`No YouTube results found for **"${trimmed}"**.`);
    }
    return {
      title: first.title,
      url: first.url,
      author: first.author?.name ?? 'YouTube',
      durationSec: first.lengthSeconds ?? 0,
      thumbnailUrl: first.thumbnails?.[first.thumbnails.length - 1]?.url,
      requestedById,
    };
  }

  private async playTrack(
    guild: Guild,
    state: GuildMusicState,
    track: MusicTrack,
    startTimeMs = 0
  ): Promise<void> {
    this.killCurrentProcesses(state);
    state.current = track;
    state.accumulatedMs = startTimeMs;
    state.trackStartedAtMs = Date.now();
    state.pausedAtMs = null;

    const filterArg = AUDIO_FILTER_ARGS[state.filter];
    const sourceStream = this.ytdl.download(track.url, {
      quality: Quality.HighestAudio,
      filter: { hasAudio: true },
      ...(startTimeMs > 1000 ? { startTimeMs } : {}),
    });
    state.sourceStream = sourceStream;

    sourceStream.on('error', (err) => {
      // eslint-disable-next-line no-console
      console.warn('[music] ytdl stream error', err.message);
    });

    const ffmpegArgs = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-vn',
      ...(filterArg ? ['-af', filterArg] : []),
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      'pipe:1',
    ];

    const ffmpeg = spawn(this.ffmpegPath, ffmpegArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
    state.ffmpeg = ffmpeg;

    ffmpeg.stdin.on('error', () => undefined);
    ffmpeg.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) {
        // eslint-disable-next-line no-console
        console.warn('[music:ffmpeg]', msg.slice(0, 200));
      }
    });

    sourceStream.pipe(ffmpeg.stdin);

    const resource = createAudioResource(ffmpeg.stdout, {
      inputType: StreamType.Raw,
      inlineVolume: true,
    });
    resource.volume?.setVolume(state.volume);
    state.resource = resource;

    state.player.play(resource);
    void guild;
  }

  private async switchFilter(
    message: Message,
    guild: Guild,
    state: GuildMusicState | undefined,
    filter: AudioFilterMode
  ): Promise<void> {
    if (!state || !state.current) {
      await message.reply({
        embeds: [
          EmbedFactory.warning(
            'Nothing Playing',
            `Start a song first with \`Aplay <song name>\`, then switch to **${AUDIO_FILTER_LABELS[filter]}**.`
          ),
        ],
      });
      return;
    }

    const memberVc = message.member?.voice.channel;
    if (!memberVc || memberVc.id !== state.voiceChannelId) {
      await message.reply({
        embeds: [EmbedFactory.error('Join Voice Channel', 'Join the same voice channel as the bot to change audio effects.')],
      });
      return;
    }

    const elapsed = Math.min(
      this.getElapsedMs(state),
      Math.max(0, (state.current.durationSec - 2) * 1000)
    );
    state.filter = filter;
    state.suppressNextIdle = true;
    await this.playTrack(guild, state, state.current, elapsed);

    await message.reply({
      embeds: [
        EmbedFactory.success(
          `Audio Mode: ${AUDIO_FILTER_LABELS[filter]}`,
          `Applied **${AUDIO_FILTER_LABELS[filter]}** to **${state.current.title}**!`
        ),
      ],
    });
  }

  public async handlePrefixCommand(message: Message, client: InfaClient): Promise<boolean> {
    if (!message.guild || !message.guildId || message.author.bot) return false;
    const parsed = parseAMusicCommand(message.content);
    if (!parsed) return false;

    const guild = message.guild;
    const existing = this.states.get(guild.id);

    if (parsed.name === 'help') {
      await message.reply({
        embeds: [
          EmbedFactory.info(
            'Music Commands (A Prefix)',
            [
              '`Aplay <song / YouTube URL>` — Play or queue high-quality audio',
              '`A3d` — 3D spatial audio effect',
              '`A8d` — 8D rotating surround effect',
              '`Alofi` — Slowed + reverb Lo-Fi chill mode',
              '`Abassboost` — Deep bass boost',
              '`Anightcore` — Faster pitched Nightcore mode',
              '`Anormal` — Reset back to normal studio audio',
              '`Apause` / `Aresume` — Pause or resume playback',
              '`Askip` — Skip to the next song',
              '`Astop` — Stop playback & clear queue',
              '`Aqueue` / `Anp` — View queue or currently playing',
              '`Avolume <1-150>` — Adjust volume',
              '`Aleave` — Disconnect from voice channel',
            ].join('\n')
          ),
        ],
      });
      return true;
    }

    if (parsed.name === 'play') {
      if (!parsed.query) {
        await message.reply({
          embeds: [EmbedFactory.warning('Missing Song Name', 'Usage: `Aplay <song name or YouTube URL>`')],
        });
        return true;
      }

      const memberVc = message.member?.voice.channel;
      if (!memberVc || (memberVc.type !== ChannelType.GuildVoice && memberVc.type !== ChannelType.GuildStageVoice)) {
        await message.reply({
          embeds: [EmbedFactory.error('Join a Voice Channel', 'Join a voice channel first, then run `Aplay <song name>`.')],
        });
        return true;
      }

      const searchingMsg = await message
        .reply({
          embeds: [EmbedFactory.info('Searching YouTube...', `Looking for **${parsed.query}**`)],
        })
        .catch(() => null);

      try {
        const track = await this.resolveTrack(parsed.query, message.author.id);
        const state = this.getOrCreateState(guild, memberVc.id, message.channelId);
        await this.ensureVoiceConnection(guild, memberVc, state);

        if (state.current) {
          state.queue.push(track);
          const embed = EmbedFactory.success(
            'Added to Queue',
            `**[${track.title}](${track.url})**\nChannel: ${track.author} • Duration: \`${formatTrackDuration(track.durationSec)}\` • Position: \`#${state.queue.length}\``
          );
          if (searchingMsg) await searchingMsg.edit({ embeds: [embed] }).catch(() => undefined);
          else await message.reply({ embeds: [embed] }).catch(() => undefined);
        } else {
          await this.playTrack(guild, state, track, 0);
          const embed = EmbedFactory.success(
            'Now Playing',
            `**[${track.title}](${track.url})**\nChannel: ${track.author} • Duration: \`${formatTrackDuration(track.durationSec)}\` • Effect: \`${AUDIO_FILTER_LABELS[state.filter]}\``
          );
          if (searchingMsg) await searchingMsg.edit({ embeds: [embed] }).catch(() => undefined);
          else await message.reply({ embeds: [embed] }).catch(() => undefined);
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : 'Unable to play that track.';
        const isBotCheck = /sign in|bot|403|forbidden|blocked/i.test(raw);
        const hint = isBotCheck
          ? '\n\n*YouTube temporarily blocked cloud playback from this server IP. Admins can set `YT_COOKIE` on Render to bypass YouTube bot checks.*'
          : '';
        const embed = EmbedFactory.error('Could Not Play Song', `${raw.slice(0, 350)}${hint}`);
        if (searchingMsg) await searchingMsg.edit({ embeds: [embed] }).catch(() => undefined);
        else await message.reply({ embeds: [embed] }).catch(() => undefined);
      }
      return true;
    }

    if (
      parsed.name === '3d' ||
      parsed.name === '8d' ||
      parsed.name === 'lofi' ||
      parsed.name === 'bassboost' ||
      parsed.name === 'nightcore' ||
      parsed.name === 'normal'
    ) {
      await this.switchFilter(message, guild, existing, parsed.name);
      return true;
    }

    if (parsed.name === 'np') {
      if (!existing?.current) {
        await message.reply({ embeds: [EmbedFactory.info('Nothing Playing', 'Use `Aplay <song name>` to start music.')] });
        return true;
      }
      const c = existing.current;
      await message.reply({
        embeds: [
          EmbedFactory.info(
            'Now Playing',
            `**[${c.title}](${c.url})**\nDuration: \`${formatTrackDuration(c.durationSec)}\` • Mode: \`${AUDIO_FILTER_LABELS[existing.filter]}\` • Volume: \`${Math.round(existing.volume * 100)}%\`\nRequested by <@${c.requestedById}>`
          ),
        ],
      });
      return true;
    }

    if (parsed.name === 'queue') {
      if (!existing?.current) {
        await message.reply({ embeds: [EmbedFactory.info('Queue Empty', 'Nothing is playing right now.')] });
        return true;
      }
      const lines = [
        `**Now Playing:** [${existing.current.title}](${existing.current.url}) (\`${formatTrackDuration(existing.current.durationSec)}\`)`,
        '',
        ...(existing.queue.length > 0
          ? existing.queue.slice(0, 10).map(
              (t, i) => `\`${i + 1}.\` **${t.title}** (\`${formatTrackDuration(t.durationSec)}\`)`
            )
          : ['*No upcoming songs in queue.*']),
      ];
      await message.reply({ embeds: [EmbedFactory.info('Music Queue', lines.join('\n'))] });
      return true;
    }

    if (parsed.name === 'pause') {
      if (!existing?.current) {
        await message.reply({ embeds: [EmbedFactory.warning('Nothing Playing', 'No active track to pause.')] });
        return true;
      }
      if (existing.pausedAtMs === null) {
        existing.accumulatedMs = this.getElapsedMs(existing);
        existing.pausedAtMs = Date.now();
        existing.player.pause();
      }
      await message.react('⏸️').catch(() => undefined);
      return true;
    }

    if (parsed.name === 'resume') {
      if (!existing?.current) {
        await message.reply({ embeds: [EmbedFactory.warning('Nothing Playing', 'No paused track to resume.')] });
        return true;
      }
      if (existing.pausedAtMs !== null) {
        existing.trackStartedAtMs = Date.now();
        existing.pausedAtMs = null;
        existing.player.unpause();
      }
      await message.react('▶️').catch(() => undefined);
      return true;
    }

    if (parsed.name === 'skip') {
      if (!existing?.current) {
        await message.reply({ embeds: [EmbedFactory.warning('Nothing Playing', 'No track to skip.')] });
        return true;
      }
      const next = existing.queue[0];
      existing.player.stop(true);
      await message.reply({
        embeds: [
          EmbedFactory.success(
            'Skipped Track',
            next ? `Up next: **${next.title}**` : 'Queue is now empty.'
          ),
        ],
      });
      return true;
    }

    if (parsed.name === 'stop') {
      if (existing) {
        existing.suppressNextIdle = true;
        existing.queue = [];
        existing.current = null;
        this.killCurrentProcesses(existing);
        existing.player.stop(true);
      }
      await message.reply({ embeds: [EmbedFactory.info('Playback Stopped', 'Music stopped and queue cleared.')] });
      return true;
    }

    if (parsed.name === 'volume') {
      if (!existing) {
        await message.reply({ embeds: [EmbedFactory.warning('Nothing Playing', 'Start a song first.')] });
        return true;
      }
      if (parsed.level === null) {
        await message.reply({
          embeds: [EmbedFactory.info('Current Volume', `Volume is \`${Math.round(existing.volume * 100)}%\`.`)],
        });
        return true;
      }
      if (parsed.level < 1 || parsed.level > 150) {
        await message.reply({
          embeds: [EmbedFactory.error('Invalid Volume', 'Use a number between `1` and `150` (e.g., `Avolume 80`).')],
        });
        return true;
      }
      existing.volume = parsed.level / 100;
      existing.resource?.volume?.setVolume(existing.volume);
      await message.reply({
        embeds: [EmbedFactory.success('Volume Updated', `Set volume to \`${parsed.level}%\`.`)],
      });
      return true;
    }

    if (parsed.name === 'leave') {
      this.cleanupPlayback(guild.id);
      const stayed = client.services.voiceStay.getActiveChannelId(guild.id);
      if (stayed) {
        await client.services.voiceStay.leave(guild.id).catch(() => undefined);
      } else {
        getVoiceConnection(guild.id)?.destroy();
      }
      await message.reply({ embeds: [EmbedFactory.info('Left Voice Channel', 'Disconnected and cleared queue.')] });
      return true;
    }

    return false;
  }
}
