'use client';

import { useEffect, useState } from 'react';
import { useDashboard } from '@/components/DashboardProvider';

interface AuditRow {
  id: string;
  actorId: string;
  action: string;
  module: string;
  targetId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export default function ActivityLogsPage() {
  const { selectedGuildId } = useDashboard();
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [moduleFilter, setModuleFilter] = useState('');

  useEffect(() => {
    if (!selectedGuildId) return;
    const qs = moduleFilter ? `?module=${moduleFilter}` : '';
    fetch(`/api/guilds/${selectedGuildId}/logs${qs}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: { logs: AuditRow[] }) => setLogs(d.logs ?? []));
  }, [selectedGuildId, moduleFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Activity Logs</h1>
          <p className="text-xs text-[#A1A1AA] mt-1">
            Sanitized audit trail across bot commands and web dashboard actions.
          </p>
        </div>

        <select
          value={moduleFilter}
          onChange={(e) => setModuleFilter(e.target.value)}
          className="rounded border border-[#242428] bg-[#111113] px-3 py-1.5 text-xs"
        >
          <option value="">All Modules</option>
          <option value="scrims">Scrims</option>
          <option value="uscrims">UScrims</option>
          <option value="tournaments">Tournaments</option>
          <option value="teams">Teams</option>
          <option value="players">Players</option>
          <option value="ptmaker">PTMaker</option>
          <option value="ssverify">SSVerify</option>
          <option value="idp">IDP</option>
          <option value="reports">Reports</option>
          <option value="moderation">Moderation</option>
          <option value="settings">Settings</option>
        </select>
      </div>

      <div className="rounded-lg border border-[#242428] bg-[#111113] overflow-x-auto">
        <table className="w-full text-left text-xs font-mono">
          <thead className="border-b border-[#242428] text-[#A1A1AA]">
            <tr>
              <th className="px-4 py-3">Timestamp</th>
              <th className="px-4 py-3">Module</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Actor</th>
              <th className="px-4 py-3">Target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#242428]">
            {logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-[#A1A1AA]">
                  No activity logs found.
                </td>
              </tr>
            ) : (
              logs.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2.5 text-[#A1A1AA]">
                    {new Date(l.createdAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 text-[#10B981]">{l.module}</td>
                  <td className="px-4 py-2.5 text-[#FAFAFA]">{l.action}</td>
                  <td className="px-4 py-2.5 text-[#A1A1AA]">{l.actorId}</td>
                  <td className="px-4 py-2.5 text-[#A1A1AA]">{l.targetId ?? '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
