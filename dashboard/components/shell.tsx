"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Bot,
  FlaskConical,
  FolderGit2,
  Gauge,
  GitBranch,
  LayoutDashboard,
  ListChecks,
  OctagonAlert,
  Rows3,
  ShieldCheck,
  SquareTerminal,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useStreamContext } from "@/components/stream-provider";
import { clock } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  hint: string;
}

export const NAV: NavItem[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard, hint: "counts, runs, workers, quota" },
  { href: "/projects", label: "Projects", icon: FolderGit2, hint: "registry + per-project detail" },
  { href: "/orchestrators", label: "Orchestrators", icon: Workflow, hint: "claude / codex runs" },
  { href: "/workers", label: "Workers", icon: Bot, hint: "DeepSeek sessions" },
  { href: "/lanes", label: "Lanes", icon: Rows3, hint: "ds lane state files" },
  { href: "/tasks", label: "Tasks", icon: ListChecks, hint: "briefs ↔ outs" },
  { href: "/logs", label: "Logs", icon: SquareTerminal, hint: "live redacted tails" },
  { href: "/git", label: "Git", icon: GitBranch, hint: "commits, branch, dirty" },
  { href: "/tests", label: "Tests", icon: FlaskConical, hint: "verifications + AC matrix" },
  { href: "/usage", label: "Usage", icon: Gauge, hint: "OpenCode Go quota" },
  { href: "/blockers", label: "Blockers", icon: OctagonAlert, hint: "approvals, blocked" },
  { href: "/security", label: "Security", icon: ShieldCheck, hint: "events, gates, egress" },
  { href: "/system", label: "System", icon: Activity, hint: "health" },
];

export function LiveIndicator(): React.ReactElement {
  const { state } = useStreamContext();
  const live = state.connected && !state.stale;
  const label = state.connected ? (state.stale ? "stale" : "live") : "offline";
  const colour = live ? "bg-ok" : state.connected ? "bg-warn" : "bg-idle";
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded border border-line bg-panel px-1.5 py-0.5 text-2xs text-muted"
      title={`SSE /api/stream · last tick ${state.lastTickAt === null ? "never" : clock(state.lastTickAt)}${
        state.error === null ? "" : ` · ${state.error}`
      }`}
      aria-live="polite"
    >
      <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", colour)} />
      {label}
    </span>
  );
}

function isActive(pathname: string | null, href: string): boolean {
  if (pathname === null) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Shell({ children }: { children: React.ReactNode }): React.ReactElement {
  const pathname = usePathname();
  const { state } = useStreamContext();

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <nav
        aria-label="Dashboard sections"
        className="z-20 border-b border-line bg-panel/90 md:sticky md:top-0 md:h-screen md:w-52 md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-r"
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2 md:block">
          <Link href="/" className="flex items-baseline gap-2 text-fg no-underline hover:no-underline">
            <span className="font-mono text-xs font-semibold tracking-widest text-accent">FORCE</span>
            <span className="hidden text-2xs text-muted md:inline">dashboard</span>
          </Link>
          <div className="md:hidden">
            <LiveIndicator />
          </div>
        </div>
        <ul className="flex gap-0.5 overflow-x-auto px-2 pb-1.5 md:flex-col md:gap-px md:overflow-visible md:px-1.5 md:pb-3">
          {NAV.map((item) => {
            const active = isActive(pathname, item.href);
            const Icon = item.icon;
            return (
              <li key={item.href} className="shrink-0 md:w-full">
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  title={item.hint}
                  className={cn(
                    "flex items-center gap-2 whitespace-nowrap rounded px-2 py-1 text-xs no-underline transition-colors hover:no-underline md:w-full",
                    active
                      ? "bg-accent/12 text-accent"
                      : "text-muted hover:bg-panel-2 hover:text-fg",
                  )}
                >
                  <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-ink/95 px-3 py-1.5 backdrop-blur">
          <div className="flex min-w-0 items-center gap-2 text-2xs text-muted">
            <span className="font-mono">read-only</span>
            <span aria-hidden="true" className="text-line-2">
              ·
            </span>
            <span className="truncate">
              {state.snapshot === null
                ? "no snapshot yet"
                : `${state.snapshot.runningRuns.length} running · ${state.snapshot.activeWorkerCount} active workers`}
            </span>
          </div>
          <div className="hidden md:block">
            <LiveIndicator />
          </div>
        </header>
        <main className="min-w-0 flex-1 px-3 py-3 md:px-4">{children}</main>
      </div>
    </div>
  );
}
