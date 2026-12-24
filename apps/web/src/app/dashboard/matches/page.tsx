'use client';

import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useDashboard } from '@/components/DashboardProvider';

interface MatchRow {
  id: string;
  matchNumber: number;
  mapName: string | null;
  status: string;
  scheduledAt: string | null;
  tournament: { id: string; name: string };
  results: Array<{
    id: string;
    placement: number;
    finishes: number;
    totalPoints: number;
    team: { teamName: string };
  }>;
}

export default function MatchesPage() {
  const { selectedGuildId } = useDashboard();
  const [matches, setMatches] = useState<MatchRow[]>([]);
  const [tournaments, setTournaments] = useState<Array<{ id: string; name: string }>>([]);
  const [tournamentId, setTournamentId] = useState('');
  const [matchNumber, setMatchNumber] = useState('1');
  const [mapName, setMapName] = useState('Erangel');
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!selectedGuildId) return;
    const res = await fetch(`/api/guilds/${selectedGuildId}/matches`);
    if (!res.ok) return;
    const data = (await res.json()) as {
      matches: MatchRow[];
      tournaments: Array<{ id: string; name: string }>;
    };
    setMatches(data.matches);
    setTournaments(data.tournaments);
    if (!tournamentId && data.tournaments[0]) setTournamentId(data.tournaments[0].id);
  }, [selectedGuildId, tournamentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const createMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGuildId || !tournamentId) return;
    const res = await fetch(`/api/guilds/${selectedGuildId}/matches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tournamentId,
        matchNumber: Number(matchNumber),
        mapName,
      }),
    });
    if (res.ok) {
      setMsg('Match scheduled.');
      await load();
    } else {
      const err = (await res.json()) as { error?: string };
      setMsg(err.error ?? 'Failed to schedule match.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Matches</h1>
        <p className="text-sm text-[#A1A1AA]">
          Schedule BGMI tournament matches and inspect submitted placement and finish results.
        </p>
      </div>

      <form
        onSubmit={createMatch}
        className="rounded-lg border border-[#242428] bg-[#111113] p-4 flex flex-wrap items-center gap-3"
      >
        <select
          value={tournamentId}
          onChange={(e) => setTournamentId(e.target.value)}
          className="rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
        >
          {tournaments.length === 0 ? (
            <option value="">No tournaments created</option>
          ) : (
            tournaments.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))
          )}
        </select>
        <input
          type="number"
          min={1}
          value={matchNumber}
          onChange={(e) => setMatchNumber(e.target.value)}
          placeholder="Match #"
          className="w-24 rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
        />
        <select
          value={mapName}
          onChange={(e) => setMapName(e.target.value)}
          className="rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
        >
          <option value="Erangel">Erangel</option>
          <option value="Miramar">Miramar</option>
          <option value="Sanhok">Sanhok</option>
          <option value="Vikendi">Vikendi</option>
          <option value="Rondo">Rondo</option>
        </select>
        <button
          type="submit"
          disabled={!tournamentId}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#10B981] px-4 py-2 text-xs font-medium text-[#09090B] hover:bg-[#059669] disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" /> Create Match
        </button>
        {msg && <span className="text-xs text-[#10B981]">{msg}</span>}
      </form>

      {matches.length === 0 ? (
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-8 text-center text-sm text-[#71717A]">
          No matches scheduled yet.
        </div>
      ) : (
        <div className="space-y-4">
          {matches.map((m) => (
            <div key={m.id} className="rounded-lg border border-[#242428] bg-[#111113] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <span className="font-semibold text-sm">
                    {m.tournament.name} — Match #{m.matchNumber}
                  </span>
                  <span className="ml-2 text-xs text-[#10B981] font-mono">{m.mapName ?? 'TBD'}</span>
                </div>
                <span className="text-[11px] font-mono uppercase px-2 py-0.5 rounded border border-[#242428] bg-[#141416] text-[#A1A1AA]">
                  {m.status}
                </span>
              </div>

              {m.results.length === 0 ? (
                <p className="text-xs text-[#71717A]">
                  No results submitted yet. Use <code>/tournament</code> or <code>/ssverify</code> in Discord.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-[#71717A] border-b border-[#242428]">
                      <tr>
                        <th className="py-1.5 pr-4">Place</th>
                        <th className="py-1.5 pr-4">Team</th>
                        <th className="py-1.5 pr-4">Finishes</th>
                        <th className="py-1.5">Total Pts</th>
                      </tr>
                    </thead>
                    <tbody>
                      {m.results.map((r) => (
                        <tr key={r.id} className="border-b border-[#242428]/50">
                          <td className="py-1.5 pr-4 font-mono">#{r.placement}</td>
                          <td className="py-1.5 pr-4 font-medium">{r.team.teamName}</td>
                          <td className="py-1.5 pr-4">{r.finishes}</td>
                          <td className="py-1.5 font-mono text-[#10B981]">{r.totalPoints}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
