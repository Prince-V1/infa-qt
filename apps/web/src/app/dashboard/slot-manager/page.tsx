'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpCircle,
  Download,
  FileSpreadsheet,
  Image as ImageIcon,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Square,
  Trash2,
  Unlock,
  UserPlus,
} from 'lucide-react';
import { useDashboard } from '@/components/DashboardProvider';

interface ScrimSummary {
  id: string;
  name: string;
  status: string;
  maxSlots: number;
  scheduledAt: string;
}

interface SlotRow {
  id: string;
  slotNumber: number;
  status: string;
  isReserved: boolean;
  isLocked: boolean;
  reservedLabel: string | null;
  registration: {
    id: string;
    teamName: string;
    iglDiscordId: string;
    roster: unknown;
  } | null;
}

interface WaitlistRow {
  id: string;
  teamName: string;
  iglDiscordId: string;
  position: number;
  priority: boolean;
  createdAt: string;
}

interface AuditRow {
  id: string;
  slotNumber: number | null;
  action: string;
  actorId: string;
  teamName: string | null;
  createdAt: string;
}

interface SlotView {
  scrim: ScrimSummary & { timezone: string };
  slots: SlotRow[];
  waitlist: WaitlistRow[];
  auditLogs: AuditRow[];
  counts: {
    total: number;
    confirmed: number;
    reserved: number;
    locked: number;
    available: number;
    waitlisted: number;
  };
}

