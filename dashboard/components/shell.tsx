"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { Activity, FileText, FolderTree, GitFork, Lock, Network, PanelBottom, PanelLeft, PanelRight, ScanSearch, Users, type LucideIcon } from "lucide-react";
import { Dock } from "./dock";
import { Explorer } from "./explorer";
import { Inspector } from "./inspector";
import { NetworkFilters, NetworkInspector, NetworkStream } from "./network-panels";
import { useNetwork } from "./network-state";
import { useStore } from "./store";
import { SCREENS } from "@/lib/routes";

const ICONS: Record<string, LucideIcon> = {
  "/": Activity, "/graph": GitFork, "/network": Network, "/workers": Users, "/inspector": ScanSearch, "/locks": Lock, "/logs": FileText, "/explorer": FolderTree,
};

/** A draggable, keyboard-adjustable divider. `sign` is the drag direction that grows the panel. */
function Resizer({ axis, sign, value, min, max, label, onChange }: {
  axis: "x" | "y"; sign: 1 | -1; value: number; min: number; max: number; label: string; onChange: (value: number) => void;
}) {
  const clamp = (next: number) => Math.round(Math.min(max, Math.max(min, next)));
  return (
    <div className="resizer" data-axis={axis} role="separator" tabIndex={0} aria-label={label}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
      onPointerDown={event => {
        const from = axis === "x" ? event.clientX : event.clientY;
        const target = event.currentTarget;
        target.setPointerCapture(event.pointerId);
        target.onpointermove = move => onChange(clamp(value + sign * ((axis === "x" ? move.clientX : move.clientY) - from)));
        target.onpointerup = () => { target.onpointermove = null; target.onpointerup = null; };
      }}
      onKeyDown={event => {
        const grow = axis === "x" ? (sign === 1 ? "ArrowRight" : "ArrowLeft") : (sign === 1 ? "ArrowDown" : "ArrowUp");
        const shrink = axis === "x" ? (sign === 1 ? "ArrowLeft" : "ArrowRight") : (sign === 1 ? "ArrowUp" : "ArrowDown");
        if (event.key === grow || event.key === shrink) { event.preventDefault(); onChange(clamp(value + (event.key === grow ? 16 : -16))); }
      }} />
  );
}

const CONNECTION = { connecting: "Connecting", live: "Live", stale: "No heartbeat", disconnected: "Disconnected" } as const;

export function Shell({ children }: { children: React.ReactNode }): React.ReactElement {
  const { projects, project, execution, activity, runs, runId, selectRun, selectProject, prefs, setPrefs, connection, version, errors, tasks, locks, attempts } = useStore();
  const path = usePathname();
  const network = path === "/network";
  const { full, peek } = useNetwork();
  const bare = network && full;
  const router = useRouter();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const index = Number(/^Digit([1-9])$/.exec(event.code)?.[1]) - 1;
      if (event.altKey && SCREENS[index]) { event.preventDefault(); router.push(SCREENS[index].href); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  const running = (execution?.attempts ?? []).filter(a => a.running).length;
  const stale = (locks?.leases ?? []).filter(l => l.ownership === "terminated").length;
  const verified = tasks.filter(t => t.status === "completed").length;
  // Full-width screens have their own detail or output area, so the dock is not repeated there.
  const dock = path !== "/logs" && path !== "/inspector";

  return (
    <div className="workstation" data-full={bare}>
      <header className="titlebar">
        <strong className="brand"><span className="mark" aria-hidden="true">F</span>FORCE</strong>
        <span className="sep">/</span>
        <select aria-label="Project" value={project?.id ?? ""} onChange={e => selectProject(e.target.value)}>
          {!project && <option value="">no project</option>}
          {(projects ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {execution?.project.branch && <span className="branch" title="Current Git branch">⎇ {execution.project.branch}</span>}
        {activity?.run && <span className="dim">Orchestrator: {activity.run.orchestrator === "claude" ? "Claude Code" : "Codex"}</span>}
        {runs.length > 0 && (
          <select aria-label="Run" value={runId ?? ""} onChange={e => selectRun(e.target.value === runs[0].id ? null : e.target.value)}>
            {runs.map(run => <option key={run.id} value={run.id}>{run.id} · {run.endState ?? "open"}</option>)}
          </select>
        )}
        <span className="grow" />
        <button type="button" className="icon" aria-label="Toggle explorer" aria-pressed={prefs.explorerOpen} onClick={() => setPrefs({ explorerOpen: !prefs.explorerOpen })}><PanelLeft size={14} /></button>
        <button type="button" className="icon" aria-label="Toggle terminal dock" aria-pressed={prefs.dockOpen} onClick={() => setPrefs({ dockOpen: !prefs.dockOpen })} disabled={!dock}><PanelBottom size={14} /></button>
        <button type="button" className="icon" aria-label="Toggle inspector" aria-pressed={prefs.inspectorOpen} onClick={() => setPrefs({ inspectorOpen: !prefs.inspectorOpen })}><PanelRight size={14} /></button>
        <span className="readonly">READ-ONLY</span>
        <span className="connection" data-state={connection} role="status">● {CONNECTION[connection]}</span>
      </header>

      <nav className="activitybar" aria-label="Screens">
        {SCREENS.map((screen, index) => {
          const Icon = ICONS[screen.href];
          return (
            <Link key={screen.href} href={screen.href} aria-label={screen.label} aria-current={path === screen.href ? "page" : undefined}
              title={`${screen.label} (Alt+${index + 1})`}><Icon size={18} strokeWidth={1.6} aria-hidden="true" /></Link>
          );
        })}
      </nav>

      <div className="body">
        {prefs.explorerOpen && !bare && (
          <>
            <aside className="explorer" style={{ width: prefs.explorerWidth }} aria-label={network ? "Network filters" : "Project explorer"}>{network ? <NetworkFilters /> : <Explorer />}</aside>
            <Resizer axis="x" sign={1} value={prefs.explorerWidth} min={180} max={420} label="Resize explorer" onChange={v => setPrefs({ explorerWidth: v })} />
          </>
        )}
        <div className="center">
          {errors.length > 0 && <p className="banner" role="alert">Showing the last data received. {errors[0]}</p>}
          <main className="main">{children}</main>
          {dock && prefs.dockOpen && !bare && (
            <>
              <Resizer axis="y" sign={-1} value={prefs.dockHeight} min={90} max={520} label="Resize terminal dock" onChange={v => setPrefs({ dockHeight: v })} />
              <div className="dock" style={{ height: prefs.dockHeight }}>{network ? <NetworkStream /> : <Dock />}</div>
            </>
          )}
        </div>
        {(bare ? peek : prefs.inspectorOpen) && (
          <>
            <Resizer axis="x" sign={-1} value={prefs.inspectorWidth} min={240} max={520} label="Resize inspector" onChange={v => setPrefs({ inspectorWidth: v })} />
            <aside className="inspector" style={{ width: prefs.inspectorWidth }} aria-label="Inspector">{network ? <NetworkInspector /> : <Inspector />}</aside>
          </>
        )}
      </div>

      <footer className="statusbar">
        <span>{version ? "FORCE " + version : "FORCE"}</span>
        <span>{running} worker{running === 1 ? "" : "s"} running</span>
        <span>{verified}/{tasks.length} tasks verified</span>
        <span>{attempts.length} attempts in run</span>
        {stale > 0 && <span className="warn">{stale} stale lock{stale === 1 ? "" : "s"}</span>}
        <span className="grow" />
        <span>Local time · {CONNECTION[connection].toLowerCase()}</span>
      </footer>
    </div>
  );
}
