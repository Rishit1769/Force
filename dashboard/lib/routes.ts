/** The workstation screens, in activity-bar order. Tests read this list too. */
export const SCREENS = [
  { href: "/", label: "Execution timeline" },
  { href: "/graph", label: "Task dependency graph" },
  { href: "/network", label: "Command network" },
  { href: "/workers", label: "Worker sessions" },
  { href: "/inspector", label: "Execution inspector" },
  { href: "/locks", label: "Lock registry" },
  { href: "/logs", label: "Logs" },
  { href: "/explorer", label: "Project and plan explorer" },
] as const;