export default function SlotManagerPage() {
  const { selectedGuildId } = useDashboard();
  const [scrims, setScrims] = useState<ScrimSummary[]>([]);
  const [selectedScrimId, setSelectedScrimId] = useState<string>('');
  const [view, setView] = useState<SlotView | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'CONFIRMED' | 'AVAILABLE' | 'RESERVED' | 'LOCKED'>('ALL');
  const [dragFrom, setDragFrom] = useState<number | null>(null);

  // Assign / Reserve modal state
  const [activeSlot, setActiveSlot] = useState<SlotRow | null>(null);
  const [modalMode, setModalMode] = useState<'ASSIGN' | 'RESERVE' | 'EDIT' | null>(null);
  const [teamName, setTeamName] = useState('');
  const [iglId, setIglId] = useState('');
  const [reserveLabel, setReserveLabel] = useState('');
  const [reserveExpires, setReserveExpires] = useState('60');

  // Waitlist form
  const [wlTeam, setWlTeam] = useState('');
  const [wlIgl, setWlIgl] = useState('');
  const [wlPriority, setWlPriority] = useState(false);

  const loadScrims = useCallback(async () => {
    if (!selectedGuildId) return;
    const res = await fetch(`/api/guilds/${selectedGuildId}/scrims`);
    if (!res.ok) return;
    const data = (await res.json()) as { scrims?: ScrimSummary[] };
    const list = data.scrims ?? [];
    setScrims(list);
    if (!selectedScrimId && list[0]) {
      setSelectedScrimId(list[0].id);
    }
  }, [selectedGuildId, selectedScrimId]);

  const loadView = useCallback(async () => {
    if (!selectedGuildId || !selectedScrimId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/guilds/${selectedGuildId}/slots/${selectedScrimId}`);
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        setMessage({ type: 'err', text: err.error ?? 'Failed to load slots.' });
        return;
      }
      setView((await res.json()) as SlotView);
    } finally {
      setLoading(false);
    }
  }, [selectedGuildId, selectedScrimId]);

  useEffect(() => {
    void loadScrims();
  }, [loadScrims]);

  useEffect(() => {
    void loadView();
  }, [loadView]);

  const runAction = async (payload: Record<string, unknown>) => {
    if (!selectedGuildId || !selectedScrimId) return;
    setMessage(null);
    const res = await fetch(`/api/guilds/${selectedGuildId}/slots/${selectedScrimId}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    if (!res.ok) {
      setMessage({ type: 'err', text: data.error ?? 'Action failed.' });
    } else {
      setMessage({ type: 'ok', text: data.message ?? 'Updated.' });
      await loadView();
    }
  };

  const filteredSlots = useMemo(() => {
    if (!view) return [];
    const q = search.trim().toLowerCase();
    return view.slots.filter((s) => {
      if (filter === 'CONFIRMED' && s.status !== 'CONFIRMED') return false;
      if (filter === 'AVAILABLE' && !(s.status === 'AVAILABLE' && !s.isLocked)) return false;
      if (filter === 'RESERVED' && s.status !== 'RESERVED') return false;
      if (filter === 'LOCKED' && !(s.isLocked || s.status === 'LOCKED')) return false;
      if (!q) return true;
      return (
        String(s.slotNumber).includes(q) ||
        (s.registration?.teamName.toLowerCase().includes(q) ?? false) ||
        (s.reservedLabel?.toLowerCase().includes(q) ?? false) ||
        (s.registration?.iglDiscordId.includes(q) ?? false)
      );
    });
  }, [view, search, filter]);

  const exportUrl = (format: 'csv' | 'xlsx' | 'png') =>
    `/api/guilds/${selectedGuildId}/slots/${selectedScrimId}/export?format=${format}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Slot Manager</h1>
          <p className="text-sm text-[#A1A1AA]">
            Drag and drop slots to swap, lock VIP seats, manage waitlists, and export slot lists.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedScrimId}
            onChange={(e) => setSelectedScrimId(e.target.value)}
            className="rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm text-[#FAFAFA] focus:border-[#10B981] focus:outline-none"
          >
            {scrims.length === 0 ? (
              <option value="">No scrims created yet</option>
            ) : (
              scrims.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.maxSlots} slots)
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            onClick={() => void loadView()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-xs text-[#A1A1AA] hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {message && (
        <div
          className={`rounded-md border px-4 py-2.5 text-sm ${
            message.type === 'ok'
              ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
              : 'border-red-500/40 bg-red-500/10 text-red-300'
          }`}
        >
          {message.text}
        </div>
      )}

      {!view ? (
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-8 text-center text-sm text-[#A1A1AA]">
          Create a scrim first in the Scrims page or via <code>/slot create</code> in Discord to manage slots here.
        </div>
      ) : (
        <>
          {/* Stats & Status Controls */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Total', val: view.counts.total, accent: 'text-[#FAFAFA]' },
              { label: 'Filled', val: view.counts.confirmed, accent: 'text-[#10B981]' },
              { label: 'Available', val: view.counts.available, accent: 'text-[#A1A1AA]' },
              { label: 'Reserved', val: view.counts.reserved, accent: 'text-amber-400' },
              { label: 'Locked', val: view.counts.locked, accent: 'text-red-400' },
              { label: 'Waitlisted', val: view.counts.waitlisted, accent: 'text-[#FAFAFA]' },
            ].map((s) => (
              <div key={s.label} className="rounded-md border border-[#242428] bg-[#111113] px-4 py-3">
                <div className="text-[11px] uppercase tracking-wider text-[#71717A] font-mono">
                  {s.label}
                </div>
                <div className={`mt-1 text-2xl font-semibold tabular-nums ${s.accent}`}>{s.val}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 rounded-lg border border-[#242428] bg-[#111113] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-mono uppercase text-[#71717A] mr-1">Registration:</span>
              <button
                type="button"
                onClick={() => void runAction({ type: 'STATUS', status: 'OPEN' })}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-xs border ${
                  view.scrim.status === 'OPEN'
                    ? 'border-[#10B981] bg-[#10B981]/15 text-[#10B981]'
                    : 'border-[#242428] text-[#A1A1AA] hover:text-white'
                }`}
              >
                <Play className="h-3 w-3" /> Open
              </button>
              <button
                type="button"
                onClick={() => void runAction({ type: 'STATUS', status: 'PAUSED' })}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-xs border ${
                  view.scrim.status === 'PAUSED'
                    ? 'border-amber-500 bg-amber-500/15 text-amber-400'
                    : 'border-[#242428] text-[#A1A1AA] hover:text-white'
                }`}
              >
                <Pause className="h-3 w-3" /> Pause
              </button>
              <button
                type="button"
                onClick={() => void runAction({ type: 'STATUS', status: 'CLOSED' })}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-xs border ${
                  view.scrim.status === 'CLOSED'
                    ? 'border-red-500 bg-red-500/15 text-red-400'
                    : 'border-[#242428] text-[#A1A1AA] hover:text-white'
                }`}
              >
                <Square className="h-3 w-3" /> Close
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <a
                href={exportUrl('csv')}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#242428] bg-[#141416] px-3 py-1.5 text-xs text-[#FAFAFA] hover:border-[#10B981]"
              >
                <Download className="h-3.5 w-3.5 text-[#10B981]" /> CSV
              </a>
              <a
                href={exportUrl('xlsx')}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#242428] bg-[#141416] px-3 py-1.5 text-xs text-[#FAFAFA] hover:border-[#10B981]"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-[#10B981]" /> Excel
              </a>
              <a
                href={exportUrl('png')}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#242428] bg-[#141416] px-3 py-1.5 text-xs text-[#FAFAFA] hover:border-[#10B981]"
              >
                <ImageIcon className="h-3.5 w-3.5 text-[#10B981]" /> PNG Image
              </a>
            </div>
          </div>

          {/* Search & Filter */}
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="h-4 w-4 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search slot #, team name, or Discord ID..."
                className="w-full rounded-md border border-[#242428] bg-[#141416] pl-9 pr-3 py-2 text-sm text-[#FAFAFA] focus:border-[#10B981] focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(['ALL', 'CONFIRMED', 'AVAILABLE', 'RESERVED', 'LOCKED'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={`px-3 py-1.5 rounded-md text-xs font-mono border ${
                    filter === f
                      ? 'border-[#10B981] bg-[#10B981]/10 text-[#10B981]'
                      : 'border-[#242428] bg-[#111113] text-[#A1A1AA]'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          {/* Interactive Drag-and-Drop Slot Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {filteredSlots.map((slot) => {
              const filled = slot.status === 'CONFIRMED' && slot.registration;
              const reserved = slot.status === 'RESERVED';
              const locked = slot.isLocked || slot.status === 'LOCKED';

              return (
                <div
                  key={slot.id}
                  draggable={!locked}
                  onDragStart={() => setDragFrom(slot.slotNumber)}
                  onDragOver={(e) => {
                    if (!locked) e.preventDefault();
                  }}
                  onDrop={() => {
                    if (dragFrom !== null && dragFrom !== slot.slotNumber && !locked) {
                      void runAction({ type: 'SWAP', slotA: dragFrom, slotB: slot.slotNumber });
                    }
                    setDragFrom(null);
                  }}
                  className={`rounded-md border p-3.5 transition-colors bg-[#111113] ${
                    dragFrom === slot.slotNumber
                      ? 'border-[#10B981]'
                      : filled
                        ? 'border-[#10B981]/35'
                        : reserved
                          ? 'border-amber-500/35'
                          : locked
                            ? 'border-red-500/35'
                            : 'border-[#242428]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-[#10B981]">
                      #{String(slot.slotNumber).padStart(2, '0')}
                    </span>
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#141416] border border-[#242428] text-[#A1A1AA]">
                      {locked ? 'LOCKED' : slot.status}
                    </span>
                  </div>

                  <div className="mt-2.5 min-h-[42px]">
                    {filled ? (
                      <>
                        <div className="text-sm font-medium truncate">{slot.registration?.teamName}</div>
                        <div className="text-[11px] font-mono text-[#71717A] truncate">
                          IGL: {slot.registration?.iglDiscordId}
                        </div>
                      </>
                    ) : reserved ? (
                      <div className="text-sm text-amber-300 truncate">
                        {slot.reservedLabel || 'Reserved Slot'}
                      </div>
                    ) : (
                      <div className="text-sm text-[#52525B]">Available</div>
                    )}
                  </div>

                  <div className="mt-3 pt-2.5 border-t border-[#242428] flex flex-wrap gap-1.5">
                    {!filled && !locked && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveSlot(slot);
                          setTeamName('');
                          setIglId('');
                          setModalMode('ASSIGN');
                        }}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] bg-[#141416] border border-[#242428] text-[#FAFAFA] hover:border-[#10B981]"
                      >
                        <UserPlus className="h-3 w-3" /> Assign
                      </button>
                    )}

                    {!filled && !reserved && !locked && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveSlot(slot);
                          setReserveLabel('');
                          setModalMode('RESERVE');
                        }}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] bg-[#141416] border border-[#242428] text-amber-300 hover:border-amber-500"
                      >
                        <Shield className="h-3 w-3" /> Reserve
                      </button>
                    )}

                    {reserved && !locked && (
                      <button
                        type="button"
                        onClick={() => void runAction({ type: 'RELEASE', slotNumber: slot.slotNumber })}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] bg-[#141416] border border-[#242428] text-[#A1A1AA] hover:text-white"
                      >
                        Release
                      </button>
                    )}

                    {filled && !locked && (
                      <button
                        type="button"
                        onClick={() =>
                          void runAction({ type: 'REMOVE', slotNumber: slot.slotNumber, autoPromote: true })
                        }
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] bg-[#141416] border border-[#242428] text-red-400 hover:border-red-500"
                      >
                        <Trash2 className="h-3 w-3" /> Remove
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        void runAction({ type: locked ? 'UNLOCK' : 'LOCK', slotNumber: slot.slotNumber })
                      }
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] bg-[#141416] border border-[#242428] text-[#A1A1AA] hover:text-white ml-auto"
                      title={locked ? 'Unlock slot' : 'Lock slot'}
                    >
                      {locked ? <Unlock className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Waitlist & Audit Logs */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="rounded-lg border border-[#242428] bg-[#111113] p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Waitlist ({view.waitlist.length})</h2>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!wlTeam || !wlIgl) return;
                  void runAction({
                    type: 'WAITLIST_ADD',
                    teamName: wlTeam,
                    iglDiscordId: wlIgl,
                    priority: wlPriority,
                  });
                  setWlTeam('');
                  setWlIgl('');
                  setWlPriority(false);
                }}
                className="flex flex-wrap gap-2"
              >
                <input
                  value={wlTeam}
                  onChange={(e) => setWlTeam(e.target.value)}
                  placeholder="Team name"
                  required
                  className="flex-1 min-w-[130px] rounded-md border border-[#242428] bg-[#141416] px-3 py-1.5 text-xs focus:border-[#10B981] focus:outline-none"
                />
                <input
                  value={wlIgl}
                  onChange={(e) => setWlIgl(e.target.value)}
                  placeholder="IGL Discord ID"
                  required
                  className="w-40 rounded-md border border-[#242428] bg-[#141416] px-3 py-1.5 text-xs font-mono focus:border-[#10B981] focus:outline-none"
                />
                <label className="inline-flex items-center gap-1.5 text-xs text-[#A1A1AA]">
                  <input
                    type="checkbox"
                    checked={wlPriority}
                    onChange={(e) => setWlPriority(e.target.checked)}
                    className="accent-[#10B981]"
                  />
                  Priority
                </label>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 rounded-md bg-[#10B981] px-3 py-1.5 text-xs font-medium text-[#09090B] hover:bg-[#059669]"
                >
                  <Plus className="h-3.5 w-3.5" /> Add
                </button>
              </form>

              <div className="space-y-2 max-h-64 overflow-y-auto">
                {view.waitlist.length === 0 ? (
                  <p className="text-xs text-[#71717A]">No teams on the waitlist.</p>
                ) : (
                  view.waitlist.map((w, i) => (
                    <div
                      key={w.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-mono text-[#10B981] mr-2">#{i + 1}</span>
                        <span className="font-medium">{w.teamName}</span>
                        {w.priority && (
                          <span className="ml-2 text-[10px] font-mono text-amber-400">PRIORITY</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void runAction({ type: 'WAITLIST_PROMOTE', waitlistId: w.id })}
                          className="inline-flex items-center gap-1 rounded border border-[#242428] px-2 py-1 text-[#10B981] hover:border-[#10B981]"
                        >
                          <ArrowUpCircle className="h-3 w-3" /> Promote
                        </button>
                        <button
                          type="button"
                          onClick={() => void runAction({ type: 'WAITLIST_REMOVE', waitlistId: w.id })}
                          className="rounded border border-[#242428] p-1 text-red-400 hover:border-red-500"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="rounded-lg border border-[#242428] bg-[#111113] p-4 space-y-3">
              <h2 className="text-sm font-semibold">Slot Audit Logs</h2>
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {view.auditLogs.length === 0 ? (
                  <p className="text-xs text-[#71717A]">No slot modifications logged yet.</p>
                ) : (
                  view.auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between gap-3 rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-mono text-[#10B981]">{log.action}</span>
                        {log.slotNumber ? (
                          <span className="ml-1.5 text-[#A1A1AA]">Slot #{log.slotNumber}</span>
                        ) : null}
                        {log.teamName ? (
                          <span className="ml-1.5 text-[#FAFAFA]">— {log.teamName}</span>
                        ) : null}
                      </div>
                      <span className="text-[10px] font-mono text-[#71717A] shrink-0">
                        {new Date(log.createdAt).toLocaleString()}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </>
      )}

      {/* Assign / Reserve Modal */}
      {modalMode && activeSlot && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-lg border border-[#242428] bg-[#111113] p-5 space-y-4">
            <h3 className="text-base font-semibold">
              {modalMode === 'ASSIGN'
                ? `Assign Team to Slot #${String(activeSlot.slotNumber).padStart(2, '0')}`
                : `Reserve Slot #${String(activeSlot.slotNumber).padStart(2, '0')}`}
            </h3>

            {modalMode === 'ASSIGN' ? (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAction({
                    type: 'ASSIGN',
                    slotNumber: activeSlot.slotNumber,
                    teamName,
                    iglDiscordId: iglId,
                  });
                  setModalMode(null);
                }}
              >
                <input
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                  placeholder="Team name (e.g. Team Alpha)"
                  required
                  className="w-full rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
                />
                <input
                  value={iglId}
                  onChange={(e) => setIglId(e.target.value)}
                  placeholder="IGL Discord User ID (17-20 digits)"
                  required
                  className="w-full rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm font-mono focus:border-[#10B981] focus:outline-none"
                />
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setModalMode(null)}
                    className="rounded-md border border-[#242428] px-4 py-1.5 text-xs text-[#A1A1AA]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-md bg-[#10B981] px-4 py-1.5 text-xs font-medium text-[#09090B]"
                  >
                    Assign Slot
                  </button>
                </div>
              </form>
            ) : (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAction({
                    type: 'RESERVE',
                    slotNumber: activeSlot.slotNumber,
                    label: reserveLabel,
                    expiresInMinutes: reserveExpires ? Number(reserveExpires) : undefined,
                  });
                  setModalMode(null);
                }}
              >
                <input
                  value={reserveLabel}
                  onChange={(e) => setReserveLabel(e.target.value)}
                  placeholder="VIP / Invited team label"
                  required
                  className="w-full rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
                />
                <input
                  type="number"
                  value={reserveExpires}
                  onChange={(e) => setReserveExpires(e.target.value)}
                  placeholder="Auto-expire after minutes (optional)"
                  min={1}
                  className="w-full rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
                />
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setModalMode(null)}
                    className="rounded-md border border-[#242428] px-4 py-1.5 text-xs text-[#A1A1AA]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-md bg-amber-500 px-4 py-1.5 text-xs font-medium text-[#09090B]"
                  >
                    Reserve Slot
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
