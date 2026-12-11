"use client";
import { useStore } from "@/components/store";
import { useSelectRow } from "@/components/select-row";
import { Copy, Empty, PaneHead, stamp, time } from "@/components/ui";

const OWNERSHIP = {
  live: { label: "Active", status: "running" },
  terminated: { label: "Stale", status: "recovery" },
  unknown: { label: "Indeterminate", status: "failed" },
} as const;

export default function Page(): React.ReactElement {
  const { project, locks, loading } = useStore();
  const row = useSelectRow();
  const total = (locks?.leases.length ?? 0) + (locks?.legacy.length ?? 0);
  const stale = (locks?.leases ?? []).filter(l => l.ownership !== "live");

  return (
    <>
      <PaneHead title="LOCK REGISTRY" meta={locks ? `${total} worker lock${total === 1 ? "" : "s"} · read-only` : undefined} />
      <div className="scroll">
        <h3 className="section-title">Project run lock</h3>
        {locks?.run
          ? <table className="grid dense">
              <thead><tr><th>Type</th><th>Run</th><th>Orchestrator</th><th>Owner PID</th><th>Acquired</th></tr></thead>
              <tbody><tr><td>project</td><td>{locks.run.runId ?? "—"}</td><td>{locks.run.orchestrator === "claude" ? "Claude Code" : "Codex"}</td><td>{locks.run.pid}</td><td>{stamp(locks.run.acquiredAt)}</td></tr></tbody>
            </table>
          : <Empty>No project run lock is held.</Empty>}

        <h3 className="section-title">Worker lane locks</h3>
        {total === 0 ? <Empty>{loading ? "Loading locks…" : project ? "No worker lock is held for this project." : "No project selected."}</Empty> : (
          <table className="grid dense">
            <thead><tr><th>Lock</th><th>Type</th><th>Task</th><th>Owner PID</th><th>Acquired</th><th>Heartbeat</th><th>Ownership</th><th>Recovery</th></tr></thead>
            <tbody>
              {locks!.leases.map(l => (
                <tr key={l.name} {...row({ kind: "lock", id: l.name })}>
                  <td>{l.name}</td><td>lane lease</td><td>{l.task ?? "—"}</td><td>{l.pid ?? "—"}</td>
                  <td title={stamp(l.acquiredAt)}>{time(l.acquiredAt)}</td><td title="Diagnostic only">{time(l.heartbeat)}</td>
                  <td><span className="state" data-status={OWNERSHIP[l.ownership].status}>{OWNERSHIP[l.ownership].label}</span></td>
                  <td>{l.eligibility ?? "—"}</td>
                </tr>
              ))}
              {locks!.legacy.map(l => (
                <tr key={"legacy:" + l.name} {...row({ kind: "lock", id: "legacy:" + l.name })}>
                  <td>{l.name}</td><td>legacy directory</td><td>—</td><td>—</td><td>—</td><td>—</td>
                  <td><span className="state" data-status="failed">Legacy, no owner</span></td>
                  <td>{l.eligibility ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <h3 className="section-title">Stale-lock diagnostics</h3>
        {stale.length === 0 && (locks?.legacy.length ?? 0) === 0 ? <Empty>No stale, legacy or indeterminate lock.</Empty> : (
          <ul className="plain pad-x">
            {stale.map(l => <li key={l.name}><b>{l.name}</b>: {l.reason ?? OWNERSHIP[l.ownership].label}. Recovery: {l.eligibility ?? "unknown"}.</li>)}
            {locks!.legacy.map(l => <li key={l.name}><b>{l.name}</b>: {l.reason ?? "legacy directory lock"}. Recovery: {l.eligibility ?? "unknown"}.</li>)}
          </ul>
        )}
        <div className="pad-x">
          <p className="dim">Ownership is decided by process and boot identity, never by heartbeat age. Recovery is a terminal action, run from the repository directory (dry run first):</p>
          <pre className="raw">{"force recover-worker --dry-run TASK_ID\nforce recover-worker --apply TASK_ID"}</pre>
          <Copy text="force recover-worker --dry-run TASK_ID" label="Copy dry-run command" />
        </div>

        <h3 className="section-title">Recovery history</h3>
        {(locks?.recoveries.length ?? 0) === 0 ? <Empty>No lock has been recovered.</Empty> : (
          <table className="grid dense">
            <thead><tr><th>Recovered</th><th>Lock</th><th>Task</th><th>Previous PID</th><th>Run</th><th>Context</th></tr></thead>
            <tbody>
              {locks!.recoveries.map((r, i) => (
                <tr key={i}><td>{stamp(r.recoveredAt)}</td><td>{r.name}</td><td>{r.task ?? "—"}</td><td>{r.pid ?? "—"}</td><td>{r.run ?? "—"}</td><td>{r.context ?? "recovered on next acquisition"}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
