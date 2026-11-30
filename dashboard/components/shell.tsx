"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Activity,
  Bot,
  FlaskConical,
  FolderGit2,
  Gauge,
  GitBranch,
  LayoutDashboard,
  ListChecks,
  Menu,
  OctagonAlert,
  PanelLeftClose,
  PanelLeftOpen,
  Rows3,
  SquareTerminal,
  Workflow,
  X,
  type LucideIcon,
} from "lucide-react";
import { useStreamContext } from "@/components/stream-provider";
import { ago, clock } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  hint: string;
  group: string;
}

export const NAV: NavItem[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard, hint: "operations dashboard", group: "Operations" },
  { href: "/projects", label: "Projects", icon: FolderGit2, hint: "registry, phases and coverage", group: "Operations" },
  { href: "/usage", label: "Usage", icon: Gauge, hint: "tokens, quota and cache efficiency", group: "Operations" },
  { href: "/orchestrators", label: "Orchestrators", icon: Workflow, hint: "Claude / Codex sessions", group: "Execution" },
  { href: "/workers", label: "Workers", icon: Bot, hint: "DeepSeek worker sessions", group: "Execution" },
  { href: "/lanes", label: "Lanes", icon: Rows3, hint: "persistent lanes and rotation", group: "Execution" },
  { href: "/tasks", label: "Tasks", icon: ListChecks, hint: "task board and dependencies", group: "Execution" },
  { href: "/git", label: "Git", icon: GitBranch, hint: "commit activity", group: "Delivery" },
  { href: "/tests", label: "Tests", icon: FlaskConical, hint: "verification results", group: "Delivery" },
  { href: "/blockers", label: "Blockers", icon: OctagonAlert, hint: "approvals, blockers, recovery", group: "Delivery" },
  { href: "/logs", label: "Logs", icon: SquareTerminal, hint: "structured log search", group: "Platform" },
  { href: "/system", label: "System", icon: Activity, hint: "host and process resources", group: "Platform" },
];

/**
 * Connectivity and data freshness are separate: the stream can be healthy while
 * nothing has changed (the server only pushes changes; heartbeats arrive every 15 s).
 */
export function LiveIndicator(): React.ReactElement {
  const { state } = useStreamContext();
  const label = !state.connected ? "Reconnecting" : state.stale ? "Unhealthy" : "Live";
  const colour = !state.connected ? "bg-idle" : state.stale ? "bg-warn" : "bg-ok";
  return (
    <span
      className="inline-flex items-center gap-2 rounded-md border border-line-2 bg-panel px-2 py-1 text-2xs text-muted"
      title={`Stream: ${label.toLowerCase()} · last heartbeat ${state.lastTickAt === null ? "never" : clock(state.lastTickAt)} · data last changed ${state.lastDataAt === null ? "not yet" : clock(state.lastDataAt)}${state.error === null ? "" : ` · ${state.error}`}`}
      aria-live="polite"
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", colour, label === "Live" ? "live-dot" : undefined)} />
      <span className="text-fg">{label}</span>
      <span className="hidden sm:inline">· data updated {ago(state.lastDataAt, state.now || undefined)}</span>
    </span>
  );
}

