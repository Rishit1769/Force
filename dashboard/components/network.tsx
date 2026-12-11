"use client";
import { useEffect, useRef, useState } from "react";
import { SPEEDS, useNetwork, type Lane } from "./network-state";
import { useStore } from "./store";
import { elapsed, Empty, PaneHead, stamp, time as clock } from "./ui";
import { duration, STATUS_LABEL } from "@/lib/model";
import { BOX, EVENT_LABEL, inferredRelations, layoutNetwork, pointAlong, verifiedBy, type Placed } from "@/lib/network";

const MIN_ZOOM = 0.35, MAX_ZOOM = 2;
const ACTIVE = new Set(["running", "recovery"]);
export const orchestratorName = (id: string | undefined): string => id === "claude" ? "Claude Code" : id === "codex" ? "Codex" : "Orchestrator";

const line = (path: [number, number][]): string => path.map((p, i) => (i ? "L" : "M") + p[0] + " " + p[1]).join(" ");
/** The attempts an expanded node lists: the latest few dispatched by the viewed time. */
const listed = (lane: Lane, time: number) => lane.attempts.filter(a => Date.parse(a.started) <= time).slice(-6);
const nodeHeight = (lane: Lane, time: number) => 44 + Math.max(1, listed(lane, time).length) * 17;

function Node({ lane, place }: { lane: Lane; place: Placed }) {
  const { selected, pick, hiddenStates, expanded, toggleExpanded, events, time, setPeek, full, proof, following } = useNetwork();
  const { prefs, setPrefs } = useStore();
  const open = expanded.has(lane.name);
  const attempt = lane.attempt;
  const current = (selected.kind === "lane" || selected.kind === "connection") && selected.lane === lane.name;
  const last = events.filter(e => e.lane === lane.name && e.at <= time).at(-1);
  const inspect = () => { pick({ kind: "lane", lane: lane.name }); if (full) setPeek(true); else if (!prefs.inspectorOpen) setPrefs({ inspectorOpen: true }); };
  return (
    <div className="net-node" data-status={lane.status} data-dim={hiddenStates.has(lane.status)} aria-current={current}
      style={{ left: place.x, top: place.y, width: BOX.width }}>
      <span className="net-port" data-side={place.side} aria-hidden="true" />
      <button type="button" className="net-body" onClick={inspect} aria-label={`Inspect ${lane.name}, ${STATUS_LABEL[lane.status]}`}>
        <b className="net-name">{lane.name}</b>
        <span className="net-task">{attempt ? attempt.task : lane.attempts[0].task}</span>
        <span className="net-sub">{attempt ? `${attempt.model} · ${attempt.session ? attempt.session.slice(-8) : attempt.running ? "session pending" : "no session recorded"}` : "not dispatched at this time"}</span>
        <span className="net-foot">
          <span className="state">{STATUS_LABEL[lane.status]}{attempt && attempt.number > 1 ? ` · attempt ${attempt.number}` : ""}</span>
          <span>{lane.elapsedMs === null ? "—" : duration(lane.elapsedMs)}</span>
        </span>
      </button>
      <button type="button" className="net-expand" aria-expanded={open} aria-label={(open ? "Collapse " : "Expand ") + lane.name} onClick={() => toggleExpanded(lane.name)}>{open ? "−" : "+"}</button>
      {open && (
        <div className="net-more">
          {listed(lane, time).map(a => {
            const ended = !a.running && a.durationMs !== null && Date.parse(a.started) + a.durationMs <= time;
            return (
              <div key={a.id} title={`${a.task} attempt ${a.number}, dispatched ${stamp(a.started)}`}><span>#{a.number} {a.task}</span>
                <span className="state" data-status={!ended ? "running" : a.exit === null ? "interrupted" : a.exit !== 0 ? "failed" : verifiedBy(proof, a.id, time, following) ? "completed" : "unverified"}>
                  {!ended ? "open" : a.exit === null ? "no exit" : verifiedBy(proof, a.id, time, following) ? "verified" : "exit " + a.exit}
                </span></div>
            );
          })}
          {listed(lane, time).length === 0 && <div><span>no attempt yet</span></div>}
          <p title={last?.text}>{last ? last.text : "no events yet"}</p>
        </div>
      )}
    </div>
  );
}

