"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/components/store";
import { Empty, PaneHead } from "@/components/ui";
import { layoutGraph, NODE, STATUS_LABEL, type Status } from "@/lib/model";

const SHORT: Record<Status, string> = {
  completed: "OK", unverified: "EXIT 0", running: "RUN", recovery: "RETRY", failed: "ERR", interrupted: "INT", blocked: "BLOCK", waiting: "WAIT",
};

export default function Page(): React.ReactElement {
  const { detail, activity, tasks, selection, select, prefs, setPrefs, loading } = useStore();
  const plan = detail?.implementation.plan ?? null;
  const graph = useMemo(() => plan ? layoutGraph(plan.phases) : null, [plan]);
  const viewport = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });

  const selected = selection?.kind === "task" ? tasks.find(t => t.id === selection.id)?.phase.id ?? null : null;
  // Everything the selected phase waits for, and everything waiting on it.
  const related = useMemo(() => {
    const ids = new Set<string>();
    if (!selected || !graph) return ids;
    ids.add(selected);
    for (const direction of ["from", "to"] as const) {
      const queue = [selected];
      while (queue.length > 0) {
        const id = queue.pop()!;
        for (const edge of graph.edges) {
          const [here, next] = direction === "from" ? [edge.to, edge.from] : [edge.from, edge.to];
          if (here === id && !ids.has(next)) { ids.add(next); queue.push(next); }
        }
      }
    }
    return ids;
  }, [selected, graph]);

  const fit = (least = 0.2) => {
    const node = viewport.current;
    if (!node || !graph) return;
    const k = Math.min(1.4, (node.clientWidth - 32) / graph.width, (node.clientHeight - 32) / graph.height);
    setView({ k: Math.max(least, k), x: 16, y: 16 });
  };
  // Fit once per plan shape; live state updates keep the reader's viewport.
  const shape = plan ? plan.phases.map(p => p.id + ":" + p.tasks.length + ":" + p.dependsOn.join(",")).join(";") : "";
  // The first view stays readable; the Fit button shows the whole graph.
  useEffect(() => fit(0.9), [shape]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoom = (factor: number, cx?: number, cy?: number) => setView(v => {
    const node = viewport.current;
    const k = Math.min(2.5, Math.max(0.2, v.k * factor));
    const x = cx ?? (node?.clientWidth ?? 0) / 2, y = cy ?? (node?.clientHeight ?? 0) / 2;
    return { k, x: x - (x - v.x) * (k / v.k), y: y - (y - v.y) * (k / v.k) };
  });
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const box = node.getBoundingClientRect();
        zoom(Math.exp(-event.deltaY / 300), event.clientX - box.left, event.clientY - box.top);
      } else setView(v => ({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY }));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [graph]);

  const at = new Map(graph?.nodes.map(n => [n.phase.id, n]));

  return (
    <>
      <PaneHead title="TASK DEPENDENCY GRAPH" meta={plan ? `${plan.phases.length} phases · ${tasks.length} tasks · as recorded in the plan` : undefined}>
        <button type="button" className="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.25)}>−</button>
        <span className="meta">{Math.round(view.k * 100)}%</span>
        <button type="button" className="button" aria-label="Zoom in" onClick={() => zoom(1.25)}>+</button>
        <button type="button" className="button" onClick={() => fit()}>Fit</button>
      </PaneHead>
      {!graph || graph.nodes.length === 0 ? (
        <Empty>{loading ? "Loading plan…" : "No dependency graph: " + (detail?.implementation.reason ?? activity?.planIssue ?? (detail?.implementation.status === "unapproved" ? "the specification is not approved." : "no readable implementation plan."))}</Empty>
      ) : (
        <div className="graph" ref={viewport} tabIndex={0} aria-label="Dependency graph. Drag or use arrow keys to pan, plus and minus to zoom."
          onKeyDown={event => {
            const pan = ({ ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] } as Record<string, number[]>)[event.key];
            if (pan) { event.preventDefault(); setView(v => ({ ...v, x: v.x + pan[0], y: v.y + pan[1] })); }
            else if (event.key === "+" || event.key === "=") zoom(1.25);
            else if (event.key === "-") zoom(1 / 1.25);
            else if (event.key === "0") fit();
          }}
          onPointerDown={event => {
            if ((event.target as Element).closest("button")) return;
            const node = event.currentTarget, from = { x: event.clientX - view.x, y: event.clientY - view.y };
            node.setPointerCapture(event.pointerId);
            node.onpointermove = move => setView(v => ({ ...v, x: move.clientX - from.x, y: move.clientY - from.y }));
            node.onpointerup = () => { node.onpointermove = null; node.onpointerup = null; };
          }}>
          <div className="graph-canvas" style={{ width: graph.width, height: graph.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
            <svg width={graph.width} height={graph.height} aria-hidden="true">
              {graph.edges.map(edge => {
                const a = at.get(edge.from)!, b = at.get(edge.to)!;
                const x1 = a.x + a.width, y1 = a.y + 20, x2 = b.x, y2 = b.y + 20, mid = x2 - NODE.gap / 2;
                return <path key={edge.from + ">" + edge.to} d={`M${x1},${y1} H${mid} V${y2} H${x2 - 1}`}
                  className="edge" data-satisfied={edge.satisfied} data-related={related.has(edge.from) && related.has(edge.to)} />;
              })}
            </svg>
            {[...new Set(graph.nodes.map(n => n.stage))].map(stage => (
              <span key={stage} className="stage" style={{ left: NODE.pad + stage * (NODE.width + NODE.gap) }}>Stage {stage + 1}</span>
            ))}
            {graph.nodes.map(node => (
              <section key={node.phase.id} className="phase" data-dim={related.size > 0 && !related.has(node.phase.id)} data-current={node.phase.id === selected}
                style={{ left: node.x, top: node.y, width: node.width, height: node.height }} aria-label={`Phase ${node.phase.id}, ${node.phase.state}`}>
                <header title={node.phase.description}>
                  <b>{node.phase.id} · {node.phase.description}</b>
                  <span>{node.phase.dependsOn.length ? "after " + node.phase.dependsOn.join(", ") : "no dependencies"}</span>
                </header>
                {tasks.filter(t => t.phase.id === node.phase.id).map(task => (
                  <button type="button" key={task.id} className="task-card" data-status={task.status}
                    aria-current={selection?.kind === "task" && selection.id === task.id}
                    onClick={() => { select({ kind: "task", id: task.id }); if (!prefs.inspectorOpen) setPrefs({ inspectorOpen: true }); }}>
                    <span><b>{task.id}</b><em title={STATUS_LABEL[task.status]}>{SHORT[task.status]}</em></span>
                    <span className="desc">{task.description}</span>
                  </button>
                ))}
              </section>
            ))}
          </div>
        </div>
      )}
      <p className="graph-note">Dependencies are declared between phases. FORCE validates them and rejects cycles; the orchestrator decides what to run.</p>
    </>
  );
}
