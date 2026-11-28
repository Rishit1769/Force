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
