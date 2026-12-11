"use client";
import { useEffect, useRef, useState } from "react";
import type { Snapshot, Src } from "./types";

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { cache: "no-store", credentials: "same-origin", headers: { accept: "application/json" }, redirect: "error", signal });
  const body = await res.json().catch(() => null) as { reason?: unknown } | null;
  if (!res.ok) throw new Error(typeof body?.reason === "string" ? body.reason : "HTTP " + res.status);
  return body as T;
}

export interface Resource<T> { data: T | null; error: string | null; loading: boolean }

/**
 * Polls a `Src<T>` endpoint. Requests are aborted when the path changes, data
 * never carries over between paths, and an unchanged payload keeps its identity
 * so the views that read it do not re-render.
 */
export function useResource<T>(path: string | null, intervalMs: number, nudge = 0): Resource<T> {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null }>({ path: null, data: null, error: null });
  const last = useRef<{ path: string | null; text: string }>({ path: null, text: "" });
  useEffect(() => {
    if (path === null) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      try {
        const body = await getJson<Src<T>>(path, abort.signal);
        if (abort.signal.aborted) return;
        if (!body.available) throw new Error(body.reason);
        const text = JSON.stringify(body.data);
        const same = last.current.path === path && last.current.text === text;
        last.current = { path, text };
        setState(prev => same && prev.path === path && prev.error === null ? prev : { path, data: body.data, error: null });
      } catch (error) {
        if (abort.signal.aborted) return;
        const reason = error instanceof Error ? error.message : String(error);
        // Keep the last good data for this path and say that it is stale.
        setState(prev => ({ path, data: prev.path === path ? prev.data : null, error: reason }));
      }
      timer = setTimeout(read, intervalMs);
    };
    void read();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [path, intervalMs, nudge]);
  const current = path !== null && state.path === path;
  return { data: current ? state.data : null, error: current ? state.error : null, loading: path !== null && !current };
}

export type Connection = "connecting" | "live" | "stale" | "disconnected";

const STALE_MS = 45_000;

/** Follows `/api/stream`. `changes` increases whenever the server reports new state. */
export function useConnection(project: string | null): { connection: Connection; changes: number } {
  const [open, setOpen] = useState<boolean | null>(null);
  const [beat, setBeat] = useState(0);
  const [changes, setChanges] = useState(0);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const source = new EventSource("/api/stream?project=" + encodeURIComponent(project ?? "all"));
    const alive = () => { setOpen(true); setBeat(Date.now()); };
    source.addEventListener("open", alive);
    source.addEventListener("ping", alive);
    source.addEventListener("tick", event => {
      try { if (Array.isArray((JSON.parse((event as MessageEvent<string>).data) as Snapshot).runningRuns)) { alive(); setChanges(n => n + 1); } }
      catch { /* Ignore a malformed tick; polling still runs. */ }
    });
    source.addEventListener("error", () => setOpen(false));
    const clock = setInterval(() => setNow(Date.now()), 5000);
    return () => { source.close(); clearInterval(clock); };
  }, [project]);
  const connection: Connection = open === null ? "connecting" : !open ? "disconnected" : now - beat > STALE_MS ? "stale" : "live";
  return { connection, changes };
}

/** Reloads the page when a newer dashboard build is being served; returns the server version. */
export function useServerVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    const build = document.querySelector<HTMLMetaElement>('meta[name="force-build"]')?.content;
    const abort = new AbortController();
    const check = async (): Promise<void> => {
      try {
        const health = await getJson<{ version?: string; dashboard?: { buildId?: string } }>("/api/health", abort.signal);
        setVersion(health.version ?? null);
        if (build && health.dashboard?.buildId && health.dashboard.buildId !== build) window.location.reload();
      } catch { /* The connection indicator covers an unreachable server. */ }
    };
    void check();
    const timer = setInterval(() => { void check(); }, 10_000);
    return () => { abort.abort(); clearInterval(timer); };
  }, []);
  return version;
}
