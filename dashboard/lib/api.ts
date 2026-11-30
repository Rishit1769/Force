"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Snapshot, Src } from "./types";

/**
 * Same-origin GET of the FORCE JSON API. No credentials are sent beyond the
 * page's own cookies, no-body, no-store: every value rendered by the dashboard
 * comes through here (or through the SSE stream).
 */
export async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    redirect: "error",
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text === "" ? null : (JSON.parse(text) as unknown);
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const reason =
      parsed !== null && typeof parsed === "object" && typeof (parsed as { reason?: unknown }).reason === "string"
        ? String((parsed as { reason?: unknown }).reason)
        : `HTTP ${res.status}`;
    throw new Error(reason);
  }
  return parsed as T;
}

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  /** ISO time of the last successful read. */
  at: string | null;
  refresh: () => void;
}

/**
 * Collapse `useApi<Src<T>>` into something renderable: a transport failure
 * becomes the same explicit `available:false` shape the server uses, so the UI
 * never has to distinguish "API said no" from "API unreachable".
 */
export function orUnavailable<T>(state: ApiState<Src<T>>): Src<T> | null {
  if (state.data !== null) return state.data;
  if (state.error !== null) return { available: false, reason: state.error };
  return null;
}

/**
 * Polls `path` every `intervalMs` and re-reads on demand. `path === null`
 * disables polling (e.g. a detail page with no `?id=` selected).
 */
export function useApi<T>(path: string | null, intervalMs = 5000): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(path !== null);
  const [at, setAt] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const generation = useRef(0);

  const refresh = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (path === null) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    const gen = generation.current + 1;
    generation.current = gen;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setLoading(true);

    const read = async (): Promise<void> => {
      try {
        const value = await getJson<T>(path);
        if (cancelled || generation.current !== gen) return;
        setData(value);
        setError(null);
        setAt(new Date().toISOString());
      } catch (err) {
        if (cancelled || generation.current !== gen) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled && generation.current === gen) {
          setLoading(false);
          if (intervalMs > 0) timer = setTimeout(read, intervalMs);
        }
      }
    };

    void read();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [path, intervalMs, nonce]);

  return { data, error, loading, at, refresh };
}

export interface StreamState {
  snapshot: Snapshot | null;
  /** EventSource is open and heartbeats (`event: ping`, every 15 s) keep arriving. */
  connected: boolean;
  /** Connection open but no heartbeat for SSE_STALE_MS: the link is unhealthy. */
  stale: boolean;
  /** ISO time of the last heartbeat or tick (connectivity). */
  lastTickAt: string | null;
  /** ISO time the snapshot last changed (data freshness; ticks are sent only on change). */
  lastDataAt: string | null;
  /** Coarse clock (5 s) shared by relative-time displays. */
  now: number;
  error: string | null;
}

const SSE_STALE_MS = 45_000;

/**
 * Subscribes to `/api/stream?project=…`. The server sends `event: tick` only when
 * the snapshot changes and `event: ping` every heartbeat, so connectivity
 * (heartbeats) and data freshness (last change) are tracked separately.
 */
export function useStream(project: string = "all"): StreamState {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastTickAt, setLastTickAt] = useState<string | null>(null);
  const [lastDataAt, setLastDataAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number>(0);

  useEffect(() => {
    if (typeof window === "undefined" || typeof EventSource === "undefined") return;
    const filter = project === "" ? "all" : project;
    const source = new EventSource(`/api/stream?project=${encodeURIComponent(filter)}`);
    let closed = false;
    const beat = (): void => { if (!closed) setLastTickAt(new Date().toISOString()); };
    const onTick = (event: MessageEvent<string>): void => {
      if (closed) return;
      try {
        const parsed = JSON.parse(event.data) as Snapshot;
        if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.runningRuns)) {
          setSnapshot(parsed);
          setError(null);
          setLastDataAt(new Date().toISOString());
          beat();
        }
      } catch {
        setError("malformed tick payload");
      }
    };
    const onPing = (): void => beat();
    source.addEventListener("tick", onTick as EventListener);
    source.addEventListener("ping", onPing);
    source.addEventListener("open", () => {
      if (closed) return;
      setConnected(true);
      setError(null);
      beat();
    });
    source.addEventListener("error", () => {
      if (closed) return;
      setConnected(false);
      setError("stream disconnected; the browser retries automatically");
    });
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 5000);
    return () => {
      closed = true;
      clearInterval(clock);
      source.removeEventListener("tick", onTick as EventListener);
      source.removeEventListener("ping", onPing);
      source.close();
    };
  }, [project]);

  const last = lastTickAt === null ? Number.NaN : Date.parse(lastTickAt);
  const stale = connected && now > 0 && Number.isFinite(last) && now - last > SSE_STALE_MS;
  return { snapshot, connected, stale, lastTickAt, lastDataAt, now, error };
}

/**
 * Reads a query parameter from `window.location` after mount. Static export
 * has no dynamic segments, so detail views are `?id=` / `?run=` based; reading
 * in an effect keeps every page a plain prerendered document.
 */
export function useQueryParam(name: string): string | null {
  const [value, setValue] = useState<string | null>(null);

  useEffect(() => {
    const read = (): void => {
      const params = new URLSearchParams(window.location.search);
      const next = params.get(name);
      setValue(next === null || next === "" ? null : next);
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, [name]);

  return value;
}

/** Writes a query parameter without a page reload (client-side navigation). */
export function setQueryParam(name: string, value: string | null): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (value === null || value === "") url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
