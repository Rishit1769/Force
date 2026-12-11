"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useConnection, useResource, useServerVersion, type Connection } from "@/lib/api";
import { attemptStatus, taskStatus, verifiedAttempts, type Status } from "@/lib/model";
import type { Activity, Attempt, Command, Execution, Locks, PlanPhase, PlanTask, Project, ProjectDetail, Run } from "@/lib/types";

export type Selection =
  | { kind: "task"; id: string }
  | { kind: "attempt"; id: string }
  | { kind: "lock"; id: string }
  | { kind: "line"; source: string; n: number; raw: string; at: number | null; type: string | null }
  | null;

const DEFAULTS = {
  explorerWidth: 260, inspectorWidth: 320, dockHeight: 190,
  explorerOpen: true, inspectorOpen: true, dockOpen: true,
  follow: true, wrap: false, zoom: 1, projectId: "" as string,
};
export type Prefs = typeof DEFAULTS;
const KEY = "force.workstation.v1";

export interface Task extends PlanTask { phase: PlanPhase; status: Status }

interface Store {
  projects: Project[] | null;
  project: Project | null;
  detail: ProjectDetail | null;
  activity: Activity | null;
  runs: Run[];
  execution: Execution | null;
  locks: Locks | null;
  tasks: Task[];
  /** Ids of the attempts whose work the plan records as verified. */
  verified: ReadonlySet<string>;
  statusOf: (attempt: Attempt) => Status;
  /** Attempts of the run being viewed, oldest first. */
  attempts: Attempt[];
  runId: string | null;
  selectRun: (id: string | null) => void;
  selectProject: (id: string) => void;
  selection: Selection;
  select: (selection: Selection) => void;
  prefs: Prefs;
  setPrefs: (patch: Partial<Prefs>) => void;
  connection: Connection;
  version: string | null;
  loading: boolean;
  errors: string[];
}

const Context = createContext<Store | null>(null);

export function useStore(): Store {
  const store = useContext(Context);
  if (!store) throw new Error("useStore requires StoreProvider");
  return store;
}

export function StoreProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [prefs, setState] = useState<Prefs>(DEFAULTS);
  const [ready, setReady] = useState(false);
  const [runChoice, setRunChoice] = useState<string | null>(null);
  const [selection, select] = useState<Selection>(null);

  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
      const next = { ...DEFAULTS } as Record<string, unknown>;
      for (const [key, value] of Object.entries(DEFAULTS)) if (typeof stored[key] === typeof value) next[key] = stored[key];
      if (window.innerWidth < 1100) next.inspectorOpen = false;
      setState(next as Prefs);
    } catch { /* Unreadable preferences fall back to the defaults. */ }
    setReady(true);
  }, []);
  const setPrefs = useCallback((patch: Partial<Prefs>) => setState(prev => {
    const next = { ...prev, ...patch };
    try { window.localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* Storage can be unavailable. */ }
    return next;
  }), []);

  const projectList = useResource<Project[]>("/api/projects", 5000);
  const projects = projectList.data;
  const project = useMemo(() => {
    if (!ready || !projects || projects.length === 0) return null;
    return projects.find(p => p.id === prefs.projectId)
      ?? projects.find(p => p.state === "running")
      ?? [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }, [ready, projects, prefs.projectId]);

  const { connection, changes } = useConnection(project?.id ?? null);
  const version = useServerVersion();
  const base = project ? "/api/projects/" + project.id : null;
  const detail = useResource<ProjectDetail>(base, 6000, changes);
  const command = useResource<Command>(base ? base + "/command" + (runChoice ? "?run=" + runChoice : "") : null, 4000, changes);
  const execution = useResource<Execution>(base ? base + "/execution" : null, 3000, changes);
  const locks = useResource<Locks>(base ? base + "/locks" : null, 5000, changes);

  const runs = command.data?.runs ?? detail.data?.runs ?? [];
  const runId = runChoice ?? command.data?.activity?.run?.id ?? runs[0]?.id ?? null;
  const attempts = useMemo(() => (execution.data?.attempts ?? []).filter(a => runId === null || a.run === runId), [execution.data, runId]);
  const tasks = useMemo(() => (detail.data?.implementation.plan?.phases ?? []).flatMap(phase =>
    phase.tasks.map(task => ({ ...task, phase, status: taskStatus(task, execution.data?.attempts ?? []) }))), [detail.data, execution.data]);

  const verified = useMemo(() => verifiedAttempts(execution.data?.attempts ?? [], tasks), [execution.data, tasks]);
  const statusOf = useCallback((attempt: Attempt) => attemptStatus(attempt, verified.has(attempt.id)), [verified]);

  const selectProject = useCallback((id: string) => { setPrefs({ projectId: id }); setRunChoice(null); select(null); }, [setPrefs]);
  const selectRun = useCallback((id: string | null) => { setRunChoice(id); select(null); }, []);

  const errors = [projectList.error, detail.error, command.error, execution.error, locks.error]
    .filter((error): error is string => error !== null);
  const store: Store = {
    projects, project, detail: detail.data, activity: command.data?.activity ?? null, runs,
    execution: execution.data, locks: locks.data, tasks, verified, statusOf, attempts, runId, selectRun, selectProject,
    selection, select, prefs, setPrefs, connection, version,
    loading: projectList.loading || (project !== null && (detail.loading || execution.loading)),
    errors,
  };
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
