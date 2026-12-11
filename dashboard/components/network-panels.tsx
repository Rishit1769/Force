"use client";
import { orchestratorName } from "./network";
import { useNetwork } from "./network-state";
import { useStore } from "./store";
import { Empty, PaneHead, Row, stamp, time as clock } from "./ui";
import { duration, STATUS_LABEL, type Status } from "@/lib/model";
import { EVENT_LABEL, verifiedBy, type EventType, type NetEvent } from "@/lib/network";

const PROVENANCE = { observed: "observed", interpreted: "observed · link inferred" } as const;

const STATES: Status[] = ["completed", "unverified", "running", "recovery", "failed", "interrupted", "waiting"];
const TYPES = Object.keys(EVENT_LABEL) as EventType[];

export function NetworkFilters(): React.ReactElement {
  const { lanes, events, time, hiddenStates, toggleState, hiddenTypes, toggleType, inferred, setInferred } = useNetwork();
  return (
    <>
      <PaneHead title="NETWORK FILTERS" />
      <div className="scroll">
        <h3 className="section-title">Execution state</h3>
        {STATES.map(status => (
          <button key={status} type="button" className="net-filter" aria-pressed={!hiddenStates.has(status)} onClick={() => toggleState(status)}>
            <i data-status={status} /><span>{STATUS_LABEL[status]}</span><em>{lanes.filter(l => l.status === status).length}</em>
          </button>
        ))}
        <h3 className="section-title">Event type</h3>
        {TYPES.map(type => (
          <button key={type} type="button" className="net-filter" aria-pressed={!hiddenTypes.has(type)} onClick={() => toggleType(type)}>
            <i data-type={type} /><span>{EVENT_LABEL[type]}</span><em>{events.filter(e => e.type === type && e.at <= time).length}</em>
          </button>
        ))}
        <h3 className="section-title">Provenance</h3>
        <p className="net-legend"><i className="net-solid" />Recorded dispatch</p>
        <button type="button" className="net-filter" aria-pressed={inferred} onClick={() => setInferred(!inferred)}><i className="net-dashed" /><span>Inferred relationship</span></button>
        <p className="pad dim">Inferred relationships come from plan dependencies and appear for the selected lane. Workers do not message each other.</p>
      </div>
    </>
  );
}

const route = (event: NetEvent): string => event.lane === null ? "orchestrator" : event.direction === "down" ? "orchestrator → " + event.lane
  : event.direction === "up" ? event.lane + " → orchestrator" : event.lane + " · session";

export function NetworkStream(): React.ReactElement {
  const { visible, selected, pick, setPlaying, records, recordsError } = useNetwork();
  return (
    <>
      <div className="tabs"><b className="net-tab">Execution event stream</b><span className="dim mono">{visible.length} events · newest first
        {records?.truncated ? " · tool calls limited" : ""}{records?.capped ? ` · older tool calls not loaded for ${records.capped} attempts` : ""}{records?.untimed ? ` · ${records.untimed} untimed tool calls left out` : ""}{recordsError ? " · tool calls unavailable: " + recordsError : ""}</span></div>
      <div className="logview">
        {visible.length === 0 && <Empty>No event recorded up to this time.</Empty>}
        {visible.slice(-200).reverse().map(event => (
          <button key={event.id} type="button" className="net-row" aria-current={selected.kind === "event" && selected.id === event.id}
            onClick={() => { setPlaying(false); pick({ kind: "event", id: event.id }); }}>
            <span className="at">{clock(event.at)}</span><i data-type={event.type}>{EVENT_LABEL[event.type]}</i><span>{route(event)}</span><span>{event.text}</span><em>{PROVENANCE[event.provenance]}</em>
          </button>
        ))}
      </div>
    </>
  );
}

function Events({ events }: { events: NetEvent[] }) {
  const { pick } = useNetwork();
  if (events.length === 0) return <Empty>No event up to this time.</Empty>;
  return (
    <ul className="plain">
      {events.slice(-12).reverse().map(e => (
        <li key={e.id}><button type="button" className="line net-line" onClick={() => pick({ kind: "event", id: e.id })}>
          <span className="dim">{clock(e.at)}</span><span>{e.type === "execution" ? e.text : `${EVENT_LABEL[e.type]} · ${e.text}`}</span>
        </button></li>
      ))}
    </ul>
  );
}

