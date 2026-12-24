'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface TeamRow {
  id: string;
  name: string;
  tag: string | null;
  iglUserId: string;
  verified: boolean;
  matchesPlayed: number;
  wwcdCount: number;
  totalPoints: number;
  roster: Array<{ id: string; ign: string; role: string }>;
}

export default function TeamsPage() {
  const { selectedGuildId } = useDashboard();
  const [teams, setTeams] = useState<TeamRow[]>([]);

  const loadTeams = useCallback(async () => {
    if (!selectedGuildId) return;
    const res = await fetch(`/api/guilds/${selectedGuildId}/teams`, { cache: 'no-store' });
    const data = (await res.json()) as { teams: TeamRow[] };
    setTeams(data.teams ?? []);
  }, [selectedGuildId]);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  const toggleVerify = async (teamId: string, verified: boolean) => {
    if (!selectedGuildId) return;
    await fetch(`/api/guilds/${selectedGuildId}/teams`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId, verified }),
    });
    await loadTeams();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Team Management</h1>
        <p className="text-xs text-[#A1A1AA] mt-1">
          Verify competitive BGMI rosters and review team performance records.
        </p>
      </div>

      <div className="rounded-lg border border-[#242428] bg-[#111113] overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#242428] text-[#A1A1AA] font-mono">
            <tr>
              <th className="px-4 py-3">Team</th>
              <th className="px-4 py-3">IGL ID</th>
              <th className="px-4 py-3">Roster</th>
              <th className="px-4 py-3">Points / WWCD</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#242428]">
            {teams.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[#A1A1AA]">
                  No teams registered yet. Teams can register in Discord via `/team register`.
                </td>
              </tr>
            ) : (
              teams.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-3 font-medium">
                    {t.name} {t.tag ? <span className="text-[#10B981]">[{t.tag}]</span> : null}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#A1A1AA]">{t.iglUserId}</td>
                  <td className="px-4 py-3 text-[#A1A1AA]">
                    {t.roster.map((m) => m.ign).join(', ') || 'No roster'}
                  </td>
                  <td className="px-4 py-3 font-mono">
                    {t.totalPoints} pts ({t.wwcdCount} WWCD)
                  </td>
                  <td className="px-4 py-3 font-mono">
                    {t.verified ? (
                      <span className="text-green-400">VERIFIED</span>
                    ) : (
                      <span className="text-[#A1A1AA]">UNVERIFIED</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => void toggleVerify(t.id, !t.verified)}
                      className="rounded border border-[#242428] bg-[#09090B] px-2.5 py-1 hover:border-[#10B981]"
                    >
                      {t.verified ? 'Revoke' : 'Verify'}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
