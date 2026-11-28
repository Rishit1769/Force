import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
      <div className="min-w-0">
        <h1 className="text-sm font-semibold tracking-tight text-fg">{title}</h1>
        {subtitle !== undefined ? <p className="mt-0.5 text-2xs text-muted">{subtitle}</p> : null}
      </div>
      {actions !== undefined ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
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
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "ok" | "bad" | "warn" | "accent" | "neutral";
}): React.ReactElement {
  const colour =
    tone === "ok"
      ? "text-ok"
      : tone === "bad"
        ? "text-bad"
        : tone === "warn"
          ? "text-warn"
          : tone === "accent"
            ? "text-accent"
            : "text-fg";
  return (
    <div className="rounded border border-line bg-panel px-2.5 py-2">
      <div className="text-2xs uppercase tracking-wider text-muted">{label}</div>
      <div className={cn("dash-numeric mt-0.5 text-lg font-semibold leading-tight", colour)}>{value}</div>
      {hint !== undefined ? <div className="mt-0.5 truncate text-2xs text-muted" title={hint}>{hint}</div> : null}
    </div>
  );
}
