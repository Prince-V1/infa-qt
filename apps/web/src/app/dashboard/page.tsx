'use client';

import { useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface OverviewPayload {
  guild: { name: string; timezone: string; prefix: string };
  metrics: {
    openScrims: number;
    totalScrims: number;
    totalRegistrations: number;
    totalTournaments: number;
    totalTeams: number;
    verifiedTeams: number;
    totalPlayers: number;
    openReports: number;
    pendingVerifications: number;
    avgFillRate: number;
  };
  recentScrims: Array<{
    id: string;
    name: string;
    status: string;
    maxSlots: number;
    scheduledAt: string;
    _count: { registrations: number };
  }>;
  recentLogs: Array<{
    id: string;
    action: string;
    module: string;
    actorId: string;
    createdAt: string;
  }>;
}

export default function OverviewPage() {
  const { selectedGuildId } = useDashboard();
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedGuildId) return;
    setError(null);
    fetch(`/api/guilds/${selectedGuildId}/overview`, { cache: 'no-store' })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? 'Failed to load overview');
        setData(json as OverviewPayload);
      })
      .catch((err: Error) => setError(err.message));
  }, [selectedGuildId]);

  if (error) {
    return <div className="text-sm text-red-400">{error}</div>;
  }
  if (!data) {
    return <div className="text-sm text-[#A1A1AA] font-mono">Loading server telemetry...</div>;
  }

  const cards = [
    { label: 'Open Scrims', value: data.metrics.openScrims, sub: `${data.metrics.totalScrims} total` },
    { label: 'Confirmed Scrim Slots', value: data.metrics.totalRegistrations, sub: `${data.metrics.avgFillRate}% avg fill` },
    { label: 'Tournaments', value: data.metrics.totalTournaments, sub: 'Multi-group engine' },
    { label: 'Team Profiles', value: data.metrics.totalTeams, sub: `${data.metrics.verifiedTeams} verified` },
    { label: 'Player Profiles', value: data.metrics.totalPlayers, sub: 'Active roster pool' },
    { label: 'Open Reports', value: data.metrics.openReports, sub: `${data.metrics.pendingVerifications} OCR pending` },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{data.guild.name} — Overview</h1>
        <p className="text-xs text-[#A1A1AA] font-mono mt-1">
          TZ: {data.guild.timezone} • Prefix: {data.guild.prefix} • Live PostgreSQL Telemetry
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-lg border border-[#242428] bg-[#111113] p-4">
            <div className="text-xs text-[#A1A1AA]">{c.label}</div>
            <div className="mt-2 text-2xl font-semibold font-mono text-[#FAFAFA]">{c.value}</div>
            <div className="mt-1 text-[11px] text-[#10B981] font-mono">{c.sub}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-5">
          <h2 className="text-sm font-semibold mb-3">Recent Scrims</h2>
          {data.recentScrims.length === 0 ? (
            <p className="text-xs text-[#A1A1AA]">No scrims created yet.</p>
          ) : (
            <div className="space-y-2.5">
              {data.recentScrims.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between border border-[#242428] bg-[#09090B] rounded px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-medium text-[#FAFAFA]">{s.name}</div>
                    <div className="text-[#A1A1AA] font-mono">
                      {new Date(s.scheduledAt).toLocaleString()}
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <span className="text-[#10B981]">{s.status}</span>
                    <div className="text-[#A1A1AA]">
                      {s._count.registrations}/{s.maxSlots}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[#242428] bg-[#111113] p-5">
          <h2 className="text-sm font-semibold mb-3">Recent Activity</h2>
          {data.recentLogs.length === 0 ? (
            <p className="text-xs text-[#A1A1AA]">No audit logs recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {data.recentLogs.map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between border border-[#242428] bg-[#09090B] rounded px-3 py-2 text-xs"
                >
                  <div className="font-mono">
                    <span className="text-[#10B981]">[{log.module}]</span> {log.action}
                  </div>
                  <div className="text-[#A1A1AA] font-mono">
                    {new Date(log.createdAt).toLocaleTimeString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
