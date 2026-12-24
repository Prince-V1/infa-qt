'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface PlayerRow {
  id: string;
  userId: string;
  ign: string;
  inGameId: string | null;
  matchesPlayed: number;
  totalFinishes: number;
  wwcdCount: number;
  totalPoints: number;
  verified: boolean;
  user: { username: string; globalName: string | null };
}

export default function PlayersPage() {
  const { selectedGuildId } = useDashboard();
  const [players, setPlayers] = useState<PlayerRow[]>([]);

  const loadPlayers = useCallback(async () => {
    if (!selectedGuildId) return;
    const res = await fetch(`/api/guilds/${selectedGuildId}/players`, { cache: 'no-store' });
    const data = (await res.json()) as { players: PlayerRow[] };
    setPlayers(data.players ?? []);
  }, [selectedGuildId]);

  useEffect(() => {
    void loadPlayers();
  }, [loadPlayers]);

  const toggleVerify = async (profileId: string, verified: boolean) => {
    if (!selectedGuildId) return;
    await fetch(`/api/guilds/${selectedGuildId}/players`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId, verified }),
    });
    await loadPlayers();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Player Management</h1>
        <p className="text-xs text-[#A1A1AA] mt-1">
          Inspect BGMI player IGNs, Character IDs, finishes, and verification badges.
        </p>
      </div>

      <div className="rounded-lg border border-[#242428] bg-[#111113] overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#242428] text-[#A1A1AA] font-mono">
            <tr>
              <th className="px-4 py-3">IGN</th>
              <th className="px-4 py-3">Discord</th>
              <th className="px-4 py-3">BGMI ID</th>
              <th className="px-4 py-3">Finishes / Points</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#242428]">
            {players.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[#A1A1AA]">
                  No player profiles found. Players can register in Discord via `/player register`.
                </td>
              </tr>
            ) : (
              players.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-3 font-medium">{p.ign}</td>
                  <td className="px-4 py-3 text-[#A1A1AA]">
                    {p.user?.globalName ?? p.user?.username ?? p.userId}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#A1A1AA]">{p.inGameId ?? '—'}</td>
                  <td className="px-4 py-3 font-mono">
                    {p.totalFinishes} finishes • {p.totalPoints} pts
                  </td>
                  <td className="px-4 py-3 font-mono">
                    {p.verified ? (
                      <span className="text-green-400">VERIFIED</span>
                    ) : (
                      <span className="text-[#A1A1AA]">UNVERIFIED</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => void toggleVerify(p.id, !p.verified)}
                      className="rounded border border-[#242428] bg-[#09090B] px-2.5 py-1 hover:border-[#10B981]"
                    >
                      {p.verified ? 'Revoke' : 'Verify'}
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
