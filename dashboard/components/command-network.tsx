"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, BaseEdge, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow,
  getBezierPath,
  type Edge, type EdgeProps, type Node, type NodeChange, type NodeProps, type ReactFlowInstance, type XYPosition,
} from "@xyflow/react";
import { Bot, Sparkles, Maximize2, Minimize2, Network, RotateCcw } from "lucide-react";
import { activitySentence, AgentDetails, useNow } from "@/components/agents";
import { compact } from "@/components/charts";
import { durationMs } from "@/lib/format";
import { agentStatus, interactions, relationships, type Interaction, type InteractionKind } from "@/lib/network";
import type { AgentView, ProjectActivity } from "@/lib/types";

const colors: Record<InteractionKind, string> = {
  delegation: "var(--color-indigo)", acknowledgement: "var(--color-cyan)",
  implementation: "var(--color-c4)", result: "var(--color-ok)",
  review: "var(--color-warn)", correction: "var(--color-c5)", retry: "var(--color-accent)",
  verification: "var(--color-ok)", failure: "var(--color-bad)", blocker: "var(--color-bad)",
  commit: "var(--color-c3)",
};
const names: Record<InteractionKind, string> = {
  delegation: "Delegation", acknowledgement: "Worker activity observed", implementation: "Implementation",
  result: "Worker result", review: "Review", correction: "Correction", retry: "Retry / correction",
  verification: "Verification", failure: "Failure", blocker: "Blocker", commit: "Commit",
};

type AgentNode = Node<{ agent: AgentView; pulse: Interaction | null }, "agent">;
type SignalEdge = Edge<{ pulse: Interaction | null; hint: string }, "signal">;

const NodeCard = memo(function NodeCard({ data, selected }: NodeProps<AgentNode>) {
  const { agent, pulse } = data;
  const now = useNow();
  const status = agentStatus(agent);
  const started = agent.startedAt === null ? null : Date.parse(agent.startedAt);
  const ended = agent.endedAt ?? (status === "active" ? null : agent.lastEventAt);
  const elapsed = started === null ? "—" : ended === null && status !== "active"
    ? "—" : durationMs(Math.max(0, (ended ? Date.parse(ended) : now) - started));
  const stages = agent.stages?.filter(stage => stage.done).length;
  const token = agent.tokens;
  const RoleIcon = agent.role === "orchestrator" ? Sparkles : Bot;
  return (
    <div className="cc-node" data-role={agent.role} data-selected={selected} data-state={status === "active" ? (agent.liveness === "initializing" ? "Awaiting First Event" : agent.liveness) : status} aria-label={agent.name}>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
      {pulse && <span key={pulse.id} className="cc-node-pulse" style={{ borderColor: colors[pulse.kind] }} />}
      <p className="cc-role">
        <span className="flex items-center gap-1.5"><RoleIcon size={13} aria-hidden="true" />{agent.role}</span>
        <span className="flex items-center gap-1.5">
          {agent.liveness === "active" && status === "active" && <span className="live-dot size-1.5 rounded-full bg-current" aria-hidden="true" />}
          {status === "active" ? (agent.liveness === "initializing" ? "Awaiting First Event" : agent.liveness) : status}
        </span>
      </p>
      <strong className="block truncate text-sm" title={agent.model ?? agent.name}>{agent.model ?? agent.name}</strong>
      <p className="truncate text-xs text-muted">{agent.provider ?? (agent.model ? agent.name : "Model unreported")}{agent.effort ? " · " + agent.effort + (agent.effortSource === "hermes-argument" ? " sent to Hermes" : " configured") : ""}</p>
      <p className="mt-2 truncate text-xs" title={agent.task?.description ?? agent.objective ?? undefined}>{agent.task?.description ?? agent.runningTasks[0]?.description ?? agent.objective ?? "No task recorded"}</p>
      <p className="truncate text-xs text-muted" title={activitySentence(agent)}>{activitySentence(agent)}</p>
      <p className="mt-2 flex justify-between text-xs text-muted"><span>{elapsed}</span><span>{token ? compact(token.output) + (agent.role === "worker" ? " session output tokens" : " output tokens") : "Tokens unreported"}</span></p>
      {agent.stages && <div className="cc-stages" aria-label={stages + " of " + agent.stages.length + " stages evidenced"}>
        {agent.stages.map(stage => <span key={stage.name} data-done={stage.done} title={stage.name + (stage.evidence ? ": " + stage.evidence : " not observed")} />)}
      </div>}
    </div>
  );
});

