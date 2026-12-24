'use client';

import { useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface BotSettingsPayload {
  guild: {
    settings: {
      automodEnabled: boolean;
      automodConfig: {
        antiInvite?: boolean;
        maxMentions?: number;
        blockedWords?: string[];
        exemptRoleIds?: string[];
      };
      defaultScoringPresetId: string | null;
    } | null;
  };
}

export default function BotSettingsPage() {
  const { selectedGuildId } = useDashboard();
  const [loaded, setLoaded] = useState(false);
  const [automodEnabled, setAutomodEnabled] = useState(false);
  const [antiInvite, setAntiInvite] = useState(true);
  const [maxMentions, setMaxMentions] = useState(6);
  const [blockedWordsRaw, setBlockedWordsRaw] = useState('');
  const [defaultPreset, setDefaultPreset] = useState('preset_bgmi_10pt');
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedGuildId) return;
    fetch(`/api/guilds/${selectedGuildId}/settings`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: BotSettingsPayload) => {
        const s = d.guild?.settings;
        if (s) {
          setAutomodEnabled(s.automodEnabled);
          setAntiInvite(s.automodConfig?.antiInvite ?? true);
          setMaxMentions(s.automodConfig?.maxMentions ?? 6);
          setBlockedWordsRaw((s.automodConfig?.blockedWords ?? []).join(', '));
          setDefaultPreset(s.defaultScoringPresetId ?? 'preset_bgmi_10pt');
        }
        setLoaded(true);
      });
  }, [selectedGuildId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGuildId) return;
    setMsg(null);
    const blockedWords = blockedWordsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const res = await fetch(`/api/guilds/${selectedGuildId}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        automodEnabled,
        defaultScoringPresetId: defaultPreset,
        automodConfig: {
          antiInvite,
          maxMentions,
          blockedWords,
          exemptRoleIds: [],
        },
      }),
    });
    const json = await res.json();
    setMsg(res.ok ? 'Bot settings updated.' : json.error ?? 'Failed to save.');
  };

  if (!loaded) {
    return <div className="text-sm text-[#A1A1AA] font-mono">Loading bot settings...</div>;
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-xl font-semibold">Bot Settings</h1>
        <p className="text-xs text-[#A1A1AA] mt-1">
          Configure AutoMod rules, default BGMI scoring preset, and verify free-tier guarantees.
        </p>
      </div>

      <form
        onSubmit={(e) => void handleSave(e)}
        className="rounded-lg border border-[#242428] bg-[#111113] p-5 space-y-4"
      >
        <div className="flex items-center justify-between border-b border-[#242428] pb-3">
          <div>
            <div className="text-sm font-medium">AutoMod Engine</div>
            <div className="text-xs text-[#A1A1AA]">
              Automatically enforce Discord invite blocking, mention caps, and blocked words.
            </div>
          </div>
          <input
            type="checkbox"
            checked={automodEnabled}
            onChange={(e) => setAutomodEnabled(e.target.checked)}
            className="h-4 w-4 accent-[#10B981]"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={antiInvite}
              onChange={(e) => setAntiInvite(e.target.checked)}
              className="h-4 w-4 accent-[#10B981]"
            />
            <span>Block unauthorized Discord invite links</span>
          </label>

          <label className="block text-xs space-y-1">
            <span className="text-[#A1A1AA]">Max Mentions per Message</span>
            <input
              type="number"
              min={0}
              max={50}
              value={maxMentions}
              onChange={(e) => setMaxMentions(Number(e.target.value))}
              className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-1.5 text-sm"
            />
          </label>
        </div>

        <label className="block text-xs space-y-1">
          <span className="text-[#A1A1AA]">Blocked Words / Phrases (comma-separated)</span>
          <input
            value={blockedWordsRaw}
            onChange={(e) => setBlockedWordsRaw(e.target.value)}
            placeholder="hack, cheat, spamlink"
            className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm"
          />
        </label>

        <label className="block text-xs space-y-1">
          <span className="text-[#A1A1AA]">Default BGMI Scoring Preset</span>
          <select
            value={defaultPreset}
            onChange={(e) => setDefaultPreset(e.target.value)}
            className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm"
          >
            <option value="preset_bgmi_10pt">BGMI Official 10-Point</option>
            <option value="preset_bgmi_15pt">BGMI Classic 15-Point</option>
          </select>
        </label>

        <div className="flex items-center gap-4 pt-2">
          <button
            type="submit"
            className="rounded-md bg-[#10B981] px-4 py-2 text-sm font-medium text-white hover:bg-[#059669]"
          >
            Save Bot Settings
          </button>
          {msg && <span className="text-xs font-mono">{msg}</span>}
        </div>
      </form>
    </div>
  );
}
