'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface ReportItem {
  id: string;
  reportCode: string;
  reporterId: string;
  targetType: string;
  targetRef: string;
  reason: string;
  evidenceUrls: string[];
  status: string;
  resolutionNote: string | null;
  createdAt: string;
}

export default function ReportsPage() {
  const { selectedGuildId } = useDashboard();
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});

  const loadReports = useCallback(async () => {
    if (!selectedGuildId) return;
    const qs = statusFilter ? `?status=${statusFilter}` : '';
    const res = await fetch(`/api/guilds/${selectedGuildId}/reports${qs}`, { cache: 'no-store' });
    const data = (await res.json()) as { reports: ReportItem[] };
    setReports(data.reports ?? []);
  }, [selectedGuildId, statusFilter]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const updateReport = async (
    reportId: string,
    status: 'INVESTIGATING' | 'RESOLVED' | 'DISMISSED'
  ) => {
    if (!selectedGuildId) return;
    const note = notes[reportId]?.trim() || `Marked ${status} from dashboard`;
    await fetch(`/api/guilds/${selectedGuildId}/reports`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportId, status, resolutionNote: note }),
    });
    await loadReports();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Reports</h1>
          <p className="text-xs text-[#A1A1AA] mt-1">
            Staff-restricted investigation queue for player and team misconduct reports.
          </p>
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded border border-[#242428] bg-[#111113] px-3 py-1.5 text-xs"
        >
          <option value="">All Statuses</option>
          <option value="OPEN">OPEN</option>
          <option value="INVESTIGATING">INVESTIGATING</option>
          <option value="RESOLVED">RESOLVED</option>
          <option value="DISMISSED">DISMISSED</option>
        </select>
      </div>

      {reports.length === 0 ? (
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-6 text-xs text-[#A1A1AA]">
          No reports match this filter.
        </div>
      ) : (
        <div className="space-y-3">
          {reports.map((r) => (
            <div key={r.id} className="rounded-lg border border-[#242428] bg-[#111113] p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-mono">
                <span>
                  <span className="text-[#10B981]">{r.reportCode}</span> • [{r.targetType}]{' '}
                  <span className="text-[#FAFAFA] font-sans font-semibold">{r.targetRef}</span>
                </span>
                <span className="text-[#A1A1AA]">{r.status}</span>
              </div>
              <p className="text-xs text-[#FAFAFA]">{r.reason}</p>
              {r.evidenceUrls.length > 0 && (
                <div className="text-[11px] font-mono text-[#A1A1AA] break-all">
                  Evidence: {r.evidenceUrls.join(', ')}
                </div>
              )}
              {r.resolutionNote && (
                <div className="text-[11px] text-green-400 font-mono">
                  Resolution: {r.resolutionNote}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  value={notes[r.id] ?? ''}
                  onChange={(e) => setNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                  placeholder="Moderator resolution note..."
                  className="flex-1 min-w-[200px] rounded border border-[#242428] bg-[#09090B] px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() => void updateReport(r.id, 'INVESTIGATING')}
                  className="rounded border border-[#242428] px-2.5 py-1.5 text-xs hover:border-[#10B981]"
                >
                  Investigate
                </button>
                <button
                  type="button"
                  onClick={() => void updateReport(r.id, 'RESOLVED')}
                  className="rounded bg-[#10B981] px-2.5 py-1.5 text-xs text-white hover:bg-[#059669]"
                >
                  Resolve
                </button>
                <button
                  type="button"
                  onClick={() => void updateReport(r.id, 'DISMISSED')}
                  className="rounded border border-[#242428] px-2.5 py-1.5 text-xs hover:border-red-500"
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
