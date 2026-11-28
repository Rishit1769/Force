"use client";

import { useApi, setQueryParam } from "@/lib/api";
import type { Project, Src } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Client-side filter only: it rewrites the query string, never submits data.
 */
export function Select({
  label,
  value,
  options,
  onChange,
  placeholder,
  className,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}): React.ReactElement {
  return (
    <label className={cn("inline-flex items-center gap-1.5 text-2xs text-muted", className)}>
      <span className="whitespace-nowrap">{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-7 max-w-56 rounded border border-line-2 bg-panel px-1.5 text-xs text-fg focus-visible:border-accent"
      >
        {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Project filter bound to a query parameter (static-export friendly). */
export function ProjectPicker({
  param,
  value,
  label = "Project",
  placeholder = "All projects",
  onChange,
}: {
  param: string;
  value: string | null;
  label?: string;
  placeholder?: string;
  onChange?: (id: string | null) => void;
}): React.ReactElement {
  const projects = useApi<Src<Project[]>>("/api/projects", 15_000);
  const list = projects.data !== null && projects.data.available ? projects.data.data : [];
  const options = list.map((project) => ({
    value: project.id,
    label: `${project.name} · ${project.state}`,
  }));

  let note: string | null = null;
  if (projects.data !== null && !projects.data.available) {
    note = `Unavailable: ${projects.data.reason}`;
  } else if (value !== null && list.length > 0 && !list.some((project) => project.id === value)) {
    note = `No project with id ${value}`;
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        label={label}
        value={value ?? ""}
        placeholder={placeholder}
        options={options}
        onChange={(next) => {
          const id = next === "" ? null : next;
          if (onChange !== undefined) onChange(id);
          else setQueryParam(param, id);
        }}
      />
      {note !== null ? <span className="text-2xs text-bad">{note}</span> : null}
    </div>
  );
}
