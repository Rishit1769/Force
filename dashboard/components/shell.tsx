"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import {
  Activity,
  Bot,
  ChevronRight,
  Folder,
  Zap,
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
import { useApi } from "@/lib/api";
import type { Project, Src } from "@/lib/types";
import { projectCommandHref } from "@/lib/routes";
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
      className="inline-flex shrink-0 items-center gap-2 rounded-full border border-line bg-panel-2 px-2.5 py-1.5 text-2xs text-muted"
      title={`Stream: ${label.toLowerCase()} · last heartbeat ${state.lastTickAt === null ? "never" : clock(state.lastTickAt)} · data last changed ${state.lastDataAt === null ? "not yet" : clock(state.lastDataAt)}${state.error === null ? "" : ` · ${state.error}`}`}
      aria-live="polite"
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", colour, label === "Live" ? "live-dot" : undefined)} />
      <span className="text-fg">{label}</span>
      <span className="hidden 2xl:inline">· data updated {ago(state.lastDataAt, state.now || undefined)}</span>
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
    <div className="flex flex-col gap-3 px-2.5 pb-2">
      {groups.map((group) => (
        <div key={group}>
          {!collapsed
            ? <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-faint">{group}</div>
            : <div className="mx-2 mb-1 border-t border-line" aria-hidden="true" />}
          <ul className="flex flex-col gap-0.5">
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
                      "force-nav-link flex items-center gap-2.5 px-2.5 py-1.5 text-xs no-underline transition-colors hover:no-underline",
                      collapsed && "justify-center",
                      active ? "font-medium text-fg" : "text-muted hover:bg-panel-2 hover:text-fg",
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


function Brand({ collapsed = false }: { collapsed?: boolean }): React.ReactElement {
  return (
    <Link href="/" className="flex min-w-0 items-center gap-2.5 text-fg hover:no-underline" aria-label="FORCE Overview">
      <span className="force-brand grid size-8 shrink-0 place-items-center rounded-[10px]"><Zap className="size-4" aria-hidden="true" /></span>
      {!collapsed && <span className="text-sm font-bold tracking-[.16em]">FORCE</span>}
    </Link>
  );
}

function ProjectLocation({ onChange }: { onChange: (id: string | null) => void }): null {
  const pathname = usePathname();
  const params = useSearchParams();
  const id = params.get(pathname === "/projects/command" || pathname === "/projects" || pathname === "/git" || pathname === "/tests" ? "id" : "project");
  useEffect(() => { onChange(id); }, [id, onChange]);
  return null;
}

function ProjectShortcuts({ projects, current, running, collapsed, onNavigate }: {
  projects: Project[];
  current: string | null;
  running: ReadonlySet<string>;
  collapsed: boolean;
  onNavigate?: () => void;
}): React.ReactElement | null {
  if (projects.length === 0) return null;
  return (
    <div className="mx-2.5 mt-2 border-t border-line px-0 pb-4 pt-3">
      {!collapsed && <p className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-faint">Registered projects</p>}
      <ul className="grid gap-0.5">
        {projects.map(project => {
          const active = running.has(project.id);
          return (
            <li key={project.id}>
              <Link href={projectCommandHref(project.id)} onClick={onNavigate}
                title={project.name + (active ? " · running" : " · " + project.state)}
                aria-current={current === project.id ? "page" : undefined}
                className={cn("force-nav-link flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-muted hover:bg-panel-2 hover:text-fg hover:no-underline", collapsed && "justify-center")}>
                <span className="relative shrink-0">
                  <Folder className="size-4 text-accent" aria-hidden="true" />
                  {collapsed && active && <span className="absolute -right-1 -top-0.5 size-1.5 rounded-full bg-ok" aria-hidden="true" />}
                </span>
                <span className={collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>{project.name}</span>
                {!collapsed && active && <span className="size-1.5 shrink-0 rounded-full bg-ok" aria-hidden="true" />}
                {active && <span className="sr-only">running</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Shell({ children }: { children: React.ReactNode }): React.ReactElement {
  const pathname = usePathname();
  const router = useRouter();
  const { state } = useStreamContext();
  const registry = useApi<Src<Project[]>>("/api/projects", 30_000);
  const projects = registry.data?.available ? registry.data.data : [];
  const [current, setCurrent] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { setCollapsed(readCollapsed()); }, []);
  useEffect(() => { setDrawer(false); }, [pathname]);
  useEffect(() => {
    const element = dialog.current;
    if (drawer && element && !element.open) element.showModal();
    if (!drawer && element?.open) element.close();
  }, [drawer]);
  const toggle = (): void => {
    setCollapsed(value => {
      try { window.localStorage.setItem("force:sidebar", value ? "expanded" : "collapsed"); } catch { /* ignore */ }
      return !value;
    });
  };
  const command = pathname === "/projects/command";
  const selected = projects.find(project => project.id === current);
  const page = NAV.find(item => isActive(pathname, item.href))?.label ?? "Overview";
  const running = new Set(projects.filter(project => project.state === "running").map(project => project.id));
  for (const project of state.snapshot?.projectStates ?? []) {
    if (project.state === "running") running.add(project.id);
    else running.delete(project.id);
  }
  for (const run of state.snapshot?.runningRuns ?? []) running.add(run.projectId);

  return (
    <div className="flex min-h-screen items-start gap-[var(--shell-gap)] p-[var(--shell-gap)]">
      <Suspense fallback={null}><ProjectLocation onChange={setCurrent} /></Suspense>
      <aside aria-label="Dashboard sections" className={cn(
        "glass-nav sticky z-20 hidden shrink-0 flex-col transition-[width] duration-200 md:flex",
        collapsed ? "w-[61px]" : "w-[204px] xl:w-[218px]",
      )}>
        <div className={cn("flex min-h-15 items-center px-3.5", collapsed ? "justify-center" : "justify-between")}>
          <Brand collapsed={collapsed} />
          {!collapsed && <button type="button" onClick={toggle} className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-fg" aria-label="Collapse sidebar" title="Collapse sidebar">
            <PanelLeftClose className="size-4" aria-hidden="true" />
          </button>}
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto" aria-label="Dashboard navigation">
          <NavList collapsed={collapsed} pathname={pathname} />
          <ProjectShortcuts projects={projects} current={command ? current : null} running={running} collapsed={collapsed} />
        </nav>
        {collapsed ? (
          <button type="button" onClick={toggle} className="m-2 grid place-items-center rounded-lg p-2 text-muted hover:bg-panel-2 hover:text-fg" aria-label="Expand sidebar" title="Expand sidebar">
            <PanelLeftOpen className="size-4" aria-hidden="true" />
          </button>
        ) : <div className="border-t border-line px-3.5 py-2.5"><LiveIndicator /></div>}
      </aside>

      <dialog ref={dialog} id="force-mobile-navigation" aria-label="Navigation" onClose={() => setDrawer(false)}
        className="glass-nav fixed bottom-auto left-3 m-0 w-[min(280px,calc(100%_-_24px))] p-0 text-fg backdrop:bg-ink/75"
        onClick={event => { if (event.target === event.currentTarget) setDrawer(false); }}>
        {drawer && <div className="flex h-full flex-col">
          <div className="flex min-h-15 items-center justify-between px-3.5">
            <Brand />
            <button type="button" autoFocus onClick={() => setDrawer(false)} className="rounded-lg p-2 text-muted hover:bg-panel-2 hover:text-fg" aria-label="Close navigation"><X className="size-4" aria-hidden="true" /></button>
          </div>
          <nav className="min-h-0 flex-1 overflow-y-auto" aria-label="Dashboard navigation">
            <NavList collapsed={false} pathname={pathname} onNavigate={() => setDrawer(false)} />
            <ProjectShortcuts projects={projects} current={command ? current : null} running={running} collapsed={false} onNavigate={() => setDrawer(false)} />
          </nav>
        </div>}
      </dialog>

      <div className="min-w-0 flex-1">
        <header className="glass-topbar z-10 mb-6 flex min-h-13 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2 sm:px-4 lg:mb-8">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button type="button" onClick={() => setDrawer(true)} className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-panel-2 hover:text-fg md:hidden"
              aria-label="Open navigation" aria-controls="force-mobile-navigation" aria-expanded={drawer}>
              <Menu className="size-5" aria-hidden="true" />
            </button>
            <nav className="flex min-w-0 items-center gap-1.5 text-xs" aria-label="Breadcrumb">
              <Link href="/" className="hidden text-muted sm:inline">Workspace</Link>
              <ChevronRight className="hidden size-3.5 shrink-0 text-faint sm:block" aria-hidden="true" />
              {command ? <>
                <Link href="/projects" className="shrink-0 text-muted">Projects</Link>
                <ChevronRight className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
                <span aria-current="page" className="truncate font-medium text-fg">{selected?.name ?? "Command centre"}</span>
              </> : <span aria-current="page" className="truncate font-medium text-fg">{page}</span>}
            </nav>
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <select aria-label="Open a project command centre" value={selected?.id ?? ""}
              className="force-control w-[clamp(84px,25vw,192px)] truncate px-2 text-xs"
              onChange={event => router.push(event.target.value ? projectCommandHref(event.target.value) : "/projects")}>
              <option value="">Projects</option>
              {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            <LiveIndicator />
          </div>
        </header>
        <main className="mx-auto min-w-0 w-full max-w-[1600px] pb-6">{children}</main>
      </div>
    </div>
  );
}
