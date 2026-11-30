"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { useStream, type StreamState } from "@/lib/api";

interface StreamValue {
  state: StreamState;
  filter: string;
  setFilter: (filter: string) => void;
}

const StreamContext = createContext<StreamValue | null>(null);

/** One EventSource for the whole app; pages change the project filter. */
export function StreamProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [filter, setFilter] = useState<string>("all");
  const state = useStream(filter);
  useEffect(() => {
    const build = document.querySelector<HTMLMetaElement>('meta[name="force-build"]')?.content;
    if (!build) return;
    let disposed = false;
    const check = async (): Promise<void> => {
      try {
        const response = await fetch("/api/health", { cache: "no-store", redirect: "error" });
        if (!response.ok) return;
        const health = await response.json() as { dashboard?: { buildId?: string } };
        if (!disposed && health.dashboard?.buildId && health.dashboard.buildId !== build) window.location.reload();
      } catch { /* The live indicator handles temporary server unavailability. */ }
    };
    const timer = window.setInterval(() => { void check(); }, 5000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, []);
  const value = useMemo<StreamValue>(() => ({ state, filter, setFilter }), [state, filter]);
  return <StreamContext.Provider value={value}>{children}</StreamContext.Provider>;
}

export function useStreamContext(): StreamValue {
  const value = useContext(StreamContext);
  if (value === null) {
    throw new Error("useStreamContext requires StreamProvider");
  }
  return value;
}

/** Scope the live stream to a project while the caller is mounted. */
export function useStreamFilter(projectId: string | null): void {
  const { setFilter } = useStreamContext();
  useEffect(() => {
    setFilter(projectId === null || projectId === "" ? "all" : projectId);
    return () => setFilter("all");
  }, [projectId, setFilter]);
}
