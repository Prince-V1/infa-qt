'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { apiUrl } from '@/lib/apiClient';

export interface DashboardGuild {
  id: string;
  name: string;
  iconUrl: string | null;
  timezone: string;
  prefix: string;
}

export interface DashboardUser {
  id: string;
  username: string;
  globalName: string | null;
  avatarUrl: string | null;
}

interface DashboardContextValue {
  loading: boolean;
  authenticated: boolean;
  user: DashboardUser | null;
  guilds: DashboardGuild[];
  selectedGuildId: string | null;
  setSelectedGuildId: (id: string) => void;
  refreshSession: () => Promise<void>;
}

const DashboardContext = createContext<DashboardContextValue>({
  loading: true,
  authenticated: false,
  user: null,
  guilds: [],
  selectedGuildId: null,
  setSelectedGuildId: () => undefined,
  refreshSession: async () => undefined,
});

export function DashboardProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [user, setUser] = useState<DashboardUser | null>(null);
  const [guilds, setGuilds] = useState<DashboardGuild[]>([]);
  const [selectedGuildId, setSelectedGuildIdState] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/auth/session'), {
        cache: 'no-store',
        credentials: 'include',
      });
      const data = (await res.json()) as {
        authenticated: boolean;
        user: DashboardUser | null;
        guilds: DashboardGuild[];
      };

      setAuthenticated(data.authenticated);
      setUser(data.user);
      setGuilds(data.guilds ?? []);

      if (data.guilds && data.guilds.length > 0) {
        const stored =
          typeof window !== 'undefined' ? window.localStorage.getItem('infa_qt_guild_id') : null;
        const validStored = data.guilds.find((g) => g.id === stored)?.id;
        setSelectedGuildIdState(validStored ?? data.guilds[0]!.id);
      } else {
        setSelectedGuildIdState(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const setSelectedGuildId = (id: string) => {
    setSelectedGuildIdState(id);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('infa_qt_guild_id', id);
    }
  };

  return (
    <DashboardContext.Provider
      value={{
        loading,
        authenticated,
        user,
        guilds,
        selectedGuildId,
        setSelectedGuildId,
        refreshSession,
      }}
    >
      {children}
    </DashboardContext.Provider>
  );
}

export function useDashboard() {
  return useContext(DashboardContext);
}
