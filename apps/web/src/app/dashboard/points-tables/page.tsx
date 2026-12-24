'use client';

import { useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface PointsTableData {
  id: string;
  title: string;
  createdAt: string;
  entries: Array<{
    id: string;
    rank: number;
    teamName: string;
    wwcdCount: number;
    totalPlacementPoints: number;
    totalFinishPoints: number;
    adjustmentPoints: number;
    totalPoints: number;
    matchScores: unknown[];
  }>;
}

export default function PointsTablesPage() {
  const { selectedGuildId } = useDashboard();
  const [tables, setTables] = useState<PointsTableData[]>([]);

  useEffect(() => {
    if (!selectedGuildId) return;
    fetch(`/api/guilds/${selectedGuildId}/points-tables`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: { tables: PointsTableData[] }) => setTables(d.tables ?? []));
  }, [selectedGuildId]);

  const exportCsv = (table: PointsTableData) => {
    const header = ['Rank', 'Team', 'MP', 'WWCD', 'PlacementPts', 'FinishPts', 'Adjustment', 'Total'];
    const rows = table.entries.map((e) => [
      e.rank,
      `"${e.teamName.replaceAll('"', '""')}"`,
      Array.isArray(e.matchScores) ? e.matchScores.length : 0,
      e.wwcdCount,
      e.totalPlacementPoints,
      e.totalFinishPoints,
      e.adjustmentPoints,
      e.totalPoints,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${table.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Points Tables</h1>
        <p className="text-xs text-[#A1A1AA] mt-1">
          View automatically sorted BGMI points tables and export official standings as CSV.
        </p>
      </div>

      {tables.length === 0 ? (
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-6 text-xs text-[#A1A1AA]">
          No points tables generated yet. Create one in Discord with `/ptmaker create`.
        </div>
      ) : (
        <div className="space-y-6">
          {tables.map((t) => (
            <div key={t.id} className="rounded-lg border border-[#242428] bg-[#111113] p-5 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold">{t.title}</h2>
                  <p className="text-[11px] font-mono text-[#A1A1AA]">
                    {t.entries.length} teams • Created {new Date(t.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => exportCsv(t)}
                  className="rounded border border-[#242428] bg-[#09090B] px-3 py-1.5 text-xs hover:border-[#10B981]"
                >
                  Export CSV
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="border-b border-[#242428] text-[#A1A1AA]">
                    <tr>
                      <th className="py-2 pr-4">RK</th>
                      <th className="py-2 pr-4">TEAM</th>
                      <th className="py-2 pr-4">WWCD</th>
                      <th className="py-2 pr-4">PLAC</th>
                      <th className="py-2 pr-4">FIN</th>
                      <th className="py-2 pr-4">ADJ</th>
                      <th className="py-2">TOT</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#242428]">
                    {t.entries.map((e) => (
                      <tr key={e.id}>
                        <td className="py-2 pr-4 text-[#10B981]">#{e.rank}</td>
                        <td className="py-2 pr-4 font-sans font-medium">{e.teamName}</td>
                        <td className="py-2 pr-4">{e.wwcdCount}</td>
                        <td className="py-2 pr-4">{e.totalPlacementPoints}</td>
                        <td className="py-2 pr-4">{e.totalFinishPoints}</td>
                        <td className="py-2 pr-4">{e.adjustmentPoints}</td>
                        <td className="py-2 font-semibold">{e.totalPoints}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
