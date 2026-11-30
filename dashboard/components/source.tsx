import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { clock, iso } from "@/lib/format";
import type { Src } from "@/lib/types";
import { cn } from "@/lib/utils";

export function Unavailable({ reason }: { reason: string }): React.ReactElement {
  return (
    <div role="status" className="rounded-xl border border-bad/30 bg-bad/5 px-3 py-2.5 text-xs text-bad">
      <span className="font-medium">Unavailable:</span> <span className="text-bad/90">{reason}</span>
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="px-1 py-3 text-xs text-muted">{children}</div>;
}

export function Loading(): React.ReactElement {
  return <div className="px-1 py-3 text-xs text-muted">Reading…</div>;
}

/** `at` timestamp + stale marker for a source block. */
export function SourceMeta({
  at,
  stale,
  className,
}: {
  at: string | null | undefined;
  stale?: boolean;
  className?: string;
}): React.ReactElement {
  return (
    <span className={cn("flex items-center gap-1.5", className)}>
      <Badge tone="neutral" title={at ?? undefined}>
        at {clock(at)}
      </Badge>
      {stale === true ? <Badge tone="warn">stale</Badge> : null}
    </span>
  );
}

export interface PanelProps {
  title: React.ReactNode;
  description?: string;
  /** Read time of the source behind this panel. */
  at?: string | null;
  stale?: boolean;
  /** Set to a reason to render the explicit unavailable state. */
  unavailable?: string | null;
  isEmpty?: boolean;
  empty?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}

/**
 * A card with a source header: `at`, `stale`, "Unavailable: <reason>" or a
 * caller-supplied empty state. Nothing is fetched here.
 */
export function Panel({
  title,
  description,
  at,
  stale,
  unavailable,
  isEmpty = false,
  empty,
  actions,
  className,
  bodyClassName,
  children,
}: PanelProps): React.ReactElement {
  let body: React.ReactNode;
  if (unavailable !== undefined && unavailable !== null) {
    body = <Unavailable reason={unavailable} />;
  } else if (isEmpty) {
    body = <Empty>{empty ?? "No records."}</Empty>;
  } else {
    body = children;
  }

  return (
    <Card className={className}>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle>{title}</CardTitle>
          {description !== undefined ? <CardDescription>{description}</CardDescription> : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {at !== undefined && at !== null ? <SourceMeta at={at} stale={stale} /> : null}
          {actions}
        </div>
      </CardHeader>
      <CardContent className={cn(bodyClassName, bodyClassName === "p-0" && "sm:p-0")}>{body}</CardContent>
    </Card>
  );
}

export interface SourceProps<T> {
  title: React.ReactNode;
  description?: string;
  source: Src<T> | null;
  children: (data: T) => React.ReactNode;
  isEmpty?: (data: T) => boolean;
  empty?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}

/** A `Panel` wired to one collector result. */
export function Source<T>({
  source,
  children,
  isEmpty,
  empty,
  ...rest
}: SourceProps<T>): React.ReactElement {
  const available = source !== null && source.available;
  return (
    <Panel
      {...rest}
      at={available ? source.at : null}
      stale={available ? source.stale : undefined}
      unavailable={source !== null && !source.available ? source.reason : null}
      isEmpty={available && isEmpty !== undefined ? isEmpty(source.data) : false}
      empty={empty}
    >
      {available ? children(source.data) : null}
    </Panel>
  );
}

/**
 * Gate on a `Src<T>` without a card: for pages whose whole payload is one
 * source. Renders the explicit unavailable state, never partial data.
 */
export function SrcGate<T>({
  source,
  children,
  isEmpty,
  empty,
}: {
  source: Src<T> | null;
  children: (data: T) => React.ReactNode;
  isEmpty?: (data: T) => boolean;
  empty?: React.ReactNode;
}): React.ReactElement {
  if (source === null) return <Loading />;
  if (!source.available) return <Unavailable reason={source.reason} />;
  if (isEmpty !== undefined && isEmpty(source.data)) {
    return <Empty>{empty ?? "No records."}</Empty>;
  }
  return <>{children(source.data)}</>;
}

/** Small key/value grid used across detail panes. */
export function Kv({
  items,
  columns = 3,
}: {
  items: { label: string; value: React.ReactNode }[];
  columns?: number;
}): React.ReactElement {
  return (
    <dl
      className={cn(
        "grid gap-x-3 gap-y-1.5",
        columns === 2
          ? "grid-cols-2"
          : columns === 4
            ? "grid-cols-2 md:grid-cols-4"
            : "grid-cols-2 md:grid-cols-3",
      )}
    >
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <dt className="text-2xs uppercase tracking-wider text-muted">{item.label}</dt>
          <dd
            className="truncate text-xs text-fg"
            title={typeof item.value === "string" ? item.value : undefined}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Mono({
  children,
  className,
  title,
}: {
  children: React.ReactNode;
  className?: string;
  title?: string;
}): React.ReactElement {
  return (
    <span className={cn("font-mono text-2xs", className)} title={title}>
      {children}
    </span>
  );
}

export function Time({ value }: { value: string | null | undefined }): React.ReactElement {
  return (
    <span className="font-mono text-2xs text-muted" title={iso(value)}>
      {clock(value)}
    </span>
  );
}