const EdgeLine = memo(function EdgeLine(props: EdgeProps<SignalEdge>) {
  const [path] = getBezierPath(props);
  const pulse = props.data?.pulse;
  return (
    <>
      <g>
        <title>{props.data?.hint}</title>
        <BaseEdge path={path} markerEnd={props.markerEnd} style={props.style} interactionWidth={20} />
      </g>
      {pulse && <circle key={pulse.id} r="4" fill={colors[pulse.kind]} className="cc-signal" pointerEvents="none">
        <animateMotion path={path} dur="1.05s" repeatCount="1" />
        <animate attributeName="opacity" from="1" to="0" dur="1.05s" fill="freeze" />
      </circle>}
    </>
  );
});

const nodeTypes = { agent: NodeCard };
const edgeTypes = { signal: EdgeLine };
const filters = ["active", "completed", "failed", "interrupted", "blocked"] as const;
const buttonClass = "cc-control";

export function CommandNetwork({ project, historical }: { project: ProjectActivity; historical: boolean }) {
  const [status, setStatus] = useState<(typeof filters)[number] | "all">(historical ? "all" : "active");
  const [communication, setCommunication] = useState(true);
  const [dependencies, setDependencies] = useState(true);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [selection, select] = useState<{ agent?: string; edge?: string } | null>(null);
  const [positions, setPositions] = useState<Record<string, XYPosition>>({});
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});
  const [flow, setFlow] = useState<ReactFlowInstance<AgentNode, SignalEdge> | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const seen = useRef(new Set<string>());
  const previousAgents = useRef(new Map<string, { signature: string; value: AgentView }>());
  const initialized = useRef(false);
  const [pulses, setPulses] = useState<Interaction[]>([]);
  const events = useMemo(() => interactions(project), [project]);
  const allAgents = useMemo(() => {
    const agents = project.orchestrator ? [project.orchestrator, ...project.workers] : [];
    const next = new Map<string, { signature: string; value: AgentView }>();
    for (const agent of agents) {
      const signature = JSON.stringify(agent);
      const previous = previousAgents.current.get(agent.id);
      next.set(agent.id, previous?.signature === signature ? previous : { signature, value: agent });
    }
    previousAgents.current = next;
    return [...next.values()].map(entry => entry.value);
  }, [project]);
  const byId = useMemo(() => new Map(allAgents.map(agent => [agent.id, agent])), [allAgents]);
  useEffect(() => {
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(preference.matches);
    const onFullscreen = () => setFullscreen(document.fullscreenElement === frame.current);
    update();
    preference.addEventListener("change", update);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      preference.removeEventListener("change", update);
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  }, []);
  useEffect(() => {
    const unseen = events.filter(event => !seen.current.has(event.id));
    for (const event of unseen) seen.current.add(event.id);
    while (seen.current.size > 400) seen.current.delete(seen.current.values().next().value!);
    if (initialized.current && !paused && !reduced && !historical && project.run?.endedAt === null) {
      const fresh = unseen.filter(event => event.at !== null && Math.abs(Date.now() - Date.parse(event.at)) < 30_000).slice(0, 8);
      if (fresh.length) setPulses(fresh);
    }
    initialized.current = true;
  }, [events, paused, reduced, historical, project.run?.endedAt]);
  useEffect(() => {
    if (!pulses.length) return;
    const timer = setTimeout(() => setPulses([]), 1350);
    return () => clearTimeout(timer);
  }, [pulses]);

  const label = useCallback((id: string) => byId.get(id)?.name ?? id, [byId]);
  const visibleWorkers = useMemo(() => allAgents.filter(agent => agent.role === "worker").filter(agent => status === "all" || agentStatus(agent) === status ||
    (status === "active" && (agent.id === selection?.agent || pulses.some(event => event.source === agent.id || event.target === agent.id)))), [allAgents, status, selection?.agent, pulses]);
  const count = Math.max(visibleWorkers.length, 1);
  const radius = Math.max(285, count * 48);
  const nodes = useMemo<AgentNode[]>(() => (allAgents[0] ? [allAgents[0], ...visibleWorkers] : []).map((agent, index) => {
    const angle = -Math.PI / 2 + (index - 1) * Math.PI * 2 / count;
    return {
      id: agent.id, type: "agent",
      position: positions[agent.id] ?? (index === 0 ? { x: 0, y: 0 } : { x: Math.round(Math.cos(angle) * radius), y: Math.round(Math.sin(angle) * radius * .70) }),
      selected: selection?.agent === agent.id,
      measured: measured[agent.id],
      data: { agent, pulse: paused || reduced ? null : pulses.find(event => event.source === agent.id && event.target === null) ?? null },
    };
  }), [allAgents, visibleWorkers, count, radius, positions, selection?.agent, measured, paused, reduced, pulses]);
  const { edges, edgeEvents } = useMemo(() => {
  const visible = new Set(nodes.map(node => node.id));
  const edgeEvents = new Map<string, Interaction[]>();
  if (communication) for (const event of events) {
    if (event.target === null || !visible.has(event.source) || !visible.has(event.target)) continue;
    const id = event.source + ">" + event.target;
    edgeEvents.set(id, [...(edgeEvents.get(id) ?? []), event]);
  }
  const edges: SignalEdge[] = Array.from(edgeEvents, ([id, list]) => {
    const latest = list[0], target = latest.target!;
    const pulse = paused || reduced ? null : pulses.find(event => event.source === latest.source && event.target === target) ?? null;
    const color = colors[(pulse ?? latest).kind];
    return { id, type: "signal", source: latest.source, target,
      ariaLabel: names[latest.kind] + " from " + label(latest.source) + " to " + label(target),
      data: { pulse, hint: names[latest.kind] + " · " + (latest.at ?? "time unavailable") + " · " + label(latest.source) + " → " + label(target) + " · " + (latest.task ?? "task unreported") },
      markerEnd: { type: MarkerType.ArrowClosed, color }, style: { stroke: color, strokeOpacity: pulse ? .95 : .52, strokeWidth: pulse ? 2 : 1.2 } };
  });
  const context = dependencies ? relationships(project, visibleWorkers) : [];
  for (const link of context) edges.push({
    id: "context:" + link.source + ">" + link.target + ":" + link.reason, ariaLabel: link.reason, type: "signal", source: link.source, target: link.target, data: { pulse: null, hint: link.reason },
    style: { stroke: "var(--color-faint)", strokeDasharray: "5 5", strokeOpacity: .7 },
  });
  return { edges, edgeEvents };
  }, [nodes, communication, events, paused, reduced, pulses, label, dependencies, project, visibleWorkers]);
  const picked = selection?.agent ? byId.get(selection.agent) : null;
  const selectedEdge = edges.find(edge => edge.id === selection?.edge);
  const updateNodes = useCallback((changes: NodeChange<AgentNode>[]) => {
    for (const change of changes) {
      if (change.type === "position" && change.position) {
        const point = change.position;
        setPositions(previous => {
          const old = previous[change.id];
          return old?.x === point.x && old?.y === point.y ? previous : { ...previous, [change.id]: point };
        });
      }
      if (change.type === "dimensions" && change.dimensions) {
        const size = change.dimensions;
        setMeasured(previous => {
          const old = previous[change.id];
          return old?.width === size.width && old?.height === size.height ? previous : { ...previous, [change.id]: size };
        });
      }
      if (change.type === "select" && change.selected) {
        select(previous => previous?.agent === change.id ? previous : { agent: change.id });
      }
    }
  }, []);
  const fit = () => { requestAnimationFrame(() => { void flow?.fitView({ padding: .24, maxZoom: 1.1, duration: reduced ? 0 : 250 }); }); };
  return (
    <section className="cc-network-section">
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-4">
        <h2 className="mr-auto flex items-center gap-2 text-[15px] font-semibold"><Network size={17} className="text-indigo" aria-hidden="true" /> Agent network</h2>
        <select className={buttonClass} aria-label="Agent status" value={status} onChange={event => {
          setStatus(event.target.value as typeof status); fit();
        }}>
          <option value="all">All agents</option>
          {filters.map(filter => <option key={filter} value={filter}>{filter[0].toUpperCase() + filter.slice(1)}</option>)}
        </select>
        <button className={buttonClass} aria-pressed={communication} onClick={() => setCommunication(!communication)}>Interactions</button>
        <button className={buttonClass} aria-pressed={dependencies} onClick={() => setDependencies(!dependencies)}>Dependencies</button>
        <button className={buttonClass} aria-pressed={paused || reduced} disabled={reduced} onClick={() => setPaused(!paused)}>{reduced ? "Reduced motion" : paused ? "Resume motion" : "Pause motion"}</button>
        <button className={buttonClass} aria-label="Reset automatic layout" onClick={() => { setPositions({}); fit(); }}><RotateCcw size={14} /></button>
        <button className={buttonClass} aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen graph"} onClick={() => {
          void (fullscreen ? document.exitFullscreen() : frame.current?.requestFullscreen())?.catch(() => {});
        }}>{fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
      </div>
      <div className="cc-graph-frame" ref={frame}>
        <ReactFlow<AgentNode, SignalEdge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
          onInit={setFlow} onNodesChange={updateNodes} onNodeClick={(_, node) => select({ agent: node.id })}
          onEdgeClick={(_, edge) => select({ edge: edge.id })} onPaneClick={() => select(null)}
          fitView fitViewOptions={{ padding: .24, maxZoom: 1.1 }} minZoom={.08} maxZoom={2}
          nodesConnectable={false} deleteKeyCode={null} colorMode="dark" proOptions={{ hideAttribution: true }}>
          <Background color="var(--graph-grid)" gap={21} size={1.2} />
          <Controls showInteractive={false} />
          <MiniMap<AgentNode> pannable zoomable nodeColor={node => node.data.agent.role === "orchestrator" ? "var(--color-indigo)" : "var(--color-cyan)"} />
        </ReactFlow>
        {fullscreen && <button className={buttonClass + " absolute top-3 right-3 z-10"} aria-label="Exit fullscreen" onClick={() => { void document.exitFullscreen().catch(() => {}); }}><Minimize2 size={16} /></button>}
        {visibleWorkers.length === 0 && <p className="cc-graph-note">{!project.orchestrator ? "No orchestration run recorded." : "No workers match this filter. Select All agents for this run’s history."}</p>}
        {(picked || selectedEdge) && <aside className="cc-inspector" aria-label="Network inspector">
          <button className={buttonClass + " float-right"} onClick={() => select(null)}>Close</button>
          {picked ? <>
            <h3 className="pr-12 text-sm font-semibold">{picked.name}</h3>
            <p className="my-2 text-xs text-muted">{picked.objective || "No task objective recorded."}</p>
            <div className="my-2 grid grid-cols-2 gap-2 text-xs">
              {Object.entries({ Input: picked.tokens?.input, Cached: picked.tokens?.cacheRead, Output: picked.tokens?.output, Reasoning: picked.tokens?.reasoning }).map(([key, value]) =>
                <div key={key}>{key} <strong>{compact(value)}</strong><div className="cc-token-bar" style={{ width: value == null ? 0 : `${100 * value / Math.max(1, picked.tokens?.input ?? 0, picked.tokens?.output ?? 0, picked.tokens?.cacheRead ?? 0, picked.tokens?.reasoning ?? 0)}%` }} /></div>)}
            </div>
            <LiveAgentDetails agent={picked} />
          </> : <>
            <h3 className="mb-3 text-sm font-semibold">Connection evidence</h3>
            <p className="mb-3 text-xs text-muted">{selectedEdge?.data?.hint}</p>
            {edgeEvents.get(selectedEdge!.id)?.slice(0, 12).map(event => <EventLine key={event.id} event={event} label={label} />)}
          </>}
        </aside>}
      </div>
      <div className="cc-activity">
        <h2 className="mb-3 text-sm font-semibold">Recorded activity</h2>
        {events.length === 0 ? <p className="text-xs text-muted">No activity records for this run.</p> : events.slice(0, 28).map(event => <EventLine key={event.id} event={event} label={label} />)}
      </div>
    </section>
  );
}

function LiveAgentDetails({ agent }: { agent: AgentView }) {
  return <AgentDetails agent={agent} now={useNow()} />;
}

function EventLine({ event, label }: { event: Interaction; label: (id: string) => string }) {
  return <article className="cc-event" style={{ borderLeftColor: colors[event.kind] }}>
    <span className="text-xs font-semibold" style={{ color: colors[event.kind] }}>{names[event.kind]}</span>
    <span className="text-xs text-muted">{event.at ? new Date(event.at).toLocaleString() : "Time unreported"}</span>
    <p className="break-words text-xs font-medium">{label(event.source)}{event.target ? " → " + label(event.target) : ""}</p>
    <p className="break-words text-xs text-muted">{event.text}</p>
    {event.task && <p className="break-words text-xs text-muted">Task · {event.task}</p>}
  </article>;
}
