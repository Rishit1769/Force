"use client";
import { useEffect, useMemo, useState } from "react";
import { LogView } from "@/components/log-view";
import { useStore } from "@/components/store";
import { Copy, Empty, PaneHead } from "@/components/ui";
import { useResource } from "@/lib/api";
import { parseLogLine, type LogLine } from "@/lib/model";
import type { LogContent, LogSource } from "@/lib/types";

const clock = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour12: false });

export default function Page(): React.ReactElement {
  const { project, runId, execution, selection, select, prefs, setPrefs } = useStore();
  const base = project && `/api/projects/${project.id}/logs${runId ? "?run=" + runId : ""}`;
  const listing = useResource<{ run: string | null; sources: LogSource[] }>(base, 5000);
  const sources = listing.data?.sources ?? [];
  const [choice, setChoice] = useState<string | null>(null);
  const source = sources.find(s => s.id === choice) ?? sources[0];

  const content = useResource<LogContent>(base && source
    ? base + (runId ? "&" : "?") + "source=" + encodeURIComponent(source.id) : null, 3000);

  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [paused, setPaused] = useState<LogLine[] | null>(null);
  const [anchor, setAnchor] = useState<[number, number] | null>(null);
  const live = useMemo(() => (content.data?.lines ?? []).map(parseLogLine), [content.data]);
  // Pausing keeps the lines on screen even while the file keeps growing.
  const all = paused ?? live;
  useEffect(() => { setPaused(null); setAnchor(null); setType(""); }, [source?.id, project?.id, runId]);

  const types = useMemo(() => [...new Set(all.flatMap(l => l.type ?? []))].sort(), [all]);
  const timed = all.some(l => l.at !== null);
  const lines = useMemo(() => {
    const needle = query.toLowerCase();
    return all.filter(l => (type === "" || l.type === type) &&
      (!timed || from === "" || (l.at !== null && clock(l.at) >= from)) &&
      (!timed || to === "" || (l.at !== null && clock(l.at).slice(0, to.length) <= to)) &&
      (needle === "" || l.raw.toLowerCase().includes(needle)));
  }, [all, query, type, from, to, timed]);

  /** Worker output files are named after the brief, which ties them to a task and session. */
  const attemptFor = (id: string) => execution?.attempts.find(a => id === "output:" + a.output);
  const copyText = (anchor ? lines.filter(l => l.n >= anchor[0] && l.n <= anchor[1]) : lines).map(l => l.raw).join("\n");
  const outputs = sources.filter(s => s.kind === "output");

  return (
    <>
      <PaneHead title="LOGS" meta={source ? source.label : undefined}>
        <input type="search" placeholder="Search" aria-label="Search log" value={query} onChange={e => setQuery(e.target.value)} />
        <select className="field" aria-label="Task or worker session" value={source?.kind === "output" ? source.id : ""}
          onChange={e => setChoice(e.target.value || null)}>
          <option value="">Orchestrator</option>
          {outputs.map(s => {
            const a = attemptFor(s.id);
            return <option key={s.id} value={s.id}>{a ? `${a.task} #${a.number} · ${a.session ?? a.id.slice(0, 8)}` : s.label}</option>;
          })}
        </select>
        <select className="field" aria-label="Event type" value={type} disabled={types.length === 0} onChange={e => setType(e.target.value)}
          title={types.length === 0 ? "These lines carry no event type" : "Event type recorded in the line"}>
          <option value="">All types</option>
          {types.map(t => <option key={t}>{t}</option>)}
        </select>
        <input className="field" type="time" step="1" aria-label="From time" value={from} disabled={!timed} onChange={e => setFrom(e.target.value)} />
        <input className="field" type="time" step="1" aria-label="To time" value={to} disabled={!timed} onChange={e => setTo(e.target.value)} />
        <button type="button" className="button" aria-pressed={paused === null} onClick={() => setPaused(paused === null ? live : null)}>{paused === null ? "Following" : "Paused"}</button>
        <button type="button" className="button" aria-pressed={prefs.wrap} onClick={() => setPrefs({ wrap: !prefs.wrap })}>Wrap</button>
        <Copy text={copyText} label={anchor ? "Copy selection" : "Copy shown"} />
      </PaneHead>
      <div className="logs">
        <nav className="streams" aria-label="Log streams">
          {(["events", "stderr", "output"] as const).map(kind => {
            const group = sources.filter(s => s.kind === kind);
            return group.length === 0 ? null : (
              <section key={kind}>
                <h3 className="section-title">{kind === "output" ? "Worker output" : kind === "events" ? "Orchestrator" : "Diagnostics"}</h3>
                {group.map(s => {
                  const a = attemptFor(s.id);
                  return (
                    <button type="button" key={s.id} aria-current={s.id === source?.id} title={s.label} onClick={() => setChoice(s.id)}>
                      <span className="name">{a ? `${a.task} #${a.number}` : s.label}</span><span className="dim">{s.size < 1024 ? s.size + " B" : Math.round(s.size / 1024) + " KB"}</span>
                    </button>
                  );
                })}
              </section>
            );
          })}
        </nav>
        <div className="output">
          {content.data?.truncated && <p className="graph-note">Showing the last part of a {Math.round(content.data.size / 1024)} KB log. Line numbers count from the start of this part.</p>}
          {content.error && <p className="banner">{content.error}</p>}
          {!source ? <Empty>{listing.loading ? "Loading log list…" : "No log has been written for this project and run."}</Empty> : (
            <LogView lines={lines} wrap={prefs.wrap} follow={paused === null} onUserScroll={() => setPaused(live)} range={anchor}
              selected={selection?.kind === "line" && selection.source === source.label ? selection.n : null}
              onSelect={(line, extend) => {
                const first = selection?.kind === "line" && selection.source === source.label ? selection.n : null;
                if (extend && first !== null) { setAnchor([Math.min(first, line.n), Math.max(first, line.n)]); return; }
                setAnchor(null);
                select({ kind: "line", source: source.label, ...line });
                if (!prefs.inspectorOpen) setPrefs({ inspectorOpen: true });
              }} />
          )}
        </div>
      </div>
    </>
  );
}
