import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PassThrough, Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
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
import {
  chooseFormat,
  Client,
  Quality,
  SearchType,
  Ytdl,
  YtdlError,
  type VideoFormat,
  type VideoInfo,
} from '@distube/ytdl-core';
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
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`)),
      ms
    );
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

export type MusicSource = 'youtube' | 'soundcloud' | 'audius';

export interface MusicTrack {
  source: MusicSource;
  title: string;
  url: string;
  streamUrl?: string; // resolved direct MP3/HLS URL for soundcloud/audius
  author: string;
  durationSec: number;
  thumbnailUrl?: string;
  requestedById: string;
}

export interface MusicStatusSnapshot {
  ffmpegPath: string;
  ffmpegExists: boolean;
  ytCookieConfigured: boolean;
  activeGuilds: number;
  lastStep: string;
  lastTimingsMs: Record<string, number>;
  lastFormat: string | null;
  lastMode: string | null;
  lastError: string | null;
  lastUpdatedAt: string | null;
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
  volume: number; // 0.01..1.5
  trackStartedAtMs: number;
  accumulatedMs: number;
  pausedAtMs: number | null;
  suppressNextIdle: boolean;
  lastError: string | null;
  loadGen: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface SoundCloudTrackRaw {
  title?: string;
  permalink_url?: string;
  duration?: number;
  artwork_url?: string;
  user?: { username?: string };
  media?: {
    transcodings?: Array<{
      url?: string;
      format?: { protocol?: string; mime_type?: string };
    }>;
  };
}

const CACHE_TTL_MS = 5 * 60_000;
const SC_CLIENT_ID_TTL_MS = 6 * 60 * 60_000;

export class MusicService {
  private readonly ytdl: Ytdl;
  private readonly ffmpegPath: string;
  private readonly ytCookieConfigured: boolean;
  private readonly states = new Map<string, GuildMusicState>();
  private readonly searchCache = new Map<string, CacheEntry<MusicTrack>>();
  private readonly infoCache = new Map<string, CacheEntry<{ info: VideoInfo; format: VideoFormat }>>();

  private scClientId: { value: string; expiresAt: number } | null = null;
  private scFailedUntil = 0;
  private lastStep = 'idle';
  private lastTimingsMs: Record<string, number> = {};
  private lastFormat: string | null = null;
  private lastMode: string | null = null;
  private lastGlobalError: string | null = null;
  private lastUpdatedAt: string | null = null;
  private lastProbeAt = 0;
  private lastProbeResult: unknown = null;

  constructor(options?: { ytCookie?: string }) {
    const cookie = options?.ytCookie?.trim();
    this.ytCookieConfigured = Boolean(cookie);
    this.ytdl = new Ytdl({
      timeoutMs: 9_000,
      clients: [Client.VisionOS, Client.WebEmbedded, Client.Tv],
      getPoToken: async () => '',
      ...(cookie ? { cookie } : {}),
    });
    this.ffmpegPath = resolveFfmpegPath();
  }

  public getStatusSnapshot(): MusicStatusSnapshot {
    return {
      ffmpegPath: this.ffmpegPath,
      ffmpegExists: this.ffmpegPath === 'ffmpeg' ? true : existsSync(this.ffmpegPath),
      ytCookieConfigured: this.ytCookieConfigured,
      activeGuilds: this.states.size,
      lastStep: this.lastStep,
      lastTimingsMs: this.lastTimingsMs,
      lastFormat: this.lastFormat,
      lastMode: this.lastMode,
      lastError: this.lastGlobalError,
      lastUpdatedAt: this.lastUpdatedAt,
    };
  }

  public destroyAll(): void {
    for (const guildId of [...this.states.keys()]) {
      this.cleanupPlayback(guildId);
    }
  }

  private recordStatus(
    step: string,
    patch?: { error?: string | null; format?: string; mode?: string; timings?: Record<string, number> }
  ): void {
    this.lastStep = step;
    this.lastUpdatedAt = new Date().toISOString();
    if (patch?.error !== undefined) this.lastGlobalError = patch.error;
    if (patch?.format !== undefined) this.lastFormat = patch.format;
    if (patch?.mode !== undefined) this.lastMode = patch.mode;
    if (patch?.timings !== undefined) this.lastTimingsMs = patch.timings;
  }

  private async notifyChannel(guild: Guild, channelId: string, title: string, desc: string): Promise<void> {
    const ch = guild.channels.cache.get(channelId) as TextBasedChannel | undefined;
    if (ch?.isTextBased() && 'send' in ch) {
      await ch.send({ embeds: [EmbedFactory.error(title, desc)] }).catch(() => undefined);
    }
  }

  private formatAudioError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    const isBotCheck = /sign in|bot|403|forbidden|blocked|login|not a bot/i.test(raw);
    if (isBotCheck) {
      return `${raw.slice(0, 260)}\n\n*YouTube blocked this cloud server IP. Try a song name (uses fast SoundCloud/Audius fallback), or set \`YT_COOKIE\` on Render.*`;
    }
    return raw.slice(0, 320);
  }

  private getCached<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
    const hit = map.get(key);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
      map.delete(key);
      return null;
    }
    return hit.value;
  }

  private setCached<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
    if (map.size > 100) {
      const oldest = map.keys().next().value;
      if (oldest) map.delete(oldest);
    }
    map.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  // ---- SoundCloud public resolver (fast & reliable on datacenter IPs like Render Frankfurt) ----
  private async getSoundCloudClientId(): Promise<string> {
    if (this.scClientId && this.scClientId.expiresAt > Date.now()) {
      return this.scClientId.value;
    }
    if (this.scFailedUntil > Date.now()) {
      throw new Error('SoundCloud temporarily skipped (cooldown).');
    }
    const htmlRes = await fetch('https://soundcloud.com/discover', {
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36' },
      signal: AbortSignal.timeout(4_000),
    });
    if (!htmlRes.ok) throw new Error(`SoundCloud discover HTTP ${htmlRes.status}`);
    const html = await htmlRes.text();
    const jsUrls = [...html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map(
      (m) => m[1]!
    );
    if (jsUrls.length === 0) throw new Error('SoundCloud discover page had no asset scripts.');

    const ac = new AbortController();
    const timeout = setTimeout(() => ac.abort(), 6_000);
    try {
      const found = await Promise.any(
        jsUrls.map(async (u) => {
          const jsRes = await fetch(u, { signal: ac.signal });
          if (!jsRes.ok) throw new Error(`HTTP ${jsRes.status}`);
          const js = await jsRes.text();
          const match = js.match(/client_id\s*[:=]\s*["']([a-zA-Z0-9]{20,40})["']/);
          if (!match?.[1]) throw new Error('no client_id');
          return match[1];
        })
      );
      ac.abort();
      this.scClientId = { value: found, expiresAt: Date.now() + SC_CLIENT_ID_TTL_MS };
      return found;
    } catch {
      this.scFailedUntil = Date.now() + 15 * 60_000;
      throw new Error(`Could not obtain SoundCloud client_id from ${jsUrls.length} scripts.`);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async resolveSoundCloudTrack(query: string, requestedById: string): Promise<MusicTrack> {
    const clientId = await this.getSoundCloudClientId();
    const sr = await fetch(
      `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&limit=5&client_id=${clientId}`,
      { signal: AbortSignal.timeout(6_000) }
    );
    if (!sr.ok) throw new Error(`SoundCloud search HTTP ${sr.status}`);
    const data = (await sr.json()) as { collection?: SoundCloudTrackRaw[] };
    const candidates = (data.collection ?? []).filter((t) =>
      t.media?.transcodings?.some(
        (x) =>
          (x.format?.protocol === 'progressive' || x.format?.protocol === 'hls') &&
          x.url &&
          !x.url.includes('preview')
      )
    );
    const picked = candidates[0] ?? (data.collection ?? []).find((t) => t.media?.transcodings?.length);
    if (!picked) throw new Error(`No SoundCloud results for "${query}".`);

    const transcoding =
      picked.media?.transcodings?.find((x) => x.format?.protocol === 'progressive' && !x.url?.includes('preview')) ??
      picked.media?.transcodings?.find((x) => x.format?.protocol === 'hls' && !x.url?.includes('preview')) ??
      picked.media?.transcodings?.[0];
    if (!transcoding?.url) throw new Error('SoundCloud track has no playable stream.');

    const streamInfoRes = await fetch(`${transcoding.url}?client_id=${clientId}`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!streamInfoRes.ok) throw new Error(`SoundCloud stream HTTP ${streamInfoRes.status}`);
    const streamInfo = (await streamInfoRes.json()) as { url?: string };
    if (!streamInfo.url) throw new Error('SoundCloud returned empty stream URL.');

    return {
      source: 'soundcloud',
      title: picked.title ?? query,
      url: picked.permalink_url ?? streamInfo.url,
      streamUrl: streamInfo.url,
      author: picked.user?.username ?? 'SoundCloud',
      durationSec: Math.round((picked.duration ?? 0) / 1000),
      thumbnailUrl: picked.artwork_url ?? undefined,
      requestedById,
    };
  }

  // ---- Audius official open API fallback (zero auth, direct MP3 CDN) ----
  private async resolveAudiusTrack(query: string, requestedById: string): Promise<MusicTrack> {
    const res = await fetch(
      `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&limit=3&app_name=infa-qt`,
      { signal: AbortSignal.timeout(6_000) }
    );
    if (!res.ok) throw new Error(`Audius search HTTP ${res.status}`);
    const data = (await res.json()) as {
      data?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        permalink?: string;
        user?: { name?: string };
        artwork?: Record<string, string>;
      }>;
    };
    const tr = data.data?.[0];
    if (!tr?.id) throw new Error(`No Audius results for "${query}".`);
    return {
      source: 'audius',
      title: tr.title ?? query,
      url: tr.permalink ? `https://audius.co${tr.permalink}` : `https://audius.co/track/${tr.id}`,
      streamUrl: `https://discoveryprovider.audius.co/v1/tracks/${tr.id}/stream?app_name=infa-qt`,
      author: tr.user?.name ?? 'Audius',
      durationSec: tr.duration ?? 0,
      thumbnailUrl: tr.artwork?.['480x480'] ?? tr.artwork?.['150x150'],
      requestedById,
    };
  }

  // ---- Live probe used by /diag/music?probe=1 to test all 3 sources on Render's real IP ----
  public async runLiveProbe(): Promise<unknown> {
    if (Date.now() - this.lastProbeAt < 10_000 && this.lastProbeResult) {
      return this.lastProbeResult;
    }
    this.lastProbeAt = Date.now();
    const mem = process.memoryUsage();
    const out: Record<string, unknown> = {
      at: new Date().toISOString(),
      rssMB: Math.round(mem.rss / 1024 / 1024),
      heapMB: Math.round(mem.heapUsed / 1024 / 1024),
      node: process.version,
    };

    const [netProbe, scProbe, audiusProbe, ytProbe] = await Promise.all([
      (async () => {
        const t = Date.now();
        try {
          const r = await fetch('https://1.1.1.1/cdn-cgi/trace', { signal: AbortSignal.timeout(5_000) });
          const txt = await r.text();
          const colo = txt.match(/colo=([A-Z]+)/)?.[1] ?? '?';
          return { ok: r.ok, ms: Date.now() - t, colo };
        } catch (err) {
          return { ok: false, ms: Date.now() - t, error: err instanceof Error ? err.message : String(err) };
        }
      })(),
      (async () => {
        const t = Date.now();
        try {
          const tr = await this.resolveSoundCloudTrack('kesariya', 'probe');
          return { ok: true, ms: Date.now() - t, title: tr.title, dur: tr.durationSec, hasUrl: Boolean(tr.streamUrl) };
        } catch (err) {
          return { ok: false, ms: Date.now() - t, error: err instanceof Error ? err.message : String(err) };
        }
      })(),
      (async () => {
        const t = Date.now();
        try {
          const tr = await this.resolveAudiusTrack('lofi beats', 'probe');
          // Pipe Node fetch() stream into FFmpeg pipe:0 (avoids ffmpeg-static HTTPS/TLS missing libs!)
          const res = await fetch(tr.streamUrl!, { signal: AbortSignal.timeout(7_000) });
          if (!res.ok || !res.body) throw new Error(`stream HTTP ${res.status}`);
          const nodeStream = Readable.fromWeb(res.body as unknown as WebReadableStream);
          const ff = this.spawnFfmpegPipeStream(null, 0);
          let stderr = '';
          ff.stderr.on('data', (c) => { stderr = `${stderr}${c.toString()}`.slice(-240); });
          ff.stdin.on('error', () => undefined);
          nodeStream.on('error', () => undefined);
          nodeStream.pipe(ff.stdin);
          const opusBytes = await new Promise<number>((resolve, reject) => {
            const timer = setTimeout(() => {
              nodeStream.destroy();
              ff.kill('SIGKILL');
              reject(new Error(`ffmpeg timeout 7s stderr=${stderr.trim()}`));
            }, 7_000);
            ff.stdout.once('data', (c: Buffer) => {
              clearTimeout(timer);
              nodeStream.destroy();
              ff.kill('SIGKILL');
              resolve(c.length);
            });
            ff.once('error', (e) => { clearTimeout(timer); nodeStream.destroy(); reject(e); });
            ff.once('close', (code, sig) => {
              clearTimeout(timer);
              nodeStream.destroy();
              reject(new Error(`ffmpeg exit=${code} sig=${sig} stderr=${stderr.trim()}`));
            });
          });
          return { ok: true, ms: Date.now() - t, title: tr.title, dur: tr.durationSec, opusBytes };
        } catch (err) {
          return { ok: false, ms: Date.now() - t, error: err instanceof Error ? err.message : String(err) };
        }
      })(),
      (async () => {
        const t = Date.now();
        try {
          const ys = await withTimeout(ytSearchFn('kesariya'), 8_000, 'yt-search');
          const searchMs = Date.now() - t;
          const first = ys.videos?.[0];
          if (!first?.url) return { ok: false, searchMs, error: 'no search results' };
          const t1 = Date.now();
          const info = await this.ytdl.getInfo(first.url, { signal: AbortSignal.timeout(8_000) });
          const fmt = chooseFormat(info.formats, {
            quality: Quality.HighestAudio,
            filter: [{ container: 'webm', audioCodec: 'opus' }, { hasAudio: true }],
          });
          return { ok: true, searchMs, infoMs: Date.now() - t1, fmt: `${fmt.itag}:${fmt.container}/${fmt.audioCodec ?? '?'}` };
        } catch (err) {
          const res: Record<string, unknown> = {
            ok: false,
            ms: Date.now() - t,
            error: err instanceof Error ? err.message : String(err),
          };
          if (YtdlError.is(err)) {
            res.code = err.code;
            res.attempts = err.attempts.map((a) => ({
              client: a.client,
              step: a.step,
              code: a.code,
              reason: a.reason.slice(0, 100),
            }));
          }
          return res;
        }
      })(),
    ]);

    out.network = netProbe;
    out.soundcloud = scProbe;
    out.audius = audiusProbe;
    out.youtube = ytProbe;
    this.lastProbeResult = out;
    return out;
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
      loadGen: 0,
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
          this.recordStatus('next-track-failed', { error: state.lastError });
          await this.notifyChannel(guild, state.textChannelId, 'Playback Error', this.formatAudioError(err));
        });
      }
    });

    player.on('error', (err) => {
      state.lastError = `Player: ${err.message}`;
      this.recordStatus('player-error', { error: state.lastError });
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
    state.loadGen++;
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
      connection.state.status === VoiceConnectionStatus.Disconnected ||
      connection.joinConfig.selfDeaf === true;

    if (needsFreshJoin) {
      if (connection && connection.state.status !== VoiceConnectionStatus.Destroyed) {
        connection.destroy();
      }
      connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: false,
        selfMute: false,
      });
    }

    if (connection!.state.status !== VoiceConnectionStatus.Ready) {
      await entersState(connection!, VoiceConnectionStatus.Ready, 12_000);
    }

    connection!.subscribe(state.player);
    return connection!;
  }

  private async resolveYouTubeTrack(query: string, requestedById: string): Promise<MusicTrack> {
    const isUrl = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(query);
    if (isUrl) {
      const info = await this.ytdl.getInfo(query, { signal: AbortSignal.timeout(9_000) });
      const format = chooseFormat(info.formats, {
        quality: Quality.HighestAudio,
        filter: [{ container: 'webm', audioCodec: 'opus' }, { hasAudio: true }],
      });
      this.setCached(this.infoCache, info.videoDetails.url ?? query, { info, format });
      const thumbs = info.videoDetails.thumbnails;
      return {
        source: 'youtube',
        title: info.videoDetails.title,
        url: info.videoDetails.url ?? query,
        author: info.videoDetails.author?.name ?? 'YouTube',
        durationSec: Number(info.videoDetails.lengthSeconds ?? 0),
        thumbnailUrl: thumbs?.[thumbs.length - 1]?.url,
        requestedById,
      };
    }

    let found: MusicTrack | null = null;
    try {
      const ys = await withTimeout(ytSearchFn(query), 6_000, 'YouTube search');
      const v = ys.videos?.[0];
      if (v?.url) {
        found = {
          source: 'youtube',
          title: v.title,
          url: v.url,
          author: v.author?.name ?? 'YouTube',
          durationSec: v.seconds ?? 0,
          thumbnailUrl: v.thumbnail,
          requestedById,
        };
      }
    } catch {
      // Fallback to ytdl search
    }

    if (!found) {
      const results = await this.ytdl.search(query, {
        type: SearchType.Video,
        limit: 1,
        signal: AbortSignal.timeout(7_000),
      });
      const first = results[0];
      if (!first) throw new Error(`No YouTube results for "${query}".`);
      found = {
        source: 'youtube',
        title: first.title,
        url: first.url,
        author: first.author?.name ?? 'YouTube',
        durationSec: first.lengthSeconds ?? 0,
        thumbnailUrl: first.thumbnails?.[first.thumbnails.length - 1]?.url,
        requestedById,
      };
    }

    // Verify YouTube actually allows streaming from this IP BEFORE committing to it
    await this.getPlayableInfo(found.url, false);
    return found;
  }

  public async resolveTrack(query: string, requestedById: string): Promise<MusicTrack> {
    const trimmed = query.trim();
    const cacheKey = trimmed.toLowerCase();
    const cached = this.getCached(this.searchCache, cacheKey);
    if (cached) {
      return { ...cached, requestedById };
    }

    const isYtUrl = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(trimmed);
    const errors: string[] = [];

    // Skip SoundCloud immediately during cooldown and prefer fast verified Audius stream first when YT_COOKIE isn't set
    const order: Array<() => Promise<MusicTrack>> = isYtUrl
      ? [() => this.resolveYouTubeTrack(trimmed, requestedById)]
      : this.ytCookieConfigured
        ? [
            () => this.resolveYouTubeTrack(trimmed, requestedById),
            () => this.resolveSoundCloudTrack(trimmed, requestedById),
            () => this.resolveAudiusTrack(trimmed, requestedById),
          ]
        : [
            () => this.resolveAudiusTrack(trimmed, requestedById),
            () => this.resolveSoundCloudTrack(trimmed, requestedById),
            () => this.resolveYouTubeTrack(trimmed, requestedById),
          ];

    for (const attempt of order) {
      try {
        const track = await attempt();
        this.setCached(this.searchCache, cacheKey, track);
        return track;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    throw new Error(errors.join(' | ').slice(0, 320) || `No playable stream found for "${trimmed}".`);
  }

  private async getPlayableInfo(url: string, forceRefresh = false): Promise<{ info: VideoInfo; format: VideoFormat }> {
    if (!forceRefresh) {
      const cached = this.getCached(this.infoCache, url);
      if (cached) return cached;
    }

    const info = await this.ytdl.getInfo(url, { signal: AbortSignal.timeout(8_000) });
    const format = chooseFormat(info.formats, {
      quality: Quality.HighestAudio,
      filter: [{ container: 'webm', audioCodec: 'opus' }, { hasAudio: true }],
    });
    const entry = { info, format };
    this.setCached(this.infoCache, url, entry);
    return entry;
  }

  private buildFilterGraph(filter: AudioFilterMode, volume: number): string | null {
    const filters: string[] = [];
    const modeFilter = AUDIO_FILTER_ARGS[filter];
    if (modeFilter) filters.push(modeFilter);
    if (Math.abs(volume - 1.0) > 0.01) filters.push(`volume=${volume.toFixed(2)}`);
    return filters.length > 0 ? filters.join(',') : null;
  }

  private spawnFfmpegPipeStream(
    filterGraph: string | null,
    startTimeMs = 0
  ): ChildProcessWithoutNullStreams {
    const seekSec = startTimeMs > 1000 ? Math.floor(startTimeMs / 1000) : 0;
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-probesize',
      '32k',
      '-analyzeduration',
      '0',
      '-fflags',
      'nobuffer',
      '-i',
      'pipe:0',
      ...(seekSec > 0 ? ['-ss', String(seekSec)] : []),
      '-vn',
      ...(filterGraph ? ['-af', filterGraph] : []),
      '-c:a',
      'libopus',
      '-b:a',
      '128k',
      '-application',
      'audio',
      '-vbr',
      'on',
      '-compression_level',
      '0',
      '-frame_duration',
      '20',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-f',
      'ogg',
      'pipe:1',
    ];
    return spawn(this.ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  }

  public async createStreamResource(params: {
    track: MusicTrack;
    filter: AudioFilterMode;
    volume: number;
    startTimeMs?: number;
    forceRefreshInfo?: boolean;
  }): Promise<{
    resource: AudioResource;
    sourceStream: NodeJS.ReadableStream | null;
    ffmpeg: ChildProcessWithoutNullStreams | null;
    formatLabel: string;
    mode: 'direct-webm-opus' | 'ffmpeg-libopus';
    infoMs: number;
    firstChunkMs: number;
  }> {
    const filterGraph = this.buildFilterGraph(params.filter, params.volume);

    // Direct CDN MP3/HLS path for SoundCloud & Audius piped via Node fetch -> FFmpeg pipe:0
    if ((params.track.source === 'soundcloud' || params.track.source === 'audius') && params.track.streamUrl) {
      const tStream = Date.now();
      const isHls = params.track.streamUrl.includes('.m3u8');
      let sourceStream: NodeJS.ReadableStream | null = null;
      let ffmpeg: ChildProcessWithoutNullStreams;

      if (isHls) {
        ffmpeg = spawn(
          this.ffmpegPath,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            ...(params.startTimeMs && params.startTimeMs > 1000
              ? ['-ss', String(Math.floor(params.startTimeMs / 1000))]
              : []),
            '-i',
            params.track.streamUrl,
            '-vn',
            ...(filterGraph ? ['-af', filterGraph] : []),
            '-c:a',
            'libopus',
            '-b:a',
            '128k',
            '-compression_level',
            '0',
            '-ar',
            '48000',
            '-ac',
            '2',
            '-f',
            'ogg',
            'pipe:1',
          ],
          { stdio: ['pipe', 'pipe', 'pipe'] }
        );
      } else {
        const res = await fetch(params.track.streamUrl, { signal: AbortSignal.timeout(8_000) });
        if (!res.ok || !res.body) {
          throw new Error(`${params.track.source} stream HTTP ${res.status}`);
        }
        sourceStream = Readable.fromWeb(res.body as unknown as WebReadableStream);
        ffmpeg = this.spawnFfmpegPipeStream(filterGraph, params.startTimeMs ?? 0);
        sourceStream.on('error', () => undefined);
        ffmpeg.stdin.on('error', () => undefined);
        sourceStream.pipe(ffmpeg.stdin);
      }

      const bufferedOut = new PassThrough();
      let stderr = '';
      ffmpeg.stderr.on('data', (c) => {
        stderr = `${stderr}${c.toString()}`.slice(-240);
      });

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          ffmpeg.kill('SIGKILL');
          reject(new Error(`Timed out buffering ${params.track.source} audio (8s).`));
        }, 8_000);

        ffmpeg.stdout.once('data', (chunk: Buffer) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          bufferedOut.write(chunk);
          ffmpeg.stdout.pipe(bufferedOut);
          resolve();
        });
        ffmpeg.once('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        });
        ffmpeg.once('close', (code, sig) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Audio engine exit=${code} sig=${sig} ${stderr.trim()}`));
        });
      });

      const resource = createAudioResource(bufferedOut, {
        inputType: StreamType.OggOpus,
        inlineVolume: false,
      });
      return {
        resource,
        sourceStream,
        ffmpeg,
        formatLabel: `${params.track.source}:opus@128k`,
        mode: 'ffmpeg-libopus',
        infoMs: 0,
        firstChunkMs: Date.now() - tStream,
      };
    }

    // YouTube path: direct zero-reencode WebM/Opus when normal mode, FFmpeg libopus when filtered
    const tInfo = Date.now();
    const { info, format } = await this.getPlayableInfo(params.track.url, params.forceRefreshInfo);
    const infoMs = Date.now() - tInfo;
    const formatLabel = `youtube:${format.itag}:${format.container}/${format.audioCodec ?? '?'}@${format.audioBitrate ?? '?'}k`;

    const tStream = Date.now();
    const sourceStream = this.ytdl.download(info, {
      format,
      ...(params.startTimeMs && params.startTimeMs > 1000 ? { startTimeMs: params.startTimeMs } : {}),
    });

    const buffered = new PassThrough();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        sourceStream.destroy();
        reject(new Error('Timed out waiting for YouTube audio stream (8s).'));
      }, 8_000);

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
    const firstChunkMs = Date.now() - tStream;

    const canPassthrough =
      !filterGraph &&
      format.container === 'webm' &&
      (format.audioCodec?.startsWith('opus') ?? false);

    if (canPassthrough) {
      const resource = createAudioResource(buffered, {
        inputType: StreamType.WebmOpus,
        inlineVolume: false,
      });
      return {
        resource,
        sourceStream,
        ffmpeg: null,
        formatLabel,
        mode: 'direct-webm-opus',
        infoMs,
        firstChunkMs,
      };
    }

    const ffmpegArgs = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-probesize',
      '32k',
      '-analyzeduration',
      '0',
      '-fflags',
      'nobuffer',
      '-i',
      'pipe:0',
      '-vn',
      ...(filterGraph ? ['-af', filterGraph] : []),
      '-c:a',
      'libopus',
      '-b:a',
      '96k',
      '-application',
      'audio',
      '-vbr',
      'on',
      '-compression_level',
      '0',
      '-frame_duration',
      '20',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-f',
      'ogg',
      'pipe:1',
    ];

    const ffmpeg = spawn(this.ffmpegPath, ffmpegArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
    buffered.pipe(ffmpeg.stdin);

    const resource = createAudioResource(ffmpeg.stdout, {
      inputType: StreamType.OggOpus,
      inlineVolume: false,
    });
    return {
      resource,
      sourceStream,
      ffmpeg,
      formatLabel,
      mode: 'ffmpeg-libopus',
      infoMs,
      firstChunkMs,
    };
  }

  private async playTrack(
    guild: Guild,
    state: GuildMusicState,
    track: MusicTrack,
    startTimeMs = 0
  ): Promise<{ formatLabel: string; mode: string; infoMs: number; firstChunkMs: number }> {
    const gen = ++state.loadGen;
    this.killCurrentProcesses(state);
    state.lastError = null;
    this.recordStatus('buffering', { error: null });

    const built = await this.createStreamResource({
      track,
      filter: state.filter,
      volume: state.volume,
      startTimeMs,
    });

    if (state.loadGen !== gen) {
      try {
        if (built.sourceStream && 'destroy' in built.sourceStream && typeof built.sourceStream.destroy === 'function') {
          built.sourceStream.destroy();
        }
        built.ffmpeg?.kill('SIGKILL');
      } catch {
        // ignore
      }
      return {
        formatLabel: built.formatLabel,
        mode: built.mode,
        infoMs: built.infoMs,
        firstChunkMs: built.firstChunkMs,
      };
    }

    state.current = track;
    state.sourceStream = built.sourceStream;
    state.ffmpeg = built.ffmpeg;
    state.resource = built.resource;
    state.accumulatedMs = startTimeMs;
    state.trackStartedAtMs = Date.now();
    state.pausedAtMs = null;

    if (built.sourceStream) {
      built.sourceStream.on('error', (err) => {
        state.lastError = `Stream: ${err.message}`;
        this.recordStatus('stream-error', { error: state.lastError });
      });
    }

    if (built.ffmpeg) {
      const ff = built.ffmpeg;
      let stderrBuf = '';
      ff.on('error', (err) => {
        state.lastError = `FFmpeg spawn: ${err.message}`;
        this.recordStatus('ffmpeg-spawn-error', { error: state.lastError });
        void this.notifyChannel(guild, state.textChannelId, 'Audio Engine Error', err.message);
      });
      ff.stdin.on('error', () => undefined);
      ff.stderr.on('data', (chunk) => {
        const msg = chunk.toString().trim();
        if (msg) {
          stderrBuf = `${stderrBuf} ${msg}`.slice(-300);
          // eslint-disable-next-line no-console
          console.warn('[music:ffmpeg]', msg.slice(0, 200));
        }
      });
      ff.on('close', (code) => {
        if (code && code !== 0 && state.ffmpeg === ff) {
          state.lastError = `FFmpeg exit ${code}: ${stderrBuf.trim() || 'unknown error'}`;
          this.recordStatus('ffmpeg-exit-error', { error: state.lastError });
        }
      });
    }

    state.player.play(built.resource);
    this.recordStatus('playing', {
      error: null,
      format: built.formatLabel,
      mode: built.mode,
      timings: { infoMs: built.infoMs, firstChunkMs: built.firstChunkMs },
    });

    return {
      formatLabel: built.formatLabel,
      mode: built.mode,
      infoMs: built.infoMs,
      firstChunkMs: built.firstChunkMs,
    };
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
              '`Aplay <song / URL>` — Play or queue high-quality audio',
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
      const snap = this.getStatusSnapshot();
      const probe = await this.runLiveProbe();
      const depSnippet = generateDependencyReport().split('\n').slice(0, 14).join('\n');

      await message.reply({
        embeds: [
          EmbedFactory.info(
            'Audio Diagnostics',
            [
              `**Voice:** \`${conn?.state.status ?? 'none'}\` (selfDeaf: \`${conn?.joinConfig.selfDeaf ?? 'n/a'}\`) • **Player:** \`${existing?.player.state.status ?? 'none'}\``,
              `**Last Step:** \`${snap.lastStep}\` • **Format:** \`${snap.lastFormat ?? 'n/a'}\` • **Error:** \`${snap.lastError ?? 'none'}\``,
              `\`\`\`json\n${JSON.stringify(probe).slice(0, 600)}\n\`\`\``,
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

      const tStart = Date.now();
      this.recordStatus('searching', { error: null });
      const state = this.getOrCreateState(guild, memberVc.id, message.channelId);

      const replyPromise = message
        .reply({ embeds: [EmbedFactory.info('Starting Playback...', `Finding **${parsed.query}**`)] })
        .catch(() => null);

      try {
        const tSearch = Date.now();
        const [track] = await Promise.all([
          this.resolveTrack(parsed.query, message.author.id),
          this.ensureVoiceConnection(guild, memberVc, state),
        ]);
        const searchAndJoinMs = Date.now() - tSearch;
        const searchingMsg = await replyPromise;

        if (state.current) {
          state.queue.push(track);
          const embed = EmbedFactory.success(
            'Added to Queue',
            `**[${track.title}](${track.url})**\nArtist: ${track.author} • Duration: \`${formatTrackDuration(track.durationSec)}\` • Position: \`#${state.queue.length}\``
          );
          if (searchingMsg) await searchingMsg.edit({ embeds: [embed] }).catch(() => undefined);
          else await message.reply({ embeds: [embed] }).catch(() => undefined);
        } else {
          const playStats = await this.playTrack(guild, state, track, 0);
          const totalMs = Date.now() - tStart;
          this.recordStatus('playing', {
            error: null,
            format: playStats.formatLabel,
            mode: playStats.mode,
            timings: { searchAndJoinMs, infoMs: playStats.infoMs, firstChunkMs: playStats.firstChunkMs, totalMs },
          });
          const embed = EmbedFactory.success(
            'Now Playing',
            `**[${track.title}](${track.url})**\nArtist: ${track.author} • Duration: \`${formatTrackDuration(track.durationSec)}\` • Effect: \`${AUDIO_FILTER_LABELS[state.filter]}\``
          );
          if (searchingMsg) await searchingMsg.edit({ embeds: [embed] }).catch(() => undefined);
          else await message.reply({ embeds: [embed] }).catch(() => undefined);
        }
      } catch (err) {
        const searchingMsg = await replyPromise;
        const formatted = this.formatAudioError(err);
        this.recordStatus('play-failed', { error: err instanceof Error ? err.message : String(err) });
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
        existing.loadGen++;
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
