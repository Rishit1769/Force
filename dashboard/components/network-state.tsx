"use client";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useNow } from "./clock";
import { useStore } from "./store";
import { useResource } from "@/lib/api";
import { agentFor, type Status } from "@/lib/model";
import { buildEvents, laneAt, runWindow, type EventType, type LaneAt, type NetEvent, type ToolEvent, type Verification, type Window } from "@/lib/network";
import type { Attempt, NetworkRecords } from "@/lib/types";

export type Selected =
  | { kind: "orchestrator" }
  | { kind: "lane"; lane: string }
  | { kind: "connection"; lane: string }
  | { kind: "event"; id: string }
  | { kind: "relation"; from: string; to: string; why: string };

export interface Lane extends LaneAt<Attempt> { name: string; attempts: Attempt[] }

export const SPEEDS = [60, 240, 960];

interface Network {
  window: Window | null;
  /** The viewed moment. Follows the end of the run until the user scrubs. */
  time: number;
  following: boolean;
  proof: Verification;
  seek: (t: number | null) => void;
  playing: boolean;
  setPlaying: (playing: boolean) => void;
  speed: number;
  setSpeed: (speed: number) => void;
  lanes: Lane[];
  events: NetEvent[];
  /** Events at or before the viewed time whose type is shown. */
  visible: NetEvent[];
  records: NetworkRecords | null;
  recordsError: string | null;
  selected: Selected;
  pick: (selected: Selected) => void;
  hiddenStates: ReadonlySet<Status>;
  toggleState: (status: Status) => void;
  hiddenTypes: ReadonlySet<EventType>;
  toggleType: (type: EventType) => void;
  inferred: boolean;
  setInferred: (on: boolean) => void;
  expanded: ReadonlySet<string>;
  toggleExpanded: (lane: string) => void;
  full: boolean;
  setFull: (full: boolean) => void;
  peek: boolean;
  setPeek: (peek: boolean) => void;
}

const Context = createContext<Network | null>(null);

export function useNetwork(): Network {
  const network = useContext(Context);
  if (!network) throw new Error("useNetwork requires NetworkProvider");
  return network;
}

function toggled<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

export function NetworkProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const { project, runId, runs, attempts, activity, verified, detail, connection } = useStore();
  const active = usePathname() === "/network";
  const records = useResource<NetworkRecords>(active && project && runId ? `/api/projects/${project.id}/network?run=${runId}` : null, 5000);
  const [at, seek] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(SPEEDS[1]);
  const [selected, pick] = useState<Selected>({ kind: "orchestrator" });
  const [hiddenStates, setStates] = useState<ReadonlySet<Status>>(new Set());
  const [hiddenTypes, setTypes] = useState<ReadonlySet<EventType>>(new Set());
  const [inferred, setInferred] = useState(true);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [full, setFull] = useState(false);
  const [peek, setPeek] = useState(false);

  // A different run has a different time range and different lanes.
  useEffect(() => { seek(null); setPlaying(false); pick({ kind: "orchestrator" }); setExpanded(new Set()); }, [project?.id, runId]);
  useEffect(() => { if (!active) { setPlaying(false); setFull(false); } }, [active]);

  const now = useNow(active && connection !== "disconnected" && attempts.some(a => a.running));
  const run = runs.find(r => r.id === runId) ?? null;
  const window = useMemo(() => runWindow(attempts, run, now), [attempts, run, now]);
  const time = window === null ? 0 : at === null ? window.end : Math.min(window.end, Math.max(window.start, at));

  useEffect(() => {
    if (!playing || window === null) return;
    let last = Date.now();
    const timer = setInterval(() => {
      const tick = Date.now(), step = (tick - last) * speed;
      last = tick;
      seek(prev => {
        const next = (prev ?? window.start) + step;
        if (next < window.end) return next;
        setPlaying(false);
        return null;
      });
    }, 100);
    return () => clearInterval(timer);
  }, [playing, speed, window?.start, window?.end]);

  const tools = useMemo(() => {
    const recorded: ToolEvent[] = records.data?.tools ?? [];
    // A running attempt has no session in its record yet; the live view has its calls.
    const traced = new Set(recorded.map(t => t.attempt));
    const live = attempts.filter(a => a.running && !traced.has(a.id)).flatMap(a =>
      (agentFor(activity?.workers ?? [], a, activity?.run?.id ?? null)?.history ?? []).flatMap(h =>
        h.at === null || h.at < a.started ? [] : [{ attempt: a.id, at: h.at, kind: h.kind, text: h.text, failed: h.status === "failed" }]));
    return [...recorded, ...live];
  }, [records.data, attempts, activity]);

  const events = useMemo(() => window === null ? [] : buildEvents(attempts, tools, activity?.verifications ?? [], window),
    [attempts, tools, activity, window]);
  const visible = useMemo(() => events.filter(e => e.at <= time && !hiddenTypes.has(e.type)), [events, time, hiddenTypes]);

  const receipt = detail?.implementation.completion?.at ?? null;
  const proof = useMemo(() => ({ verified, at: receipt === null ? null : Date.parse(receipt) }), [verified, receipt]);

  const lanes = useMemo(() => {
    const byLane = new Map<string, Attempt[]>();
    for (const attempt of [...attempts].sort((a, b) => a.started.localeCompare(b.started))) {
      byLane.set(attempt.lane, [...(byLane.get(attempt.lane) ?? []), attempt]);
    }
    const runEnd = run?.endedAt ? Date.parse(run.endedAt) : null;
    return [...byLane].map(([name, list]) => ({ name, attempts: list, ...laneAt(list, proof, time, runEnd, at === null) }));
  }, [attempts, proof, time, run, at]);

  const toggleState = useCallback((s: Status) => setStates(prev => toggled(prev, s)), []);
  const toggleType = useCallback((t: EventType) => setTypes(prev => toggled(prev, t)), []);
  const toggleExpanded = useCallback((l: string) => setExpanded(prev => toggled(prev, l)), []);

  const value: Network = {
    window, time, following: at === null, proof, seek, playing, setPlaying, speed, setSpeed, lanes, events, visible,
    records: records.data, recordsError: records.error, selected, pick, hiddenStates, toggleState, hiddenTypes, toggleType,
    inferred, setInferred, expanded, toggleExpanded, full, setFull, peek, setPeek,
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
