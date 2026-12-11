"use client";
import { useMemo, useState } from "react";
import { LogView } from "./log-view";
import { useStore } from "./store";
import { stamp } from "./ui";
import { useResource } from "@/lib/api";
import { parseLogLine } from "@/lib/model";
import type { LogContent } from "@/lib/types";

const TABS = ["Execution output", "Worker events", "Diagnostics", "Recovery history"] as const;

export function Dock(): React.ReactElement {
  const { project, runId, activity, execution, detail, locks, select, selection, prefs } = useStore();
  const [tab, setTab] = useState<(typeof TABS)[number]>(TABS[0]);
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState(true);
  // A run without an events file answers 404; show that as having no output.
  const events = useResource<LogContent>(tab === TABS[0] && project && runId ? `/api/projects/${project.id}/logs?run=${runId}&source=events` : null, 3000);

  const text = useMemo(() => {
    if (tab === "Execution output") return events.data?.lines ?? [];
    if (tab === "Worker events") {
      return (activity?.workers ?? []).flatMap(w => w.history.map(h => ({ at: h.at ?? "", line: `${stamp(h.at)}  ${w.task?.id ?? w.name}  ${h.kind}  ${h.text}` })))
        .sort((a, b) => a.at.localeCompare(b.at)).slice(-500).map(e => e.line);
    }
    if (tab === "Diagnostics") {
      const plan = detail?.implementation;
      return [
        ...(activity?.planIssue ? ["plan  " + activity.planIssue] : []),
        ...(plan?.reason ? ["plan  " + plan.reason] : []),
        ...(activity?.blockReason ? ["project blocked  " + activity.blockReason] : []),
        ...(plan?.plan?.blockers ?? []).map(b => "blocker  " + b),
        ...(plan?.plan?.ambiguities ?? []).map(a => "ambiguity  " + a),
        ...(execution?.blocks ?? []).map(b => `${stamp(b.at)}  lock contention  ${b.task} on ${b.lockName}: ${b.reason}`),
        ...(activity?.verifications ?? []).filter(v => !v.passed).map(v => `${stamp(v.at)}  check failed (exit ${v.exitCode ?? "?"})  ${v.command}  ${v.summary ?? ""}`),
      ];
    }
    return [
      ...(activity?.run?.prevRunId ? [`${stamp(activity.run.startedAt)}  run ${activity.run.id} resumed after ${activity.run.prevRunId}`] : []),
      ...(locks?.recoveries ?? []).map(r => `${stamp(r.recoveredAt)}  lock ${r.name} recovered  pid ${r.pid ?? "?"}  task ${r.task ?? "?"}`),
    ];
  }, [tab, events.data, activity, detail, execution, locks]);

  const lines = useMemo(() => {
    const needle = query.toLowerCase();
    return text.map(parseLogLine).filter(l => needle === "" || l.raw.toLowerCase().includes(needle));
  }, [text, query]);

  return (
    <>
      <div className="tabs" role="tablist">
        {TABS.map(name => <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => setTab(name)}>{name}</button>)}
        <span className="grow" />
        {!follow && <button type="button" className="button" onClick={() => setFollow(true)}>Resume follow</button>}
        <input type="search" placeholder="Search output" aria-label="Search output" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      <LogView lines={lines} wrap={prefs.wrap} follow={follow} onUserScroll={() => setFollow(false)}
        selected={selection?.kind === "line" && selection.source === tab ? selection.n : null}
        onSelect={line => select({ kind: "line", source: tab, ...line })} />
    </>
  );
}
