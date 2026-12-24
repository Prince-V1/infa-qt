'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyRound, Plus, Save, Trash2 } from 'lucide-react';
import { useDashboard } from '@/components/DashboardProvider';

interface ServerRole {
  id: string;
  roleId: string;
  name: string;
  color: number;
  position: number;
}

interface PermMeta {
  key: string;
  label: string;
  category: string;
  description: string;
}

interface TemplateMeta {
  label: string;
  description: string;
  permissions: string[];
}

export default function PermissionsPage() {
  const { selectedGuildId } = useDashboard();
  const [roles, setRoles] = useState<ServerRole[]>([]);
  const [rolePermissions, setRolePermissions] = useState<Record<string, string[]>>({});
  const [available, setAvailable] = useState<PermMeta[]>([]);
  const [templates, setTemplates] = useState<Record<string, TemplateMeta>>({});
  const [callerRole, setCallerRole] = useState('');

  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [manualRoleId, setManualRoleId] = useState('');
  const [manualRoleName, setManualRoleName] = useState('');
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!selectedGuildId) return;
    const res = await fetch(`/api/guilds/${selectedGuildId}/permissions`);
    if (!res.ok) return;
    const data = (await res.json()) as {
      callerRole: string;
      roles: ServerRole[];
      rolePermissions: Record<string, string[]>;
      availablePermissions: PermMeta[];
      templates: Record<string, TemplateMeta>;
    };
    setCallerRole(data.callerRole);
    setRoles(data.roles);
    setRolePermissions(data.rolePermissions);
    setAvailable(data.availablePermissions);
    setTemplates(data.templates);

    const active = selectedRoleId || data.roles[0]?.roleId || Object.keys(data.rolePermissions)[0] || '';
    if (active) {
      setSelectedRoleId(active);
      setDraft(new Set(data.rolePermissions[active] ?? []));
    }
  }, [selectedGuildId, selectedRoleId]);

  useEffect(() => {
    void load();
  }, [load]);

  const categories = useMemo(() => {
    const map = new Map<string, PermMeta[]>();
    for (const p of available) {
      const list = map.get(p.category) ?? [];
      list.push(p);
      map.set(p.category, list);
    }
    return [...map.entries()];
  }, [available]);

  const togglePerm = (key: string) => {
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const savePermissions = async (templateKey?: string) => {
    if (!selectedGuildId || !selectedRoleId) return;
    setMsg(null);
    const res = await fetch(`/api/guilds/${selectedGuildId}/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        templateKey
          ? { roleId: selectedRoleId, templateKey }
          : { roleId: selectedRoleId, permissions: [...draft] }
      ),
    });
    const data = (await res.json()) as { permissions?: string[]; error?: string };
    if (!res.ok) {
      setMsg({ type: 'err', text: data.error ?? 'Failed to save permissions.' });
    } else {
      setDraft(new Set(data.permissions ?? []));
      setMsg({ type: 'ok', text: 'Role permissions saved to PostgreSQL.' });
      await load();
    }
  };

  const addRoleRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGuildId) return;
    const res = await fetch(`/api/guilds/${selectedGuildId}/roles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roleId: manualRoleId, name: manualRoleName }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setMsg({ type: 'err', text: data.error ?? 'Could not add role.' });
      return;
    }
    setSelectedRoleId(manualRoleId);
    setDraft(new Set(rolePermissions[manualRoleId] ?? []));
    setManualRoleId('');
    setManualRoleName('');
    await load();
  };

  const clearRole = async () => {
    if (!selectedGuildId || !selectedRoleId) return;
    await fetch(`/api/guilds/${selectedGuildId}/permissions?roleId=${selectedRoleId}`, {
      method: 'DELETE',
    });
    setDraft(new Set());
    setMsg({ type: 'ok', text: 'Cleared all custom permissions for role.' });
    await load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Role Permissions (RBAC)</h1>
          <p className="text-sm text-[#A1A1AA]">
            Permissions are enforced by Discord Role ID across both the bot and backend API.
          </p>
        </div>
        <div className="text-xs font-mono px-3 py-1.5 rounded border border-[#242428] bg-[#111113] text-[#10B981]">
          Your Access: {callerRole || '—'}
        </div>
      </div>

      {/* Hierarchy Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { tier: '01', name: 'Bot Owner', desc: 'OWNER_ID full global override' },
          { tier: '02', name: 'Server Admin', desc: 'Configured admin & guild owner' },
          { tier: '03', name: 'Manager Roles', desc: 'Selected granular permissions' },
          { tier: '04', name: 'Members', desc: 'Permitted user commands only' },
        ].map((h) => (
          <div key={h.tier} className="rounded-md border border-[#242428] bg-[#111113] p-3">
            <div className="font-mono text-[10px] text-[#10B981]">TIER {h.tier}</div>
            <div className="text-sm font-medium mt-0.5">{h.name}</div>
            <div className="text-[11px] text-[#71717A]">{h.desc}</div>
          </div>
        ))}
      </div>

      {msg && (
        <div
          className={`rounded-md border px-4 py-2.5 text-sm ${
            msg.type === 'ok'
              ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
              : 'border-red-500/40 bg-red-500/10 text-red-300'
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-6">
        {/* Role Picker */}
        <aside className="rounded-lg border border-[#242428] bg-[#111113] p-4 space-y-4">
          <h2 className="text-sm font-semibold">Discord Roles</h2>
          <form onSubmit={addRoleRecord} className="space-y-2">
            <input
              value={manualRoleId}
              onChange={(e) => setManualRoleId(e.target.value)}
              placeholder="Role ID (17-20 digits)"
              required
              className="w-full rounded-md border border-[#242428] bg-[#141416] px-2.5 py-1.5 text-xs font-mono focus:border-[#10B981] focus:outline-none"
            />
            <input
              value={manualRoleName}
              onChange={(e) => setManualRoleName(e.target.value)}
              placeholder="Role label (e.g. Scrim Manager)"
              required
              className="w-full rounded-md border border-[#242428] bg-[#141416] px-2.5 py-1.5 text-xs focus:border-[#10B981] focus:outline-none"
            />
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1 rounded-md border border-[#242428] bg-[#141416] py-1.5 text-xs hover:border-[#10B981]"
            >
              <Plus className="h-3.5 w-3.5 text-[#10B981]" /> Add / Track Role
            </button>
          </form>

          <div className="space-y-1.5 max-h-96 overflow-y-auto">
            {roles.length === 0 ? (
              <p className="text-xs text-[#71717A]">
                Roles sync automatically when the bot joins your server, or add a Role ID above.
              </p>
            ) : (
              roles.map((r) => {
                const count = (rolePermissions[r.roleId] ?? []).length;
                const active = selectedRoleId === r.roleId;
                return (
                  <button
                    key={r.roleId}
                    type="button"
                    onClick={() => {
                      setSelectedRoleId(r.roleId);
                      setDraft(new Set(rolePermissions[r.roleId] ?? []));
                    }}
                    className={`w-full text-left rounded-md border px-3 py-2 text-xs transition-colors ${
                      active
                        ? 'border-[#10B981] bg-[#10B981]/10 text-[#FAFAFA]'
                        : 'border-[#242428] bg-[#141416] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium truncate">{r.name}</span>
                      <span className="font-mono text-[10px] text-[#10B981]">{count}</span>
                    </div>
                    <div className="font-mono text-[10px] text-[#71717A] mt-0.5">{r.roleId}</div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Permission Matrix */}
        <section className="rounded-lg border border-[#242428] bg-[#111113] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-[#10B981]" />
              <h2 className="text-sm font-semibold font-mono">
                {selectedRoleId ? `Role ID: ${selectedRoleId}` : 'Select a role to configure'}
              </h2>
            </div>

            {selectedRoleId && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void clearRole()}
                  className="inline-flex items-center gap-1 rounded-md border border-[#242428] px-3 py-1.5 text-xs text-red-400 hover:border-red-500"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Remove All
                </button>
                <button
                  type="button"
                  onClick={() => void savePermissions()}
                  className="inline-flex items-center gap-1 rounded-md bg-[#10B981] px-4 py-1.5 text-xs font-medium text-[#09090B] hover:bg-[#059669]"
                >
                  <Save className="h-3.5 w-3.5" /> Save Changes
                </button>
              </div>
            )}
          </div>

          {selectedRoleId && (
            <>
              <div>
                <div className="text-[11px] font-mono uppercase text-[#71717A] mb-2">Quick Templates</div>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(templates).map(([key, tpl]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => void savePermissions(key)}
                      className="rounded-md border border-[#242428] bg-[#141416] px-3 py-1.5 text-xs text-[#A1A1AA] hover:border-[#10B981] hover:text-white"
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-4">
                {categories.map(([cat, perms]) => (
                  <div key={cat}>
                    <h3 className="text-xs font-mono uppercase tracking-wider text-[#10B981] mb-2">
                      {cat}
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {perms.map((p) => (
                        <label
                          key={p.key}
                          className={`flex items-start gap-2.5 rounded-md border p-2.5 cursor-pointer text-xs ${
                            draft.has(p.key)
                              ? 'border-[#10B981]/50 bg-[#10B981]/5'
                              : 'border-[#242428] bg-[#141416]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={draft.has(p.key)}
                            onChange={() => togglePerm(p.key)}
                            className="mt-0.5 accent-[#10B981]"
                          />
                          <div>
                            <div className="font-medium text-[#FAFAFA]">{p.label}</div>
                            <div className="text-[11px] text-[#71717A]">{p.description}</div>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
