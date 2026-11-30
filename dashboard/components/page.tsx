import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  subtitle,
  actions,
  icon: Icon,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
}): React.ReactElement {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        {Icon !== undefined ? (
          <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-line-2 bg-panel-2 text-accent">
            <Icon className="size-4" aria-hidden={true} />
          </span>
        ) : null}
        <div className="min-w-0">
          <h1 className="text-base font-semibold tracking-tight text-fg">{title}</h1>
          {subtitle !== undefined ? <p className="mt-0.5 text-xs text-muted">{subtitle}</p> : null}
        </div>
      </div>
      {actions !== undefined ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function Grid({
  columns = 3,
  className,
  children,
}: {
  columns?: 2 | 3 | 4;
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "grid gap-3",
        columns === 2
          ? "grid-cols-1 lg:grid-cols-2"
          : columns === 3
            ? "grid-cols-1 md:grid-cols-2 xl:grid-cols-3"
            : "grid-cols-2 xl:grid-cols-4",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Stack({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return <div className={cn("flex flex-col gap-3", className)}>{children}</div>;
}

export function Stat({
  label,
  value,
  hint,
  tone,
  icon: Icon,
  spark,
  unit,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "ok" | "bad" | "warn" | "accent" | "neutral";
  icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  /** Optional inline chart (e.g. <Sparkline/>) rendered under the value. */
  spark?: React.ReactNode;
  unit?: string;
}): React.ReactElement {
  const colour =
    tone === "ok" ? "text-ok" : tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : tone === "accent" ? "text-accent" : "text-fg";
  return (
    <div className="flex min-w-0 flex-col rounded-lg border border-line bg-panel px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-muted">{label}</span>
        {Icon !== undefined ? <Icon className="size-3.5 shrink-0 text-faint" aria-hidden={true} /> : null}
      </div>
      <div className={cn("dash-numeric mt-1 text-2xl font-semibold leading-tight tracking-tight", colour)}>
        {value}
        {unit !== undefined ? <span className="ml-1 text-xs font-normal text-muted">{unit}</span> : null}
      </div>
      {hint !== undefined ? <div className="mt-0.5 truncate text-2xs text-muted" title={hint}>{hint}</div> : null}
      {spark !== undefined ? <div className="mt-2 h-8">{spark}</div> : null}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }): React.ReactElement {
  return <div className={cn("skeleton", className)} aria-hidden="true" />;
}

export function EmptyState({
  icon: Icon,
  title,
  children,
}: {
  icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: string;
  children?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-8 text-center">
      {Icon !== undefined ? <Icon className="size-5 text-faint" aria-hidden={true} /> : null}
      <p className="text-xs font-medium text-fg">{title}</p>
      {children !== undefined ? <div className="max-w-md text-2xs text-muted">{children}</div> : null}
    </div>
  );
}
