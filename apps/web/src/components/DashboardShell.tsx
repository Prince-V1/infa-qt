'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  Crosshair,
  Grid2x2Check,
  LayoutDashboard,
  LogOut,
  Menu,
  Server,
  Settings,
  ShieldCheck,
  ShieldAlert,
  Swords,
  Table2,
  Trophy,
  UserCheck,
  Users,
  X,
  KeyRound,
} from 'lucide-react';
import { useState } from 'react';
import { InfaLogo } from './InfaLogo';
import { useDashboard } from './DashboardProvider';
import { apiUrl } from '@/lib/apiClient';

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Overview', icon: LayoutDashboard },
  { href: '/dashboard/server', label: 'Servers', icon: Server },
  { href: '/dashboard/teams', label: 'Teams', icon: Users },
  { href: '/dashboard/scrims', label: 'Scrims', icon: Swords },
  { href: '/dashboard/tournaments', label: 'Tournaments', icon: Trophy },
  { href: '/dashboard/matches', label: 'Matches', icon: Crosshair },
  { href: '/dashboard/players', label: 'Players', icon: UserCheck },
  { href: '/dashboard/slot-manager', label: 'Slot Manager', icon: Grid2x2Check },
  { href: '/dashboard/verification', label: 'SS Verification', icon: ShieldCheck },
  { href: '/dashboard/permissions', label: 'Permissions', icon: KeyRound },
  { href: '/dashboard/reports', label: 'Moderation', icon: ShieldAlert },
  { href: '/dashboard/points-tables', label: 'Points Tables', icon: Table2 },
  { href: '/dashboard/logs', label: 'Audit Logs', icon: Activity },
  { href: '/dashboard/settings', label: 'Settings', icon: Settings },
];

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { loading, authenticated, user, guilds, selectedGuildId, setSelectedGuildId } =
    useDashboard();

  const handleLogout = async () => {
    await fetch(apiUrl('/api/auth/logout'), { method: 'POST', credentials: 'include' });
    router.push('/');
    router.refresh();
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#09090B] flex items-center justify-center text-sm text-[#A1A1AA] font-mono">
        Loading INFA QT workspace...
      </div>
    );
  }

  if (!authenticated || !user) {
    return (
      <div className="min-h-screen bg-[#09090B] flex flex-col items-center justify-center p-6 text-center">
        <InfaLogo size={48} />
        <h1 className="mt-4 text-xl font-semibold text-[#FAFAFA]">Discord Authentication Required</h1>
        <p className="mt-2 text-sm text-[#A1A1AA] max-w-md">
          Sign in with your Discord account to manage servers where you have Administrator, Manage
          Server, or Bot Owner permissions.
        </p>
        <a
          href={apiUrl('/api/auth/login')}
          className="mt-6 rounded-md bg-[#10B981] px-5 py-2.5 text-sm font-medium text-[#09090B] hover:bg-[#059669] transition-colors"
        >
          Sign in with Discord
        </a>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#09090B] text-[#FAFAFA] flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside
        className={`${
          mobileOpen ? 'fixed inset-0 z-50 flex flex-col bg-[#111113]' : 'hidden'
        } lg:static lg:flex lg:flex-col lg:w-64 lg:shrink-0 border-r border-[#242428] bg-[#111113]`}
      >
        <div className="h-16 px-5 border-b border-[#242428] flex items-center justify-between">
          <Link href="/dashboard" className="flex items-center gap-2.5">
            <InfaLogo size={28} />
            <div className="leading-tight">
              <span className="font-semibold tracking-tight text-sm block">INFA QT</span>
              <span className="text-[10px] font-mono uppercase tracking-widest text-[#10B981]">
                BGMI Esports
              </span>
            </div>
          </Link>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="lg:hidden text-[#A1A1AA] hover:text-white"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === '/dashboard'
                ? pathname === '/dashboard'
                : pathname.startsWith(item.href);

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className={`flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors ${
                  active
                    ? 'bg-[#141416] text-[#FAFAFA] border border-[#242428] font-medium'
                    : 'text-[#A1A1AA] hover:text-[#FAFAFA] hover:bg-[#141416]/70 border border-transparent'
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-[#10B981]' : 'text-[#71717A]'}`} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#242428]">
          <div className="rounded-md border border-[#242428] bg-[#141416] p-3 text-xs">
            <div className="font-mono text-[#10B981] uppercase tracking-wider text-[10px]">
              Free Forever
            </div>
            <p className="mt-1 text-[#A1A1AA] leading-relaxed">
              Every command and module is unlocked with zero paid tiers.
            </p>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 px-4 sm:px-6 border-b border-[#242428] flex items-center justify-between gap-4 bg-[#111113]">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 rounded border border-[#242428] text-[#A1A1AA] hover:text-white"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>

            <select
              aria-label="Select Discord Server"
              value={selectedGuildId ?? ''}
              onChange={(e) => setSelectedGuildId(e.target.value)}
              className="rounded-md border border-[#242428] bg-[#141416] px-3 py-1.5 text-sm text-[#FAFAFA] focus:outline-none focus:border-[#10B981] max-w-[260px]"
            >
              {guilds.length === 0 ? (
                <option value="">No manageable servers found</option>
              ) : (
                guilds.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden sm:inline text-xs text-[#A1A1AA] font-mono">
              {user.globalName ?? user.username}
            </span>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#242428] bg-[#141416] px-3 py-1.5 text-xs text-[#A1A1AA] hover:text-white hover:border-[#10B981] transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">
          {guilds.length === 0 ? (
            <div className="rounded-lg border border-[#242428] bg-[#111113] p-8 text-center">
              <h2 className="text-base font-semibold">No Servers Connected Yet</h2>
              <p className="mt-2 text-sm text-[#A1A1AA]">
                Invite INFA QT to a Discord server where you hold Administrator or Manage Server
                permissions, then refresh this page.
              </p>
            </div>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}
