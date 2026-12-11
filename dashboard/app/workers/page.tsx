"use client";
import { useMemo, useState } from "react";
import { useNow } from "@/components/clock";
import { useStore } from "@/components/store";
import { useSelectRow } from "@/components/select-row";
import { Empty, PaneHead, State, elapsed, stamp, time } from "@/components/ui";
import { attemptStatus, STATUS_LABEL, type Status } from "@/lib/model";

type Key = "id" | "task" | "state" | "started" | "elapsed" | "attempt" | "lane";
const COLUMNS: { label: string; key?: Key }[] = [
  { label: "Attempt", key: "id" }, { label: "Task", key: "task" }, { label: "Lane", key: "lane" }, { label: "Session" }, { label: "Integration" },
  { label: "Process" }, { label: "State", key: "state" }, { label: "Started", key: "started" }, { label: "Elapsed", key: "elapsed" },
  { label: "Heartbeat" }, { label: "Try", key: "attempt" },
];

export default function Page(): React.ReactElement {
  const { execution, locks, tasks, loading, connection } = useStore();
  const row = useSelectRow();
  const all = execution?.attempts ?? [];
  const now = useNow(connection !== "disconnected" && all.some(a => a.running));
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Status | "">("");
  const [lane, setLane] = useState("");
  const [sort, setSort] = useState<{ key: Key; down: boolean }>({ key: "started", down: true });

  const rows = useMemo(() => all.map(a => {
    const state = attemptStatus(a, tasks.some(t => t.id.toUpperCase() === a.task && t.state === "verified"));
    const process = a.running ? execution?.live.find(w => w.run === a.run && w.brief === a.brief) : undefined;
    // A lease belongs to the process now holding the lane, so only a running attempt can claim it.
    const lease = a.running ? locks?.leases.find(l => l.name === a.lane && l.task === a.task) : undefined;
    return { a, state, process, lease };
  }), [all, tasks, execution, locks]);

  const needle = query.trim().toLowerCase();
  const shown = rows
    .filter(r => (status === "" || r.state === status) && (lane === "" || r.a.lane === lane) &&
      (needle === "" || [r.a.id, r.a.task, r.a.session, r.a.run, r.a.lane].some(v => v?.toLowerCase().includes(needle))))
    .sort((x, y) => {
      const value = (r: typeof x): string | number => ({
        id: r.a.id, task: r.a.task, state: STATUS_LABEL[r.state], started: r.a.started,
        elapsed: r.a.running ? now - Date.parse(r.a.started) : r.a.durationMs ?? -1, attempt: r.a.number, lane: r.a.lane,
      })[sort.key];
      const left = value(x), right = value(y);
      const order = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
      return sort.down ? -order : order;
    });

  return (
    <>
      <PaneHead title="WORKER SESSIONS" meta={`${shown.length} of ${rows.length} attempts · all runs`}>
        <input type="search" placeholder="Filter id, task, session" aria-label="Filter attempts" value={query} onChange={e => setQuery(e.target.value)} />
        <select className="field" aria-label="State filter" value={status} onChange={e => setStatus(e.target.value as Status | "")}>
          <option value="">All states</option>
          {[...new Set(rows.map(r => r.state))].map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
        <select className="field" aria-label="Lane filter" value={lane} onChange={e => setLane(e.target.value)}>
          <option value="">All lanes</option>
          {[...new Set(rows.map(r => r.a.lane))].map(l => <option key={l}>{l}</option>)}
        </select>
      </PaneHead>
      <div className="scroll">
        {rows.length === 0 ? <Empty>{loading ? "Loading attempts…" : "No worker attempt is recorded for this project."}</Empty> : (
          <table className="grid dense">
            <thead>
              <tr>
                {COLUMNS.map(column => (
                  <th key={column.label} aria-sort={column.key && sort.key === column.key ? (sort.down ? "descending" : "ascending") : undefined}>
                    {column.key
                      ? <button type="button" onClick={() => setSort(s => ({ key: column.key!, down: s.key === column.key ? !s.down : false }))}>
                          {column.label}{sort.key === column.key ? (sort.down ? " ↓" : " ↑") : ""}
                        </button>
                      : column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map(({ a, state, process, lease }) => (
                <tr key={a.id} {...row({ kind: "attempt", id: a.id })}>
                  <td className="nowrap" title={a.id}>{a.id.slice(0, 8)}</td>
                  <td>{a.task}</td>
                  <td>{a.lane}</td>
                  <td title={a.session ?? "not recorded"}>{a.session?.slice(0, 12) ?? "—"}</td>
                  <td className="nowrap" title={"Hermes · OpenCode Go · " + a.model}>Hermes · OpenCode</td>
                  <td className="nowrap">{process ? "PID " + process.pid : "—"}</td>
                  <td className="nowrap"><State status={state} /></td>
                  <td className="nowrap" title={stamp(a.started)}>{time(a.started)}</td>
                  <td className="nowrap">{elapsed(a.started, a.durationMs, a.running, now)}</td>
                  <td className="nowrap" title="Diagnostic only; ownership is decided by process identity">{lease?.heartbeat ? time(lease.heartbeat) : "—"}</td>
                  <td>{a.number}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {rows.length > 0 && shown.length === 0 && <Empty>No attempt matches these filters.</Empty>}
      </div>
    </>
  );
}
