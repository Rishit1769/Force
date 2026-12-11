"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNow } from "./clock";
import { useStore } from "./store";
import { Empty, PaneHead, time } from "./ui";
import { buildTimeline, duration, STATUS_LABEL, tickStep, type Status } from "@/lib/model";

const LABEL = 176;
const UNKNOWN = 96;
const MAX_WIDTH = 120_000;
const LEGEND: Status[] = ["completed", "unverified", "running", "recovery", "failed", "interrupted", "waiting"];

export function Timeline(): React.ReactElement {
  const { attempts, tasks, activity, runId, runs, execution, selection, select, prefs, setPrefs, loading, project, connection } = useStore();
  // Without a connection nothing new is known, so elapsed time stops advancing.
  const now = useNow(connection !== "disconnected" && (attempts.some(a => a.running) || runs.some(r => r.id === runId && r.endedAt === null)));
  const scroller = useRef<HTMLDivElement>(null);
  const auto = useRef(false);
  const [view, setView] = useState({ left: 0, width: 800 });

  const run = runs.find(r => r.id === runId) ?? null;
  const timeline = useMemo(() => {
    const verified = new Set(tasks.filter(t => t.state === "verified").map(t => t.id.toUpperCase()));
    return buildTimeline(attempts, verified, run, now);
  }, [attempts, tasks, run, now]);

  // Zoom 1 fits the whole run in the visible width.
  const space = Math.max(240, view.width - LABEL - 24);
  const span = timeline ? timeline.end - timeline.start : 1;
  const width = Math.min(MAX_WIDTH, space * prefs.zoom);
  const scale = width / span;
  const live = attempts.some(a => a.running) || run?.endedAt === null;
  const playhead = timeline && live ? (now - timeline.start) * scale : null;

  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setView(v => ({ ...v, width: node.clientWidth })));
    observer.observe(node);
    return () => observer.disconnect();
  }, [timeline === null]);
  // Follow keeps the playhead in view; scrolling by hand turns it off.
  useEffect(() => {
    const node = scroller.current;
    if (!node || !prefs.follow || playhead === null) return;
    const target = Math.max(0, playhead - space * 0.85);
    if (Math.abs(node.scrollLeft - target) > 1) { auto.current = true; node.scrollLeft = target; }
  }, [prefs.follow, playhead, space]);

  if (!project) return <Empty>{loading ? "Loading projects…" : "No project registered."}</Empty>;

  const step = tickStep(scale);
  const ticks: number[] = [];
  if (timeline) {
    const from = timeline.start + Math.max(0, view.left - 200) / scale;
    const to = Math.min(timeline.end, timeline.start + (view.left + view.width + 200) / scale);
    for (let t = Math.ceil(from / step) * step; t <= to && ticks.length < 200; t += step) ticks.push(t);
  }
  const tickLabel = (t: number) => step < 60_000 ? time(t) : time(t).slice(0, 5);
  const orchestrator = activity?.orchestrator;

  return (
    <>
      <PaneHead title="EXECUTION TIMELINE" meta={timeline ? `${time(timeline.start).slice(0, 5)}–${time(timeline.end).slice(0, 5)} · ${duration(span)}` : undefined}>
        <span className="legend">{LEGEND.map(s => <span key={s} data-status={s}><i />{STATUS_LABEL[s]}</span>)}</span>
        <button type="button" className="button" aria-label="Zoom out" onClick={() => setPrefs({ zoom: Math.max(1, prefs.zoom / 1.5) })}>−</button>
        <button type="button" className="button" title="Fit run to window" onClick={() => setPrefs({ zoom: 1 })}>{Math.round(prefs.zoom * 100)}%</button>
        <button type="button" className="button" aria-label="Zoom in" onClick={() => setPrefs({ zoom: Math.min(64, prefs.zoom * 1.5) })}>+</button>
        <button type="button" className="button" aria-pressed={prefs.follow} onClick={() => setPrefs({ follow: !prefs.follow })}>Follow</button>
      </PaneHead>
      {!timeline ? <Empty>{loading ? "Loading execution history…" : "No run or worker attempt is recorded for this project."}</Empty> : (
        <div className="timeline" ref={scroller} onScroll={event => {
          const left = event.currentTarget.scrollLeft;
          setView(v => ({ ...v, left }));
          if (auto.current) auto.current = false;
          else if (prefs.follow && Math.abs(left - view.left) > 4) setPrefs({ follow: false });
        }}>
          <div className="tl-inner" style={{ width: LABEL + width + 24 }}>
            <div className="tl-row tl-ruler">
              <div className="tl-label">WORKER LANE</div>
              <div className="tl-track">{ticks.map(t => <span key={t} className="tl-tick" style={{ left: (t - timeline.start) * scale }}>{tickLabel(t)}</span>)}</div>
            </div>
            <div className="tl-grid" aria-hidden="true">{ticks.map(t => <i key={t} style={{ left: LABEL + (t - timeline.start) * scale }} />)}</div>
            {run && (
              <div className="tl-row">
                <div className="tl-label"><b>orchestrator</b><span>{run.orchestrator === "claude" ? "Claude Code" : "Codex"}{run.model ? " · " + run.model : ""}</span></div>
                <div className="tl-track">
                  <div className="tl-block" data-status={run.endedAt === null ? "running" : run.endState === "completed" ? "completed" : run.endState === "failed" ? "failed" : "waiting"}
                    style={{ left: (Date.parse(run.startedAt) - timeline.start) * scale, width: Math.max(3, ((run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt)) * scale) }}
                    title={orchestrator?.status ?? run.endState ?? "open"}>
                    <b>{run.id}</b><span>{run.endState ?? "open"}</span>
                  </div>
                </div>
              </div>
            )}
            {timeline.lanes.map(lane => {
              const latest = lane.blocks[lane.blocks.length - 1];
              return (
                <div className="tl-row" key={lane.name}>
                  <div className="tl-label"><b>{lane.name}</b><span>Hermes · {latest.attempt.model}</span><em data-status={latest.status}>{STATUS_LABEL[latest.status]}</em></div>
                  <div className="tl-track">
                    {lane.blocks.map((block, index) => {
                      const left = (block.start - timeline.start) * scale;
                      const next = lane.blocks[index + 1];
                      const room = next ? (next.start - timeline.start) * scale - left - 2 : UNKNOWN;
                      const size = block.end === null ? Math.max(8, Math.min(UNKNOWN, room)) : Math.max(3, (block.end - block.start) * scale);
                      const length = block.end === null ? "end not recorded" : duration(block.end - block.start);
                      const label = `${block.attempt.task}${block.attempt.number > 1 ? " (#" + block.attempt.number + ")" : ""}`;
                      return (
                        <button type="button" key={block.attempt.id} className="tl-block" data-status={block.status} data-open={block.end === null}
                          aria-current={(selection?.kind === "attempt" && selection.id === block.attempt.id) || (selection?.kind === "task" && selection.id.toUpperCase() === block.attempt.task)}
                          style={{ left, width: size }} title={`${label} · ${STATUS_LABEL[block.status]} · ${length}`}
                          onClick={() => { select({ kind: "attempt", id: block.attempt.id }); if (!prefs.inspectorOpen) setPrefs({ inspectorOpen: true }); }}>
                          <b>{[label, tasks.find(t => t.id.toUpperCase() === block.attempt.task)?.description].filter(Boolean).join(" · ")}</b><span>{length}</span>
                        </button>
                      );
                    })}
                    {(execution?.blocks ?? []).filter(b => b.lane === lane.name && b.run === runId).map(b => (
                      <span key={b.task + b.at} className="tl-mark" style={{ left: (Date.parse(b.at) - timeline.start) * scale }}
                        title={`${time(b.at)} · ${b.task} blocked: ${b.reason}`}>◆</span>
                    ))}
                  </div>
                </div>
              );
            })}
            {timeline.lanes.length === 0 && <p className="empty">No worker attempt is recorded for this run. Checked and container runs have no workers.</p>}
            {playhead !== null && <div className="tl-playhead" style={{ left: LABEL + playhead }} aria-hidden="true" />}
          </div>
        </div>
      )}
    </>
  );
}