export function Network(): React.ReactElement {
  const net = useNetwork();
  const { window: range, time, lanes, events, visible, selected, pick, expanded, playing, full } = net;
  const { project, activity, runs, runId, tasks, detail, loading } = useStore();
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const [size, setSize] = useState({ width: 900, height: 500 });
  const [view, setView] = useState<{ zoom: number | null; x: number; y: number }>({ zoom: null, x: 0, y: 0 });

  const ready = range !== null && lanes.length > 0;
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ready]);
  useEffect(() => { setView({ zoom: null, x: 0, y: 0 }); }, [runId, full]);

  const layout = layoutNetwork(lanes.map(lane => ({ name: lane.name, extra: expanded.has(lane.name) ? nodeHeight(lane, time) : 0 })));
  const fit = Math.max(MIN_ZOOM, Math.min(1.15, (size.width - 16) / (layout.halfWidth * 2), (size.height - 24) / (layout.halfHeight * 2)));
  const zoom = view.zoom ?? fit;
  const ox = size.width / 2 + view.x, oy = size.height / 2 + view.y;
  // The minimap is for finding what is off screen; otherwise it only covers nodes.
  const overflowing = layout.halfWidth * zoom > size.width / 2 - Math.abs(view.x) || layout.halfHeight * zoom > size.height / 2 - Math.abs(view.y);
  const zoomBy = (factor: number) => setView(v => ({ ...v, zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (v.zoom ?? fit) * factor)) }));

  const run = runs.find(r => r.id === runId);
  const place = new Map(layout.nodes.map(n => [n.lane, n]));
  const active = lanes.filter(l => ACTIVE.has(l.status)).length;
  const failed = lanes.filter(l => l.status === "failed").length;
  const orchestratorEvents = visible.filter(e => e.direction !== "local");
  const focus = selected.kind === "lane" || selected.kind === "connection" ? selected.lane : null;
  const relations = net.inferred && focus
    ? inferredRelations(lanes.flatMap(l => l.attempts), detail?.implementation.plan?.phases ?? [], focus).slice(0, 6) : [];

  // A packet is drawn for events just before the viewed time, while playing or following a live run.
  const span = Math.max(3000, playing ? net.speed * 1500 : 3000);
  const live = lanes.some(l => l.attempt?.running);
  const packets = playing || (net.following && live) ? visible.filter(e => e.lane && time - e.at <= span).slice(-40) : [];

  const jump = (direction: 1 | -1) => {
    const shown = events.filter(e => !net.hiddenTypes.has(e.type));
    const hit = direction > 0 ? shown.find(e => e.at > time) : shown.filter(e => e.at < time).at(-1);
    if (hit) { net.setPlaying(false); net.seek(hit.at); pick({ kind: "event", id: hit.id }); }
  };
  const total = range ? range.end - range.start : 1;
  const left = (t: number) => (range ? (t - range.start) / total * 100 : 0) + "%";

  return (
    <>
      <PaneHead title="COMMAND NETWORK" meta={ready ? `${lanes.length} worker lanes · ${active} active · ${failed} failed` : ""}>
        {full && <button type="button" className="button" aria-pressed={net.peek} onClick={() => net.setPeek(!net.peek)}>Inspector</button>}
        <button type="button" className="button" onClick={() => setView({ zoom: null, x: 0, y: 0 })}>Fit</button>
        <button type="button" className="button" aria-pressed={full} onClick={() => net.setFull(!full)}>{full ? "Exit full screen" : "Full screen"}</button>
      </PaneHead>
      {!ready ? (
        <Empty>{loading ? "Reading records…" : project ? "This run has no recorded worker attempts." : "No project selected."}</Empty>
      ) : (
        <>
          <div ref={canvas} className="net-canvas" style={{ backgroundSize: `${22 * zoom}px ${22 * zoom}px`, backgroundPosition: `${ox}px ${oy}px` }}
            onPointerDown={event => {
              if ((event.target as Element).closest("button, .net-hit, .net-node, .net-packet, .net-relation")) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { x: event.clientX, y: event.clientY, px: view.x, py: view.y };
            }}
            onPointerMove={event => {
              const from = drag.current;
              if (from) setView(v => ({ ...v, x: from.px + event.clientX - from.x, y: from.py + event.clientY - from.y }));
            }}
            onPointerUp={() => { drag.current = null; }}
            onPointerCancel={() => { drag.current = null; }}
            onWheel={event => zoomBy(event.deltaY < 0 ? 1.08 : 1 / 1.08)}>
            <div className="net-world" style={{ transform: `translate(${ox}px, ${oy}px) scale(${zoom})` }}>
              <svg className="net-edges" width="1" height="1">
                {layout.nodes.map(node => {
                  const lane = lanes.find(l => l.name === node.lane)!;
                  const chosen = focus === node.lane;
                  const end = node.path[3];
                  return (
                    <g key={node.lane} data-status={lane.status} data-selected={chosen}>
                      <path className="net-edge" d={line(node.path)} />
                      {lane.status !== "waiting" && <path className="net-arrow" d={`M${end[0] - node.side * 8} ${end[1] - 4}L${end[0]} ${end[1]}L${end[0] - node.side * 8} ${end[1] + 4}Z`} />}
                      <path className="net-hit net-connection" d={line(node.path)} role="button" tabIndex={0} aria-label={"Connection to " + node.lane}
                        onClick={() => pick({ kind: "connection", lane: node.lane })}
                        onKeyDown={event => { if (event.key === "Enter") pick({ kind: "connection", lane: node.lane }); }} />
                    </g>
                  );
                })}
                {relations.map((relation, index) => {
                  const a = place.get(relation.from), b = place.get(relation.to);
                  if (!a || !b) return null;
                  const outer = (p: Placed) => p.side > 0 ? p.x + BOX.width : p.x;
                  const ay = a.y + 66, by = b.y + 74;
                  const lane = a.side * (BOX.offset + BOX.width + 18 + index * 15);
                  const d = a.side === b.side ? `M${outer(a)} ${ay}H${lane}V${by}H${outer(b)}`
                    : `M${outer(a)} ${ay}H${lane}V${-layout.halfHeight - 14 - index * 6}H${-lane}V${by}H${outer(b)}`;
                  const choose = () => pick({ kind: "relation", ...relation });
                  // The tag sits on the vertical run beside the related lane, so it never covers a node.
                  const tagY = (ay + (a.side === b.side ? by : -layout.halfHeight - 14 - index * 6)) / 2;
                  return (
                    <g key={relation.from + relation.to} className="net-relation" role="button" tabIndex={0} aria-label={`Inferred relationship: ${relation.why}`}
                      onClick={choose} onKeyDown={event => { if (event.key === "Enter") choose(); }}>
                      <path className="net-inferred" d={d} />
                      <path className="net-hit" d={d} />
                      <rect className="net-hit-tag" x={lane - 7} y={tagY - 27} width={14} height={54} />
                      <text x={lane} y={tagY} textAnchor="middle" dominantBaseline="central" transform={`rotate(-90 ${lane} ${tagY})`}>inferred</text>
                    </g>
                  );
                })}
              </svg>

              <button type="button" className="net-orch" aria-current={selected.kind === "orchestrator"} onClick={() => pick({ kind: "orchestrator" })}
                style={{ left: -BOX.orch / 2, width: BOX.orch }}>
                <span className="net-orch-head"><b>{orchestratorName(run?.orchestrator)}</b><span>ORCHESTRATOR</span></span>
                <span className="net-orch-body">
                  <span>{run?.model ?? "model not recorded"}</span>
                  <span>{net.following ? activity?.orchestrator?.stateLabel ?? run?.endState ?? "—" : "replaying"}</span>
                  <span><i>verified</i>{net.following || (net.proof.at !== null && time >= net.proof.at)
                    ? `${tasks.filter(t => t.state === "verified").length} / ${tasks.length}` : "time not recorded"}</span>
                  <span><i>run time</i>{duration(range.start && time - range.start)}</span>
                </span>
              </button>

              {layout.nodes.map(node => <Node key={node.lane} place={node} lane={lanes.find(l => l.name === node.lane)!} />)}

              <svg className="net-edges net-packets" width="1" height="1">
                {packets.map(event => {
                  const node = place.get(event.lane!);
                  if (!node) return null;
                  const k = (time - event.at) / span;
                  const path: [number, number][] = event.direction === "up" ? [...node.path].reverse()
                    : event.direction === "local" ? [node.path[3], [node.path[3][0] - node.side * 34, node.path[3][1]]] : node.path;
                  const [x, y] = pointAlong(path, k);
                  const label = `${EVENT_LABEL[event.type]}: ${event.lane}`;
                  const shared = { className: "net-packet", "data-type": event.type, role: "button", "aria-label": label,
                    onClick: () => { net.setPlaying(false); pick({ kind: "event", id: event.id }); } };
                  return event.direction === "local" ? <circle key={event.id} {...shared} cx={x} cy={y} r={4} />
                    : event.type === "failure" ? <rect key={event.id} {...shared} x={x - 5} y={y - 5} width={10} height={10} />
                    : <path key={event.id} {...shared} d={`M${x} ${y - 6}L${x + 6} ${y}L${x} ${y + 6}L${x - 6} ${y}Z`} />;
                })}
              </svg>
            </div>

            <div className="net-zoom">
              <button type="button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.2)}>−</button>
              <span>{Math.round(zoom * 100)}%</span>
              <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.2)}>+</button>
            </div>
            {overflowing && <svg className="net-mini" aria-hidden="true" viewBox={`${-layout.halfWidth} ${-layout.halfHeight} ${layout.halfWidth * 2} ${layout.halfHeight * 2}`}>
              <rect x={-BOX.orch / 2} y={-50} width={BOX.orch} height={100} className="net-mini-orch" />
              {layout.nodes.map(node => <rect key={node.lane} x={node.x} y={node.y} width={BOX.width} height={node.height} data-status={lanes.find(l => l.name === node.lane)!.status} />)}
              <rect className="net-mini-view" x={-ox / zoom} y={-oy / zoom} width={size.width / zoom} height={size.height / zoom} />
            </svg>}
          </div>

          <div className="net-playback">
            <div className="net-controls">
              <div>
                <button type="button" className="button" aria-label="Previous event" onClick={() => jump(-1)}>⏮</button>
                <button type="button" className="button net-play" onClick={() => {
                  if (!playing && net.following) net.seek(range.start);
                  net.setPlaying(!playing);
                }}>{playing ? "Pause" : "Replay"}</button>
                <button type="button" className="button" aria-label="Next event" onClick={() => jump(1)}>⏭</button>
                <button type="button" className="button" aria-label="Playback speed" onClick={() => net.setSpeed(SPEEDS[(SPEEDS.indexOf(net.speed) + 1) % SPEEDS.length])}>{net.speed}×</button>
              </div>
              <div className="mono">
                <span className="accent">{clock(time)}</span>
                {net.following ? <span className="dim"> · current records</span>
                  : <button type="button" className="button" onClick={() => { net.setPlaying(false); net.seek(null); }}>Jump to latest</button>}
              </div>
            </div>
            <div className="net-scrub">
              {lanes.flatMap((lane, row) => lane.attempts.map(a => {
                const start = Date.parse(a.started);
                const end = a.running ? range.end : start + (a.durationMs ?? 0);
                return <span key={a.id} className="net-bar" data-status={start > time ? "waiting" : a.running || end > time ? "running" : a.exit === null ? "interrupted" : a.exit !== 0 ? "failed" : "unverified"}
                  style={{ left: left(start), width: Math.max(0.3, (end - start) / total * 100) + "%", top: 5 + row * (34 / lanes.length) }} />;
              }))}
              <span className="net-head" style={{ left: left(time) }} />
              <input type="range" aria-label="Scrub run history" aria-valuetext={stamp(new Date(time).toISOString())}
                min={range.start} max={range.end} step={1000} value={time}
                onChange={event => { net.setPlaying(false); net.seek(Number(event.target.value)); }} />
              <div className="net-ends"><span>{clock(range.start)}</span><span>{elapsed(null, total, false, 0)}</span><span>{clock(range.end)}</span></div>
            </div>
          </div>
          <p className="graph-note">{orchestratorEvents.length} orchestration events shown. Solid lines are recorded dispatches. Dashed lines are inferred from the plan, not messages: workers cannot message each other.</p>
        </>
      )}
    </>
  );
}
