'use client';

import { useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface AnalyticsOverview {
  metrics: {
    openScrims: number;
    totalScrims: number;
    totalRegistrations: number;
    totalTournaments: number;
    totalTeams: number;
    verifiedTeams: number;
    totalPlayers: number;
    openReports: number;
    resolvedReports: number;
    pendingVerifications: number;
    avgFillRate: number;
  };
}

export default function AnalyticsPage() {
  const { selectedGuildId } = useDashboard();
  const [data, setData] = useState<AnalyticsOverview | null>(null);

  useEffect(() => {
    if (!selectedGuildId) return;
    fetch(`/api/guilds/${selectedGuildId}/overview`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: AnalyticsOverview) => setData(d));
  }, [selectedGuildId]);

  if (!data) {
    return <div className="text-sm text-[#A1A1AA] font-mono">Computing analytics...</div>;
  }

  const m = data.metrics;
  const totalReports = m.openReports + m.resolvedReports;
  const reportResolutionPct =
    totalReports > 0 ? Math.round((m.resolvedReports / totalReports) * 100) : 100;
  const teamVerifyPct =
    m.totalTeams > 0 ? Math.round((m.verifiedTeams / m.totalTeams) * 100) : 0;

  const bars = [
    { label: 'Average Scrim Slot Fill Rate', pct: m.avgFillRate, detail: `${m.totalRegistrations} confirmed teams` },
    { label: 'Verified Team Coverage', pct: teamVerifyPct, detail: `${m.verifiedTeams}/${m.totalTeams} teams verified` },
    { label: 'Report Resolution Rate', pct: reportResolutionPct, detail: `${m.resolvedReports}/${totalReports} resolved` },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Analytics</h1>
        <p className="text-xs text-[#A1A1AA] mt-1">
          Real-time operational metrics computed directly from PostgreSQL records.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-4">
          <div className="text-xs text-[#A1A1AA]">Total Scrims</div>
          <div className="mt-2 text-2xl font-mono font-semibold">{m.totalScrims}</div>
        </div>
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-4">
          <div className="text-xs text-[#A1A1AA]">Tournaments</div>
          <div className="mt-2 text-2xl font-mono font-semibold">{m.totalTournaments}</div>
        </div>
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-4">
          <div className="text-xs text-[#A1A1AA]">Registered Players</div>
          <div className="mt-2 text-2xl font-mono font-semibold">{m.totalPlayers}</div>
        </div>
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-4">
          <div className="text-xs text-[#A1A1AA]">Pending OCR Reviews</div>
          <div className="mt-2 text-2xl font-mono font-semibold text-[#10B981]">
            {m.pendingVerifications}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-[#242428] bg-[#111113] p-5 space-y-5">
        <h2 className="text-sm font-semibold">Operational Efficiency</h2>
        {bars.map((b) => (
          <div key={b.label} className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <span>{b.label}</span>
              <span className="font-mono text-[#A1A1AA]">
                {b.pct}% ({b.detail})
              </span>
            </div>
            <div className="h-2 w-full rounded bg-[#09090B] border border-[#242428] overflow-hidden">
              <div
                className="h-full bg-[#10B981]"
                style={{ width: `${Math.min(100, Math.max(0, b.pct))}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
