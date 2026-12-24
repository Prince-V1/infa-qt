'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface TournamentItem {
  id: string;
  name: string;
  status: string;
  maxTeams: number;
  groupCount: number;
  createdAt: string;
  _count: { teams: number; matches: number };
}

export default function TournamentsPage() {
  const { selectedGuildId } = useDashboard();
  const [tournaments, setTournaments] = useState<TournamentItem[]>([]);
  const [name, setName] = useState('');
  const [maxTeams, setMaxTeams] = useState(32);
  const [groupCount, setGroupCount] = useState(2);
  const [presetKey, setPresetKey] = useState<'bgmi_10pt' | 'bgmi_15pt'>('bgmi_10pt');
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadTournaments = useCallback(async () => {
    if (!selectedGuildId) return;
    const res = await fetch(`/api/guilds/${selectedGuildId}/tournaments`, { cache: 'no-store' });
    const data = (await res.json()) as { tournaments: TournamentItem[] };
    setTournaments(data.tournaments ?? []);
  }, [selectedGuildId]);

  useEffect(() => {
    void loadTournaments();
  }, [loadTournaments]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGuildId) return;
    setFeedback(null);
    const res = await fetch(`/api/guilds/${selectedGuildId}/tournaments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, maxTeams, groupCount, presetKey }),
    });
    const json = await res.json();
    if (!res.ok) {
      setFeedback(json.error ?? 'Failed to create tournament.');
      return;
    }
    setName('');
    setFeedback('Tournament created with groups and scoring rules.');
    await loadTournaments();
  };

  const setStatus = async (tournamentId: string, status: string) => {
    if (!selectedGuildId) return;
    await fetch(`/api/guilds/${selectedGuildId}/tournaments/${tournamentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    await loadTournaments();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Tournaments</h1>
        <p className="text-xs text-[#A1A1AA] mt-1">
          Configure multi-group BGMI tournaments with custom placement and finish scoring.
        </p>
      </div>

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="rounded-lg border border-[#242428] bg-[#111113] p-5 space-y-4"
      >
        <h2 className="text-sm font-semibold">Create Tournament</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Tournament Name"
            required
            className="rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm"
          />
          <input
            type="number"
            min={2}
            max={512}
            value={maxTeams}
            onChange={(e) => setMaxTeams(Number(e.target.value))}
            required
            className="rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm"
          />
          <input
            type="number"
            min={1}
            max={32}
            value={groupCount}
            onChange={(e) => setGroupCount(Number(e.target.value))}
            required
            className="rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm"
          />
          <select
            value={presetKey}
            onChange={(e) => setPresetKey(e.target.value as 'bgmi_10pt' | 'bgmi_15pt')}
            className="rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm"
          >
            <option value="bgmi_10pt">BGMI Official 10-Point</option>
            <option value="bgmi_15pt">BGMI Classic 15-Point</option>
          </select>
        </div>
        <div className="flex items-center gap-4">
          <button
            type="submit"
            className="rounded-md bg-[#10B981] px-4 py-2 text-sm font-medium text-white hover:bg-[#059669]"
          >
            Create Tournament
          </button>
          {feedback && <span className="text-xs font-mono">{feedback}</span>}
        </div>
      </form>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {tournaments.length === 0 ? (
          <div className="rounded-lg border border-[#242428] bg-[#111113] p-6 text-xs text-[#A1A1AA]">
            No tournaments found in this server.
          </div>
        ) : (
          tournaments.map((t) => (
            <div
              key={t.id}
              className="rounded-lg border border-[#242428] bg-[#111113] p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-sm">{t.name}</h3>
                <span className="font-mono text-xs text-[#10B981]">{t.status}</span>
              </div>
              <div className="text-xs font-mono text-[#A1A1AA]">
                Teams: {t._count.teams}/{t.maxTeams} • Groups: {t.groupCount} • Matches:{' '}
                {t._count.matches}
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                {(['OPEN', 'CLOSED', 'ONGOING', 'COMPLETED'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => void setStatus(t.id, st)}
                    className="rounded border border-[#242428] bg-[#09090B] px-2.5 py-1 hover:border-[#10B981]"
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
