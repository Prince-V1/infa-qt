'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface ScrimItem {
  id: string;
  name: string;
  status: string;
  maxSlots: number;
  reservedSlotsCount: number;
  scheduledAt: string;
  regClosesAt: string;
  _count: { registrations: number };
  slots: Array<{
    id: string;
    slotNumber: number;
    status: string;
    reservedLabel: string | null;
    registration: { teamName: string; iglDiscordId: string } | null;
  }>;
}

export default function ScrimsPage() {
  const { selectedGuildId } = useDashboard();
  const [scrims, setScrims] = useState<ScrimItem[]>([]);
  const [selectedScrimId, setSelectedScrimId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [maxSlots, setMaxSlots] = useState(20);
  const [reservedSlotsCount, setReservedSlotsCount] = useState(0);
  const [registrationChannelId, setRegistrationChannelId] = useState('');
  const [slotlistChannelId, setSlotlistChannelId] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [regClosesAt, setRegClosesAt] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadScrims = useCallback(async () => {
    if (!selectedGuildId) return;
    const res = await fetch(`/api/guilds/${selectedGuildId}/scrims`, { cache: 'no-store' });
    const data = (await res.json()) as { scrims: ScrimItem[] };
    setScrims(data.scrims ?? []);
  }, [selectedGuildId]);

  useEffect(() => {
    void loadScrims();
  }, [loadScrims]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGuildId) return;
    setFeedback(null);

    const res = await fetch(`/api/guilds/${selectedGuildId}/scrims`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        maxSlots,
        reservedSlotsCount,
        registrationChannelId,
        slotlistChannelId,
        scheduledAt: new Date(scheduledAt).toISOString(),
        regClosesAt: new Date(regClosesAt).toISOString(),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setFeedback(json.error ?? 'Failed to create scrim.');
      return;
    }
    setName('');
    setFeedback('Scrim created successfully.');
    await loadScrims();
  };

  const updateStatus = async (scrimId: string, status: string) => {
    if (!selectedGuildId) return;
    await fetch(`/api/guilds/${selectedGuildId}/scrims/${scrimId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    await loadScrims();
  };

  const deleteScrim = async (scrimId: string) => {
    if (!selectedGuildId) return;
    await fetch(`/api/guilds/${selectedGuildId}/scrims/${scrimId}`, { method: 'DELETE' });
    if (selectedScrimId === scrimId) setSelectedScrimId(null);
    await loadScrims();
  };

  const inspected = scrims.find((s) => s.id === selectedScrimId) ?? scrims[0] ?? null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Scrims Management</h1>
        <p className="text-xs text-[#A1A1AA] mt-1">
          Create scrims, inspect live slot allocations, and control lobby states.
        </p>
      </div>

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="rounded-lg border border-[#242428] bg-[#111113] p-5 space-y-4"
      >
        <h2 className="text-sm font-semibold">Create Scrim Lobby</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Scrim Name (e.g. T1 Nightly 9PM)"
            required
            className="rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm"
          />
          <input
            type="number"
            min={2}
            max={100}
            value={maxSlots}
            onChange={(e) => setMaxSlots(Number(e.target.value))}
            placeholder="Max Slots"
            required
            className="rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm"
          />
          <input
            type="number"
            min={0}
            max={50}
            value={reservedSlotsCount}
            onChange={(e) => setReservedSlotsCount(Number(e.target.value))}
            placeholder="Reserved Slots"
            className="rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm"
          />
          <input
            value={registrationChannelId}
            onChange={(e) => setRegistrationChannelId(e.target.value)}
            placeholder="Registration Channel ID"
            required
            className="rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm font-mono"
          />
          <input
            value={slotlistChannelId}
            onChange={(e) => setSlotlistChannelId(e.target.value)}
            placeholder="Slotlist Channel ID"
            required
            className="rounded border border-[#242428] bg-[#09090B] px-3 py-2 text-sm font-mono"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="datetime-local"
              value={regClosesAt}
              onChange={(e) => setRegClosesAt(e.target.value)}
              required
              title="Registration Close Time"
              className="rounded border border-[#242428] bg-[#09090B] px-2 py-2 text-xs"
            />
            <input
              type="datetime-local"
              value={scheduledAt}
              onChange={(e) => setScheduledAt(e.target.value)}
              required
              title="Match Start Time"
              className="rounded border border-[#242428] bg-[#09090B] px-2 py-2 text-xs"
            />
          </div>
        </div>
        <div className="flex items-center gap-4">
          <button
            type="submit"
            className="rounded-md bg-[#10B981] px-4 py-2 text-sm font-medium text-white hover:bg-[#059669]"
          >
            Create Scrim
          </button>
          {feedback && <span className="text-xs font-mono text-[#FAFAFA]">{feedback}</span>}
        </div>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-5 space-y-3">
          <h2 className="text-sm font-semibold">Active & Past Scrims ({scrims.length})</h2>
          {scrims.length === 0 ? (
            <p className="text-xs text-[#A1A1AA]">No scrims found for this server.</p>
          ) : (
            <div className="space-y-2.5">
              {scrims.map((s) => (
                <div
                  key={s.id}
                  className={`rounded border p-3 text-xs flex flex-col gap-2 cursor-pointer ${
                    inspected?.id === s.id
                      ? 'border-[#10B981] bg-[#09090B]'
                      : 'border-[#242428] bg-[#09090B]'
                  }`}
                  onClick={() => setSelectedScrimId(s.id)}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-sm">{s.name}</span>
                    <span className="font-mono text-[#10B981]">{s.status}</span>
                  </div>
                  <div className="text-[#A1A1AA] font-mono">
                    {s._count.registrations}/{s.maxSlots} filled •{' '}
                    {new Date(s.scheduledAt).toLocaleString()}
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => void updateStatus(s.id, 'OPEN')}
                      className="rounded border border-[#242428] px-2 py-1 hover:border-[#10B981]"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => void updateStatus(s.id, 'CLOSED')}
                      className="rounded border border-[#242428] px-2 py-1 hover:border-[#10B981]"
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      onClick={() => void updateStatus(s.id, 'COMPLETED')}
                      className="rounded border border-[#242428] px-2 py-1 hover:border-[#10B981]"
                    >
                      Complete
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteScrim(s.id)}
                      className="rounded border border-red-900/60 text-red-400 px-2 py-1 hover:bg-red-950/40"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[#242428] bg-[#111113] p-5">
          <h2 className="text-sm font-semibold mb-3">
            Slotlist Inspector {inspected ? `— ${inspected.name}` : ''}
          </h2>
          {!inspected ? (
            <p className="text-xs text-[#A1A1AA]">Select a scrim to view its slots.</p>
          ) : (
            <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1">
              {inspected.slots.map((slot) => (
                <div
                  key={slot.id}
                  className="flex items-center justify-between rounded border border-[#242428] bg-[#09090B] px-3 py-1.5 text-xs font-mono"
                >
                  <span>#{String(slot.slotNumber).padStart(2, '0')}</span>
                  <span className="text-[#FAFAFA]">
                    {slot.registration?.teamName ?? slot.reservedLabel ?? 'OPEN'}
                  </span>
                  <span
                    className={
                      slot.status === 'CONFIRMED'
                        ? 'text-green-400'
                        : slot.status === 'RESERVED'
                          ? 'text-amber-400'
                          : 'text-[#A1A1AA]'
                    }
                  >
                    {slot.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
