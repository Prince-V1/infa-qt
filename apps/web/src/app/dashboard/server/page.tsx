'use client';

import { useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface GuildSettingsData {
  id: string;
  name: string;
  prefix: string;
  timezone: string;
  settings: {
    modLogChannelId: string | null;
    scrimLogChannelId: string | null;
    idpLogChannelId: string | null;
    reportChannelId: string | null;
    welcomeChannelId: string | null;
    welcomeMessage: string | null;
  } | null;
}

export default function ServerManagementPage() {
  const { selectedGuildId } = useDashboard();
  const [guild, setGuild] = useState<GuildSettingsData | null>(null);
  const [prefix, setPrefix] = useState('!');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [modLogChannelId, setModLogChannelId] = useState('');
  const [scrimLogChannelId, setScrimLogChannelId] = useState('');
  const [idpLogChannelId, setIdpLogChannelId] = useState('');
  const [reportChannelId, setReportChannelId] = useState('');
  const [welcomeChannelId, setWelcomeChannelId] = useState('');
  const [welcomeMessage, setWelcomeMessage] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedGuildId) return;
    fetch(`/api/guilds/${selectedGuildId}/settings`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: { guild: GuildSettingsData }) => {
        if (!d.guild) return;
        setGuild(d.guild);
        setPrefix(d.guild.prefix);
        setTimezone(d.guild.timezone);
        setModLogChannelId(d.guild.settings?.modLogChannelId ?? '');
        setScrimLogChannelId(d.guild.settings?.scrimLogChannelId ?? '');
        setIdpLogChannelId(d.guild.settings?.idpLogChannelId ?? '');
        setReportChannelId(d.guild.settings?.reportChannelId ?? '');
        setWelcomeChannelId(d.guild.settings?.welcomeChannelId ?? '');
        setWelcomeMessage(d.guild.settings?.welcomeMessage ?? '');
      });
  }, [selectedGuildId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGuildId) return;
    setStatusMsg(null);

    const res = await fetch(`/api/guilds/${selectedGuildId}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prefix,
        timezone,
        modLogChannelId: modLogChannelId.trim() || null,
        scrimLogChannelId: scrimLogChannelId.trim() || null,
        idpLogChannelId: idpLogChannelId.trim() || null,
        reportChannelId: reportChannelId.trim() || null,
        welcomeChannelId: welcomeChannelId.trim() || null,
        welcomeMessage: welcomeMessage.trim() || null,
      }),
    });
    const json = await res.json();
    setStatusMsg(res.ok ? 'Server settings saved.' : json.error ?? 'Failed to save settings.');
  };

  if (!guild) {
    return <div className="text-sm text-[#A1A1AA] font-mono">Loading server settings...</div>;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Server Management — {guild.name}</h1>
        <p className="text-xs text-[#A1A1AA] mt-1">
          Configure channel bindings, welcome messages, timezone, and command prefix.
        </p>
      </div>

      <form
        onSubmit={(e) => void handleSave(e)}
        className="rounded-lg border border-[#242428] bg-[#111113] p-5 space-y-4 max-w-3xl"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block text-xs space-y-1.5">
            <span className="text-[#A1A1AA]">Prefix</span>
            <input
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              maxLength={5}
              required
              className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm text-[#FAFAFA]"
            />
          </label>
          <label className="block text-xs space-y-1.5">
            <span className="text-[#A1A1AA]">IANA Timezone</span>
            <input
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              required
              className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm text-[#FAFAFA]"
            />
          </label>
          <label className="block text-xs space-y-1.5">
            <span className="text-[#A1A1AA]">Mod Log Channel ID</span>
            <input
              value={modLogChannelId}
              onChange={(e) => setModLogChannelId(e.target.value)}
              placeholder="17-20 digit Discord Channel ID"
              className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm font-mono text-[#FAFAFA]"
            />
          </label>
          <label className="block text-xs space-y-1.5">
            <span className="text-[#A1A1AA]">Scrim Log Channel ID</span>
            <input
              value={scrimLogChannelId}
              onChange={(e) => setScrimLogChannelId(e.target.value)}
              placeholder="17-20 digit Discord Channel ID"
              className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm font-mono text-[#FAFAFA]"
            />
          </label>
          <label className="block text-xs space-y-1.5">
            <span className="text-[#A1A1AA]">IDP Log Channel ID</span>
            <input
              value={idpLogChannelId}
              onChange={(e) => setIdpLogChannelId(e.target.value)}
              placeholder="17-20 digit Discord Channel ID"
              className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm font-mono text-[#FAFAFA]"
            />
          </label>
          <label className="block text-xs space-y-1.5">
            <span className="text-[#A1A1AA]">Report Channel ID</span>
            <input
              value={reportChannelId}
              onChange={(e) => setReportChannelId(e.target.value)}
              placeholder="17-20 digit Discord Channel ID"
              className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm font-mono text-[#FAFAFA]"
            />
          </label>
          <label className="block text-xs space-y-1.5">
            <span className="text-[#A1A1AA]">Welcome Channel ID</span>
            <input
              value={welcomeChannelId}
              onChange={(e) => setWelcomeChannelId(e.target.value)}
              placeholder="17-20 digit Discord Channel ID"
              className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm font-mono text-[#FAFAFA]"
            />
          </label>
        </div>

        <label className="block text-xs space-y-1.5">
          <span className="text-[#A1A1AA]">
            Welcome Message Template (supports {'{user}'}, {'{username}'}, {'{server}'},{' '}
            {'{memberCount}'})
          </span>
          <textarea
            value={welcomeMessage}
            onChange={(e) => setWelcomeMessage(e.target.value)}
            rows={3}
            className="w-full rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm text-[#FAFAFA]"
          />
        </label>

        <div className="flex items-center gap-4">
          <button
            type="submit"
            className="rounded-md bg-[#10B981] px-4 py-2 text-sm font-medium text-white hover:bg-[#059669]"
          >
            Save Server Settings
          </button>
          {statusMsg && <span className="text-xs font-mono text-[#FAFAFA]">{statusMsg}</span>}
        </div>
      </form>
    </div>
  );
}
