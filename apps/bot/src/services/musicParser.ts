export type AudioFilterMode = 'normal' | '3d' | '8d' | 'lofi' | 'bassboost' | 'nightcore';

export const AUDIO_FILTER_LABELS: Record<AudioFilterMode, string> = {
  normal: 'Normal (Studio)',
  '3d': '3D Spatial',
  '8d': '8D Surround',
  lofi: 'Lo-Fi Chill',
  bassboost: 'Bass Boost',
  nightcore: 'Nightcore',
};

export const AUDIO_FILTER_ARGS: Record<AudioFilterMode, string | null> = {
  normal: null,
  '3d': 'apulsator=hz=0.125,aecho=0.8:0.88:30:0.2',
  '8d': 'apulsator=hz=0.25',
  lofi: 'asetrate=44100*0.86,aresample=48000,atempo=1.02,aecho=0.8:0.88:60:0.35,lowpass=f=3200',
  bassboost: 'bass=g=10:f=110:w=0.6',
  nightcore: 'asetrate=44100*1.2,aresample=48000,atempo=1.03',
};

export type ParsedMusicCommand =
  | { name: 'play'; query: string }
  | { name: '3d' | '8d' | 'lofi' | 'bassboost' | 'nightcore' | 'normal' }
  | { name: 'pause' | 'resume' | 'skip' | 'stop' | 'queue' | 'np' | 'leave' | 'help' | 'diag' | 'undeafen' | 'deafen' }
  | { name: 'volume'; level: number | null };

const MUSIC_CMD_RE =
  /^a(play|3d|8d|lofi|bassboost|bass|nightcore|normal|clearfilter|pause|resume|skip|stop|queue|np|volume|vol|leave|help|diag|undeafen|deafen)(?:\s+([\s\S]*))?$/i;

export function parseAMusicCommand(content: string): ParsedMusicCommand | null {
  const trimmed = content.trim();
  const match = trimmed.match(MUSIC_CMD_RE);
  if (!match) return null;

  const cmd = match[1]!.toLowerCase();
  const arg = (match[2] ?? '').trim();

  if (cmd === 'play') return { name: 'play', query: arg };
  if (cmd === '3d') return { name: '3d' };
  if (cmd === '8d') return { name: '8d' };
  if (cmd === 'lofi') return { name: 'lofi' };
  if (cmd === 'bassboost' || cmd === 'bass') return { name: 'bassboost' };
  if (cmd === 'nightcore') return { name: 'nightcore' };
  if (cmd === 'normal' || cmd === 'clearfilter') return { name: 'normal' };
  if (cmd === 'pause') return { name: 'pause' };
  if (cmd === 'resume') return { name: 'resume' };
  if (cmd === 'skip') return { name: 'skip' };
  if (cmd === 'stop') return { name: 'stop' };
  if (cmd === 'queue') return { name: 'queue' };
  if (cmd === 'np') return { name: 'np' };
  if (cmd === 'leave') return { name: 'leave' };
  if (cmd === 'help') return { name: 'help' };
  if (cmd === 'diag') return { name: 'diag' };
  if (cmd === 'undeafen') return { name: 'undeafen' };
  if (cmd === 'deafen') return { name: 'deafen' };
  if (cmd === 'volume' || cmd === 'vol') {
    if (!arg) return { name: 'volume', level: null };
    const n = Number(arg);
    if (!Number.isFinite(n) || n < 1 || n > 150) return { name: 'volume', level: -1 };
    return { name: 'volume', level: Math.round(n) };
  }
  return null;
}

export function formatTrackDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Live';
  const s = Math.floor(seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