function isActive(pathname: string | null, href: string): boolean {
  if (pathname === null) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function readCollapsed(): boolean {
  try { return window.localStorage.getItem("force:sidebar") === "collapsed"; } catch { return false; }
}

function NavList({ collapsed, pathname, onNavigate }: { collapsed: boolean; pathname: string | null; onNavigate?: () => void }): React.ReactElement {
  const groups = [...new Set(NAV.map((item) => item.group))];
  return (
    <div className="flex flex-col gap-3 px-2 pb-4">
      {groups.map((group) => (
        <div key={group}>
          {!collapsed
            ? <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-faint">{group}</div>
            : <div className="mx-2 mb-1 border-t border-line" aria-hidden="true" />}
          <ul className="flex flex-col gap-px">
            {NAV.filter((item) => item.group === group).map((item) => {
              const active = isActive(pathname, item.href);
              const Icon = item.icon;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    title={collapsed ? `${item.label} — ${item.hint}` : item.hint}
                    className={cn(
                      "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-xs no-underline transition-colors hover:no-underline",
                      collapsed && "justify-center",
                      active ? "bg-accent/12 font-medium text-fg" : "text-muted hover:bg-panel-2 hover:text-fg",
                    )}
                  >
                    <Icon aria-hidden="true" className={cn("size-4 shrink-0", active ? "text-accent" : undefined)} />
                    {!collapsed ? <span className="truncate">{item.label}</span> : <span className="sr-only">{item.label}</span>}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function Shell({ children }: { children: React.ReactNode }): React.ReactElement {
  const pathname = usePathname();
  const { state } = useStreamContext();
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  useEffect(() => { setCollapsed(readCollapsed()); }, []);
  useEffect(() => { setDrawer(false); }, [pathname]);
  const toggle = (): void => {
    setCollapsed((value) => {
      try { window.localStorage.setItem("force:sidebar", value ? "expanded" : "collapsed"); } catch { /* ignore */ }
      return !value;
    });
  };
  const snapshot = state.snapshot;
  return (
    <div className="flex min-h-screen">
      <aside
        aria-label="Dashboard sections"
        className={cn(
          "sticky top-0 z-20 hidden h-screen shrink-0 flex-col border-r border-line bg-panel transition-[width] duration-150 md:flex",
          collapsed ? "w-14" : "w-56",
        )}
      >
        <div className={cn("flex h-12 items-center border-b border-line px-3", collapsed ? "justify-center" : "justify-between")}>
          <Link href="/" className="flex items-center gap-2 text-fg no-underline hover:no-underline" title="FORCE dashboard">
            <span className="grid size-6 place-items-center rounded-md bg-accent/15 font-mono text-[11px] font-bold text-accent">F</span>
            {!collapsed ? <span className="text-sm font-semibold tracking-tight">FORCE</span> : null}
          </Link>
          {!collapsed ? (
            <button type="button" onClick={toggle} className="rounded p-1 text-muted hover:bg-panel-2 hover:text-fg" aria-label="Collapse sidebar" title="Collapse sidebar">
              <PanelLeftClose className="size-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <nav className="flex-1 overflow-y-auto pt-3">
          <NavList collapsed={collapsed} pathname={pathname} />
        </nav>
        {collapsed ? (
          <button type="button" onClick={toggle} className="m-2 grid place-items-center rounded p-1.5 text-muted hover:bg-panel-2 hover:text-fg" aria-label="Expand sidebar" title="Expand sidebar">
            <PanelLeftOpen className="size-4" aria-hidden="true" />
          </button>
        ) : (
          <div className="border-t border-line px-4 py-3 text-2xs text-faint">Read-only observability. Execution never depends on this dashboard.</div>
        )}
      </aside>

      {drawer ? (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button type="button" className="absolute inset-0 bg-black/60" aria-label="Close navigation" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 flex w-64 flex-col border-r border-line bg-panel">
            <div className="flex h-12 items-center justify-between border-b border-line px-3">
              <span className="text-sm font-semibold">FORCE</span>
              <button type="button" onClick={() => setDrawer(false)} className="rounded p-1 text-muted hover:text-fg" aria-label="Close navigation"><X className="size-4" aria-hidden="true" /></button>
            </div>
            <nav className="flex-1 overflow-y-auto pt-3"><NavList collapsed={false} pathname={pathname} onNavigate={() => setDrawer(false)} /></nav>
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-12 items-center justify-between gap-3 border-b border-line bg-ink/90 px-3 backdrop-blur md:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button type="button" onClick={() => setDrawer(true)} className="rounded p-1 text-muted hover:text-fg md:hidden" aria-label="Open navigation">
              <Menu className="size-5" aria-hidden="true" />
            </button>
            <span className="truncate text-xs text-muted">
              {snapshot === null ? "Waiting for first snapshot…" : (
                <>
                  <span className="text-fg">{snapshot.runningRuns.length}</span> running orchestrator{snapshot.runningRuns.length === 1 ? "" : "s"}
                  <span className="mx-1.5 text-faint">·</span>
                  <span className="text-fg">{snapshot.activeWorkerCount}</span> active worker{snapshot.activeWorkerCount === 1 ? "" : "s"}
                </>
              )}
            </span>
          </div>
          <LiveIndicator />
        </header>
        <main className="min-w-0 flex-1 px-3 py-4 md:px-6 md:py-5">
          <div className="mx-auto w-full max-w-[1600px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