export function NetworkInspector(): React.ReactElement {
  const { selected, lanes, events, time, records, proof, following } = useNetwork();
  const { runs, runId, activity, tasks, detail } = useStore();
  const run = runs.find(r => r.id === runId);
  const upTo = events.filter(e => e.at <= time);
  const readsOf = (attempts: { output: string | null }[]) => attempts.reduce((sum, a) => sum + (a.output ? records?.reads[a.output] ?? 0 : 0), 0);

  if (selected.kind === "event") {
    const event = events.find(e => e.id === selected.id);
    if (event) {
      const lane = lanes.find(l => l.name === event.lane);
      const attempt = lane?.attempts.find(a => a.id === event.attempt);
      const note = event.type === "correction" ? "The dispatch is recorded. Reading it as a correction is inferred from the repeated task ID."
        : event.type === "execution" ? "Read by FORCE from the worker's session store. The worker did not send it to the orchestrator."
        : "Recorded evidence. Packet motion shows direction, not latency.";
      return (
        <>
          <PaneHead title="EVENT" meta={<b className="accent">{EVENT_LABEL[event.type]}</b>} />
          <div className="scroll">
            <dl>
              <Row label="Time">{stamp(new Date(event.at).toISOString())}</Row>
              <Row label="Route">{route(event)}</Row>
              <Row label="Task">{attempt?.task}</Row>
              <Row label="Attempt">{attempt ? "#" + attempt.number : null}</Row>
              <Row label="Detail">{event.text}</Row>
              <Row label="Source record">{event.source}</Row>
              <Row label="Provenance">{PROVENANCE[event.provenance]}</Row>
            </dl>
            <p className="net-note">{note}</p>
          </div>
        </>
      );
    }
  }
  if (selected.kind === "relation") {
    return (
      <>
        <PaneHead title="RELATIONSHIP" meta={<b className="warn">inferred</b>} />
        <div className="scroll">
          <dl>
            <Row label="From">{selected.from}</Row>
            <Row label="To">{selected.to}</Row>
            <Row label="Basis">{selected.why}</Row>
            <Row label="Messages exchanged">none</Row>
          </dl>
          <p className="net-note">Derived from the plan. It is not a communication channel: FORCE workers cannot message each other.</p>
        </div>
      </>
    );
  }
  if (selected.kind === "lane" || selected.kind === "connection") {
    const lane = lanes.find(l => l.name === selected.lane);
    if (lane) {
      const own = upTo.filter(e => e.lane === lane.name);
      const attempt = lane.attempt;
      if (selected.kind === "connection") {
        return (
          <>
            <PaneHead title="CONNECTION" meta={<b className="accent">{lane.name}</b>} />
            <div className="scroll">
              <dl>
                <Row label="Dispatches">{own.filter(e => e.direction === "down").length}</Row>
                <Row label="Completion reports">{own.filter(e => e.type === "report").length}</Row>
                <Row label="Failures">{own.filter(e => e.type === "failure").length}</Row>
                <Row label="Report reads">{records ? readsOf(lane.attempts) + (records.readsPartial ? " or more (long log)" : " in this run") + " · not timed" : null}</Row>
                <Row label="Transport">brief file → worker process → output file</Row>
              </dl>
              <section className="group"><h3>Events on this connection</h3><Events events={own} /></section>
            </div>
          </>
        );
      }
      const task = tasks.find(t => t.id.toUpperCase() === (attempt ?? lane.attempts[0]).task);
      return (
        <>
          <PaneHead title="WORKER" meta={<b className="state" data-status={lane.status}>{STATUS_LABEL[lane.status]}</b>} />
          <div className="scroll">
            <dl>
              <Row label="Lane">{lane.name}</Row>
              <Row label="Task">{(attempt ?? lane.attempts[0]).task}{task ? " · " + task.description : ""}</Row>
              <Row label="Model">{attempt?.model}</Row>
              <Row label="Integration">Hermes · OpenCode Go</Row>
              <Row label="Session">{attempt?.session}</Row>
              <Row label="Attempt">{attempt ? "#" + attempt.number : "not dispatched at this time"}</Row>
              <Row label="Elapsed">{lane.elapsedMs === null ? null : duration(lane.elapsedMs)}</Row>
              <Row label="Exit code">{lane.status === "running" || lane.status === "recovery" ? null : attempt?.exit}</Row>
              <Row label="Output file">{attempt?.output}</Row>
              <Row label="Verification">{!attempt || !proof.verified.has(attempt.id) ? "none recorded for this attempt"
                : proof.at !== null && time >= proof.at ? "completion receipt, " + stamp(new Date(proof.at).toISOString())
                : verifiedBy(proof, attempt.id, time, following) ? "recorded in the plan; time not recorded" : "no evidence at this time"}</Row>
            </dl>
            <section className="group"><h3>Events up to this time</h3><Events events={own} /></section>
            <p className="net-note">A worker's report is a claim. A task counts as verified only after review and passing checks. The plan does not record when, so a replay shows it only from the completion receipt.</p>
          </div>
        </>
      );
    }
  }
  return (
    <>
      <PaneHead title="ORCHESTRATOR" meta={<b className="accent">{orchestratorName(run?.orchestrator)}</b>} />
      <div className="scroll">
        <dl>
          <Row label="Run">{run?.id}</Row>
          <Row label="Model">{run?.model}</Row>
          <Row label="Started">{run ? stamp(run.startedAt) : null}</Row>
          <Row label="Ended">{run?.endedAt ? stamp(run.endedAt) : run ? "open" : null}</Row>
          <Row label="End state">{run?.endState}</Row>
          <Row label="Dispatches by this time">{upTo.filter(e => e.direction === "down").length}</Row>
          <Row label="Failures by this time">{upTo.filter(e => e.type === "failure").length}</Row>
          <Row label="Plan">{detail?.implementation.plan?.state}</Row>
          <Row label="Last action (latest)">{activity?.orchestrator?.history.at(-1)?.text}</Row>
        </dl>
        <section className="group"><h3>Recent orchestration events</h3><Events events={upTo.filter(e => e.direction !== "local" || e.lane === null)} /></section>
        <p className="net-note">Built from FORCE records. Orchestrator events without a timestamp are not placed on the timeline, and private reasoning is never read.</p>
      </div>
    </>
  );
}
