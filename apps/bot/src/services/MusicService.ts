import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  generateDependencyReport,
  getVoiceConnection,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type AudioResource,
  type VoiceConnection,
} from '@discordjs/voice';
import { chooseFormat, Quality, SearchType, Ytdl } from '@distube/ytdl-core';
import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type Message,
  type TextBasedChannel,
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

interface YtSearchResult {
  videos?: Array<{
    title: string;
    url: string;
    author?: { name?: string };
    seconds?: number;
    thumbnail?: string;
  }>;
}
const ytSearchFn = require('yt-search') as (query: string) => Promise<YtSearchResult>;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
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
  lastError: string | null;
}

export class MusicService {
  private readonly ytdl: Ytdl;
  private readonly ffmpegPath: string;
  private readonly states = new Map<string, GuildMusicState>();
  private lastGlobalError: string | null = null;

  constructor(options?: { ytCookie?: string }) {
    this.ytdl = new Ytdl({
      timeoutMs: 12_000,
      ...(options?.ytCookie ? { cookie: options.ytCookie } : {}),
    });
    this.ffmpegPath = resolveFfmpegPath();
  }

  public destroyAll(): void {
    for (const guildId of [...this.states.keys()]) {
      this.cleanupPlayback(guildId);
    }
  }

  private async notifyChannel(guild: Guild, channelId: string, title: string, desc: string): Promise<void> {
    const ch = guild.channels.cache.get(channelId) as TextBasedChannel | undefined;
    if (ch?.isTextBased() && 'send' in ch) {
      await ch.send({ embeds: [EmbedFactory.error(title, desc)] }).catch(() => undefined);
    }
  }

