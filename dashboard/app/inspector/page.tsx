"use client";
import { useMemo, useState } from "react";
import { useNow } from "@/components/clock";
import { LogView } from "@/components/log-view";
import { useStore } from "@/components/store";
import { useSelectRow } from "@/components/select-row";
import { Copy, Empty, PaneHead, State, elapsed, stamp } from "@/components/ui";
import { useResource } from "@/lib/api";
import { attemptStatus, parseLogLine } from "@/lib/model";
import type { Attempt, LogContent } from "@/lib/types";

export default function Page(): React.ReactElement {
  const { project, tasks, execution, activity, selection, select, prefs, setPrefs, loading, connection } = useStore();
  const row = useSelectRow();
  const all = execution?.attempts ?? [];
  const now = useNow(connection !== "disconnected" && all.some(a => a.running));
  const [follow, setFollow] = useState(true);

  // The task being inspected survives selecting a log line or lock in the side panel.
  const [kept, setKept] = useState<{ task: string; attempt: string | null } | null>(null);
  const picked = selection?.kind === "attempt" ? all.find(a => a.id === selection.id) : undefined;
  const wanted = picked ? { task: picked.task, attempt: picked.id }
    : selection?.kind === "task" ? { task: selection.id.toUpperCase(), attempt: null } : null;
  if (wanted && (wanted.task !== kept?.task || wanted.attempt !== kept.attempt)) setKept(wanted);
  const taskId = (wanted ?? kept)?.task ?? (all.find(a => a.running) ?? all.at(-1))?.task ?? null;

  const task = tasks.find(t => t.id.toUpperCase() === taskId);
  const attempts = all.filter(a => a.task === taskId);
  const current: Attempt | undefined = attempts.find(a => a.id === (wanted ?? kept)?.attempt) ?? attempts.at(-1);

  const content = useResource<LogContent>(project && current?.output
    ? `/api/projects/${project.id}/logs?source=${encodeURIComponent("output:" + current.output)}` : null, 3000);
  const lines = useMemo(() => (content.data?.lines ?? []).map(parseLogLine), [content.data]);

  const artifacts = attempts.flatMap(a => [
    ...(a.brief ? [{ attempt: a, kind: "Brief", name: a.brief, file: execution?.briefs.find(f => f.name === a.brief) }] : []),
    ...(a.output ? [{ attempt: a, kind: "Output", name: a.output, file: execution?.outputs.find(f => f.name === a.output) }] : []),
  ]);
  const agent = current && activity?.workers.find(w => w.brief === current.brief && w.sessionId === current.session);

  return (
    <>
      <PaneHead title="EXECUTION INSPECTOR" meta={taskId ? `${taskId}${task ? " · " + task.description : ""}` : undefined}>
        <select className="field" aria-label="Task" value={taskId ?? ""} onChange={e => select({ kind: "task", id: e.target.value })}>
          {taskId === null && <option value="">no task</option>}
          {[...new Set([...tasks.map(t => t.id.toUpperCase()), ...all.map(a => a.task)])].map(id => <option key={id}>{id}</option>)}
        </select>
      </PaneHead>
      {taskId === null ? <Empty>{loading ? "Loading…" : "No task or attempt to inspect."}</Empty> : (
        <div className="split">
          <div className="attempts">
            <h3 className="section-title">Attempt history</h3>
            {attempts.length === 0 && <Empty>No attempt recorded for this task.</Empty>}
            {attempts.map(a => (
              <button type="button" key={a.id} className="attempt-card" aria-current={a.id === current?.id}
                onClick={() => { select({ kind: "attempt", id: a.id }); if (!prefs.inspectorOpen) setPrefs({ inspectorOpen: true }); }}>
                <span><b>Attempt #{a.number}</b><State status={attemptStatus(a, task?.state === "verified")} /></span>
                <span className="dim">{stamp(a.started)} · {elapsed(a.started, a.durationMs, a.running, now)}</span>
                <span className="dim">{a.lane} lane · exit {a.exit ?? "not recorded"}</span>
                {a.rotation && <span className="dim">new session: {a.rotation}</span>}
                <span className="dim">{a.verificationAtExit}</span>
              </button>
            ))}
          </div>
          <div className="output">
            <div className="tabs">
              <span className="meta mono">{current?.output ?? "no output file"}</span>
              {content.data?.truncated && <span className="warn">showing the last part of {content.data.size} bytes</span>}
              <span className="grow" />
              {!follow && <button type="button" className="button" onClick={() => setFollow(true)}>Resume follow</button>}
              {lines.length > 0 && <Copy text={lines.map(l => l.raw).join("\n")} label="Copy all" />}
            </div>
            {current?.output
              ? <LogView lines={lines} wrap={prefs.wrap} follow={follow} onUserScroll={() => setFollow(false)}
                  selected={selection?.kind === "line" && selection.source === current.output ? selection.n : null}
                  onSelect={line => select({ kind: "line", source: current.output!, ...line })} />
              : <Empty>{current ? "No output file is recorded for this attempt. Earlier output is kept only when a retry archives it." : "No attempt selected."}</Empty>}
            {content.error && <p className="banner">{content.error}</p>}
          </div>
          <div className="artifacts">
            <h3 className="section-title">Artifacts and observed changes</h3>
            {artifacts.length === 0 && !agent?.files.length ? <Empty>No artifacts recorded.</Empty> : (
              <table className="grid dense">
                <thead><tr><th>Kind</th><th>File</th><th>Attempt</th><th>Size</th><th>Modified</th></tr></thead>
                <tbody>
                  {artifacts.map(a => (
                    <tr key={a.kind + a.attempt.id} {...row({ kind: "attempt", id: a.attempt.id })}>
                      <td>{a.kind}</td><td>{a.name}</td><td>#{a.attempt.number}</td><td>{a.file ? a.file.size + " B" : "—"}</td><td>{stamp(a.file?.mtime ?? null)}</td>
                    </tr>
                  ))}
                  {(agent?.files ?? []).map(f => <tr key={f}><td>File touched</td><td>{f}</td><td>#{current!.number}</td><td>—</td><td>—</td></tr>)}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </>
  );
}
