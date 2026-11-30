"use client";
/**
 * Filters that survive live updates: values live in the URL query string (so
 * they are shareable) and fall back to the last choice in localStorage.
 */
import { useCallback, useEffect, useState } from "react";

import { setQueryParam, useQueryParam } from "@/lib/api";
import { cn } from "@/lib/utils";

export const RANGE_OPTIONS = [
  { value: "15m", label: "15m" },
  { value: "1h", label: "1h" },
  { value: "6h", label: "6h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "all", label: "All" },
] as const;

function stored(key: string): string | null {
  try { return window.localStorage.getItem(`force:${key}`); } catch { return null; }
}
function store(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(`force:${key}`);
    else window.localStorage.setItem(`force:${key}`, value);
  } catch { /* storage unavailable */ }
}

/** A filter value bound to `?name=` with a localStorage fallback. */
export function usePersistentParam(name: string, fallback: string): [string, (value: string) => void] {
  const fromUrl = useQueryParam(name);
  const [value, setValue] = useState<string>(fallback);
  useEffect(() => {
    setValue(fromUrl ?? stored(name) ?? fallback);
  }, [fromUrl, name, fallback]);
  const update = useCallback((next: string) => {
    setValue(next);
    store(name, next);
    setQueryParam(name, next === fallback ? null : next);
  }, [name, fallback]);
  return [value, update];
}

export function SegmentedControl({ value, onChange, options, label }: {
  value: string; onChange: (value: string) => void; options: readonly { value: string; label: string }[]; label: string;
}): React.ReactElement {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-line-2 bg-panel p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded px-2 py-0.5 text-2xs font-medium transition-colors",
            value === o.value ? "bg-panel-3 text-fg shadow-sm" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function RangePicker({ value, onChange }: { value: string; onChange: (value: string) => void }): React.ReactElement {
  return <SegmentedControl value={value} onChange={onChange} options={RANGE_OPTIONS} label="Time range" />;
}

export function SelectFilter({ label, value, onChange, options }: {
  label: string; value: string; onChange: (value: string) => void; options: { value: string; label: string }[];
}): React.ReactElement {
  return (
    <label className="inline-flex items-center gap-1.5 text-2xs text-muted">
      <span className="sr-only sm:not-sr-only">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="rounded-md border border-line-2 bg-panel px-2 py-1 text-2xs text-fg outline-none focus:border-accent"
      >
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}
