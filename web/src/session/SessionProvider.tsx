import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { Bootstrap, Dimension, EditionSummary } from "../api/types";

interface SessionValue {
  authenticated: boolean;
  loading: boolean;
  editions: EditionSummary[];
  defaultEditionSlug: string | null;
  counts: Bootstrap["counts"];
  dimensions: Dimension[];
  totalWeight: number;
  now: string;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const emptyCounts = { models: 0, scoredModels: 0, dimensions: 0 };

const SessionContext = createContext<SessionValue>({
  authenticated: false,
  loading: true,
  editions: [],
  defaultEditionSlug: null,
  counts: emptyCounts,
  dimensions: [],
  totalWeight: 0,
  now: "",
  refresh: async () => {},
  logout: async () => {},
});

export function SessionProvider({ children }: { children: ReactNode }) {
  const [authenticated, setAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [editions, setEditions] = useState<EditionSummary[]>([]);
  const [defaultEditionSlug, setDefaultEditionSlug] = useState<string | null>(null);
  const [counts, setCounts] = useState(emptyCounts);
  const [dimensions, setDimensions] = useState<Dimension[]>([]);
  const [totalWeight, setTotalWeight] = useState(0);
  const [now, setNow] = useState("");

  const refresh = useCallback(async () => {
    try {
      const data = await api.bootstrap();
      setAuthenticated(data.authenticated);
      setEditions(data.editions);
      setDefaultEditionSlug(data.defaultEditionSlug);
      setCounts(data.counts);
      setDimensions(data.dimensions);
      setTotalWeight(data.totalWeight);
      setNow(data.now);
    } catch {
      // Keep the last known session on transient failures; the page error state covers reads.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onUnauthorized = () => {
      setAuthenticated(false);
    };
    window.addEventListener("llmrank:unauthorized", onUnauthorized);
    return () => window.removeEventListener("llmrank:unauthorized", onUnauthorized);
  }, []);

  const logout = useCallback(async () => {
    await api.logout();
    // The bootstrap probe is blocked during maintenance; drop the local
    // session first so the UI does not keep the admin header after logout.
    setAuthenticated(false);
    await refresh();
  }, [refresh]);

  const value = useMemo<SessionValue>(
    () => ({
      authenticated,
      loading,
      editions,
      defaultEditionSlug,
      counts,
      dimensions,
      totalWeight,
      now,
      refresh,
      logout,
    }),
    [authenticated, loading, editions, defaultEditionSlug, counts, dimensions, totalWeight, now, refresh, logout],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  return useContext(SessionContext);
}
