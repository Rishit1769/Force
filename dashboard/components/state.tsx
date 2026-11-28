import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type Tone = "neutral" | "accent" | "ok" | "bad" | "warn" | "idle";

const TONES: Record<string, Tone> = {
  running: "accent",
  completed: "ok",
  done: "ok",
  ok: "ok",
  passed: "ok",
  approved: "ok",
  awaiting_approval: "warn",
  pending: "warn",
  awaiting: "warn",
  blocked: "bad",
  failed: "bad",
  denied: "bad",
  error: "bad",
  critical: "bad",
  interrupted: "idle",
  stopped: "idle",
  stale: "idle",
  idle: "idle",
  draft: "neutral",
  spec_ready: "neutral",
  queued: "neutral",
};

export function toneFor(state: string | null | undefined): Tone {
  if (state === null || state === undefined) return "neutral";
  return TONES[state.toLowerCase()] ?? "neutral";
}

export function StateDot({ tone, className }: { tone: Tone; className?: string }): React.ReactElement {
  const fill =
    tone === "ok"
      ? "bg-ok"
      : tone === "bad"
        ? "bg-bad"
        : tone === "warn"
          ? "bg-warn"
          : tone === "accent"
            ? "bg-accent"
            : tone === "idle"
              ? "bg-idle"
              : "bg-muted";
  return <span aria-hidden="true" className={cn("inline-block h-1.5 w-1.5 shrink-0 rounded-full", fill, className)} />;
}

export function StateBadge({
  state,
  className,
}: {
  state: string | null | undefined;
  className?: string;
}): React.ReactElement {
  const label = state === null || state === undefined || state === "" ? "unknown" : state;
  return (
    <Badge tone={toneFor(state)} className={className}>
      <StateDot tone={toneFor(state)} />
      {label}
    </Badge>
  );
}

/** Exit code badge: 0 is green, anything else red, null is neutral. */
export function ExitBadge({ code }: { code: number | null | undefined }): React.ReactElement {
  if (code === null || code === undefined) return <Badge tone="neutral">EXIT=—</Badge>;
  return <Badge tone={code === 0 ? "ok" : "bad"}>EXIT={code}</Badge>;
}

export function Bool({ value, yes = "yes", no = "no" }: { value: boolean; yes?: string; no?: string }): React.ReactElement {
  return <Badge tone={value ? "ok" : "bad"}>{value ? yes : no}</Badge>;
}