  private formatAudioError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    const isBotCheck = /sign in|bot|403|forbidden|blocked|login/i.test(raw);
    if (isBotCheck) {
      return `${raw.slice(0, 260)}\n\n*YouTube blocked playback from this cloud server IP. Set \`YT_COOKIE\` on Render to fix YouTube bot checks.*`;
    }
    return raw.slice(0, 320);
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
      lastError: null,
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
          state.lastError = err instanceof Error ? err.message : String(err);
          this.lastGlobalError = state.lastError;
          await this.notifyChannel(guild, state.textChannelId, 'Playback Error', this.formatAudioError(err));
        });
      }
    });

    player.on('error', (err) => {
      state.lastError = `Player: ${err.message}`;
      this.lastGlobalError = state.lastError;
      // eslint-disable-next-line no-console
      console.warn('[music] AudioPlayer error', err.message);
      this.killCurrentProcesses(state);
      void this.notifyChannel(guild, state.textChannelId, 'Audio Player Error', err.message.slice(0, 300));
    });

    this.states.set(guild.id, state);
    return state;
  }

  private killCurrentProcesses(state: GuildMusicState): void {
    try {
      if (
        state.sourceStream &&
        'destroy' in state.sourceStream &&
        typeof state.sourceStream.destroy === 'function'
      ) {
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

  private async ensureVoiceConnection(
    guild: Guild,
    channel: VoiceBasedChannel,
    state: GuildMusicState
  ): Promise<VoiceConnection> {
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
    if (me) {
      const perms = channel.permissionsFor(me);
      if (!perms.has(PermissionFlagsBits.Connect) || !perms.has(PermissionFlagsBits.Speak)) {
        throw new Error(`INFA QT needs **"Connect"** and **"Speak"** permissions in <#${channel.id}>.`);
      }
    }

    let connection = getVoiceConnection(guild.id);
    const needsFreshJoin =
      !connection ||
      connection.joinConfig.channelId !== channel.id ||
      connection.state.status === VoiceConnectionStatus.Destroyed ||
      connection.joinConfig.selfDeaf === true;

    if (needsFreshJoin) {
      if (connection && connection.state.status !== VoiceConnectionStatus.Destroyed) {
        connection.destroy();
      }
      // selfDeaf: false so Discord does not show a deafened icon next to the music bot
      connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: false,
        selfMute: false,
      });
    }

    if (connection!.state.status !== VoiceConnectionStatus.Ready) {
      await entersState(connection!, VoiceConnectionStatus.Ready, 15_000);
    }

    connection!.subscribe(state.player);
    return connection!;
  }

  private async resolveTrack(query: string, requestedById: string): Promise<MusicTrack> {
    const trimmed = query.trim();
    const isUrl = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(trimmed);

    if (isUrl) {
      const info = await withTimeout(this.ytdl.getInfo(trimmed), 12_000, 'YouTube video lookup');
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

    // Primary: fast yt-search (avoids slow InnerTube/PO initialization)
    try {
      const ys = await withTimeout(ytSearchFn(trimmed), 10_000, 'YouTube search');
      const v = ys.videos?.[0];
      if (v && v.url) {
        return {
          title: v.title,
          url: v.url,
          author: v.author?.name ?? 'YouTube',
          durationSec: v.seconds ?? 0,
          thumbnailUrl: v.thumbnail,
          requestedById,
        };
      }
    } catch {
      // Fall through to ytdl.search() fallback
    }

    const results = await withTimeout(
      this.ytdl.search(trimmed, { type: SearchType.Video, limit: 1 }),
      12_000,
      'YouTube search'
    );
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

  private buildFilterGraph(state: GuildMusicState): string | null {
    const filters: string[] = [];
    const modeFilter = AUDIO_FILTER_ARGS[state.filter];
    if (modeFilter) filters.push(modeFilter);
    if (Math.abs(state.volume - 1.0) > 0.01) {
      filters.push(`volume=${state.volume.toFixed(2)}`);
    }
    return filters.length > 0 ? filters.join(',') : null;
  }

  /**
   * Preflights YouTube audio access + verifies the first chunk actually arrives
   * BEFORE returning, so silent failures/403s/bot-checks are reported immediately in Discord.
   * Uses native FFmpeg libopus -> StreamType.OggOpus (far lower CPU & cleaner audio than JS opusscript).
   */
  private async playTrack(
    guild: Guild,
    state: GuildMusicState,
    track: MusicTrack,
    startTimeMs = 0
  ): Promise<void> {
    this.killCurrentProcesses(state);
    state.lastError = null;

    // Step 1: Resolve playable format first (fails fast if YouTube blocks Render IP)
    const info = await withTimeout(this.ytdl.getInfo(track.url), 12_000, 'YouTube stream lookup');
    const fmt = chooseFormat(info.formats, {
      quality: Quality.HighestAudio,
      filter: { hasAudio: true },
    });

    const sourceStream = this.ytdl.download(info, {
      format: fmt,
      ...(startTimeMs > 1000 ? { startTimeMs } : {}),
    });

    // Step 2: Wait for first audio chunk (up to 10s) so we NEVER fake "Now Playing" on a 403/bot-check
    const buffered = new PassThrough();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        sourceStream.destroy();
        reject(new Error('Timed out waiting for YouTube audio data (10s).'));
      }, 10_000);

      const onData = (chunk: Buffer) => {
        if (settled) return;
        settled = true;
        cleanup();
        buffered.write(chunk);
        sourceStream.pipe(buffered);
        resolve();
      };
      const onErr = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onEnd = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('YouTube returned an empty audio stream.'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        sourceStream.off('data', onData);
        sourceStream.off('error', onErr);
        sourceStream.off('end', onEnd);
      };

      sourceStream.once('data', onData);
      sourceStream.once('error', onErr);
      sourceStream.once('end', onEnd);
    });

    state.current = track;
    state.sourceStream = sourceStream;
    state.accumulatedMs = startTimeMs;
    state.trackStartedAtMs = Date.now();
    state.pausedAtMs = null;

    sourceStream.on('error', (err) => {
      state.lastError = `Stream: ${err.message}`;
      this.lastGlobalError = state.lastError;
      // eslint-disable-next-line no-console
      console.warn('[music] ytdl stream error', err.message);
    });

    const filterGraph = this.buildFilterGraph(state);
    const ffmpegArgs = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-vn',
      ...(filterGraph ? ['-af', filterGraph] : []),
      '-c:a',
      'libopus',
      '-b:a',
      '128k',
      '-vbr',
      'on',
      '-compression_level',
      '5',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-f',
      'ogg',
      'pipe:1',
    ];

    const ffmpeg = spawn(this.ffmpegPath, ffmpegArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
    state.ffmpeg = ffmpeg;

    let stderrBuf = '';
    ffmpeg.on('error', (err) => {
      state.lastError = `FFmpeg spawn: ${err.message}`;
      this.lastGlobalError = state.lastError;
      // eslint-disable-next-line no-console
      console.error('[music:ffmpeg spawn error]', err.message);
      void this.notifyChannel(guild, state.textChannelId, 'Audio Engine Error', err.message);
    });
    ffmpeg.stdin.on('error', () => undefined);
    ffmpeg.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) {
        stderrBuf = `${stderrBuf} ${msg}`.slice(-300);
        // eslint-disable-next-line no-console
        console.warn('[music:ffmpeg]', msg.slice(0, 200));
      }
    });
    ffmpeg.on('close', (code) => {
      if (code && code !== 0 && state.ffmpeg === ffmpeg) {
        state.lastError = `FFmpeg exit ${code}: ${stderrBuf.trim() || 'unknown error'}`;
        this.lastGlobalError = state.lastError;
      }
    });

    buffered.pipe(ffmpeg.stdin);

    // Native Ogg/Opus stream — zero pure-JS opusscript CPU bottleneck on Render Free!
    const resource = createAudioResource(ffmpeg.stdout, {
      inputType: StreamType.OggOpus,
      inlineVolume: false,
    });
    state.resource = resource;
    state.player.play(resource);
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
        embeds: [
          EmbedFactory.error(
            'Join Voice Channel',
            'Join the same voice channel as the bot to change audio effects.'
          ),
        ],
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
              '`Aundeafen` / `Adeafen` — Undeafen or deafen the bot in VC',
              '`Aleave` — Disconnect from voice channel',
            ].join('\n')
          ),
        ],
      });
      return true;
    }

    if (parsed.name === 'undeafen' || parsed.name === 'deafen') {
      const targetDeaf = parsed.name === 'deafen';
      const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
      const vcId =
        me?.voice.channelId ??
        getVoiceConnection(guild.id)?.joinConfig.channelId ??
        message.member?.voice.channelId ??
        null;

      if (!vcId) {
        await message.reply({
          embeds: [EmbedFactory.warning('Not in Voice Channel', 'INFA QT is not connected to a voice channel right now.')],
        });
        return true;
      }

      // 1. Update self-deafen state on the voice gateway connection (keeps active player subscribed)
      const conn = getVoiceConnection(guild.id);
      if (conn && conn.state.status !== VoiceConnectionStatus.Destroyed) {
        conn.rejoin({ channelId: vcId, selfDeaf: targetDeaf, selfMute: false });
        if (existing) conn.subscribe(existing.player);
      } else {
        const rejoined = joinVoiceChannel({
          channelId: vcId,
          guildId: guild.id,
          adapterCreator: guild.voiceAdapterCreator,
          selfDeaf: targetDeaf,
          selfMute: false,
        });
        if (existing) rejoined.subscribe(existing.player);
      }

      // 2. Also clear/set Discord Server Deafen if the bot is server-deafened and has permission
      let serverDeafNote = '';
      if (me?.voice.serverDeaf !== targetDeaf && me?.voice.channelId) {
        if (me.permissions.has(PermissionFlagsBits.DeafenMembers)) {
          await me.voice.setDeaf(targetDeaf, `${parsed.name} by ${message.author.id}`).catch(() => undefined);
        } else if (!targetDeaf && me.voice.serverDeaf) {
          serverDeafNote = '\n*Note: The bot is **Server Deafened** by a moderator. Right-click INFA QT in VC and uncheck **Server Deafen**.*';
        }
      }

      await message.reply({
        embeds: [
          EmbedFactory.success(
            targetDeaf ? 'Bot Deafened' : 'Bot Undeafened',
            `${targetDeaf ? 'Deafened' : 'Undeafened'} in <#${vcId}>.${serverDeafNote}`
          ),
        ],
      });
      return true;
    }

    if (parsed.name === 'diag') {
      const isOwnerOrAdmin =
        client.services.permissions.isBotOwner(message.author.id) ||
        message.member?.permissions.has(PermissionFlagsBits.Administrator);
      if (!isOwnerOrAdmin) return true;

      const conn = getVoiceConnection(guild.id);
      const ffmpegExists = this.ffmpegPath === 'ffmpeg' ? true : existsSync(this.ffmpegPath);
      const depSnippet = generateDependencyReport().split('\n').slice(0, 18).join('\n');
      let ytTest = 'pending';
      try {
        const res = await this.ytdl.search('lofi beats', { type: SearchType.Video, limit: 1 });
        if (!res[0]) {
          ytTest = 'no search results';
        } else {
          const info = await this.ytdl.getInfo(res[0].url);
          const fmt = chooseFormat(info.formats, { quality: Quality.HighestAudio, filter: { hasAudio: true } });
          ytTest = `OK (${fmt.container}/${fmt.audioCodec ?? '?'} ${fmt.audioBitrate ?? '?'}kbps)`;
        }
      } catch (err) {
        ytTest = `FAIL: ${(err instanceof Error ? err.message : String(err)).slice(0, 180)}`;
      }

      await message.reply({
        embeds: [
          EmbedFactory.info(
            'Audio Diagnostics',
            [
              `**FFmpeg:** \`${this.ffmpegPath}\` (exists: \`${ffmpegExists}\`)`,
              `**Voice Conn:** \`${conn?.state.status ?? 'none'}\` (selfDeaf: \`${conn?.joinConfig.selfDeaf ?? 'n/a'}\`)`,
              `**Player:** \`${existing?.player.state.status ?? 'none'}\``,
              `**YouTube Test:** \`${ytTest}\``,
              `**Last Error:** \`${existing?.lastError ?? this.lastGlobalError ?? 'none'}\``,
              `\`\`\`\n${depSnippet}\n\`\`\``,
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

        if (searchingMsg) {
          await searchingMsg
            .edit({ embeds: [EmbedFactory.info('Joining Voice Channel...', `Found **${track.title}**`)] })
            .catch(() => undefined);
        }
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
          if (searchingMsg) {
            await searchingMsg
              .edit({ embeds: [EmbedFactory.info('Buffering Audio...', `Starting **${track.title}**`)] })
              .catch(() => undefined);
          }
          await this.playTrack(guild, state, track, 0);
          const embed = EmbedFactory.success(
            'Now Playing',
            `**[${track.title}](${track.url})**\nChannel: ${track.author} • Duration: \`${formatTrackDuration(track.durationSec)}\` • Effect: \`${AUDIO_FILTER_LABELS[state.filter]}\``
          );
          if (searchingMsg) await searchingMsg.edit({ embeds: [embed] }).catch(() => undefined);
          else await message.reply({ embeds: [embed] }).catch(() => undefined);
        }
      } catch (err) {
        const formatted = this.formatAudioError(err);
        this.lastGlobalError = err instanceof Error ? err.message : String(err);
        const embed = EmbedFactory.error('Could Not Play Song', formatted);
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
      if (existing.current) {
        const elapsed = Math.min(
          this.getElapsedMs(existing),
          Math.max(0, (existing.current.durationSec - 2) * 1000)
        );
        existing.suppressNextIdle = true;
        await this.playTrack(guild, existing, existing.current, elapsed);
      }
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
