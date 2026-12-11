"use client";
import Link from "next/link";
import { Copy, Empty, Group, PaneHead, Row, State, elapsed, stamp } from "./ui";
import { useNow } from "./clock";
import { useStore } from "./store";
import { attemptStatus } from "@/lib/model";
import type { Attempt } from "@/lib/types";

function AttemptList({ attempts, now }: { attempts: Attempt[]; now: number }) {
  const { select } = useStore();
  if (attempts.length === 0) return <Empty>No attempt recorded.</Empty>;
  return (
    <ul className="plain">
      {[...attempts].reverse().map(a => (
        <li key={a.id}><button type="button" className="line" onClick={() => select({ kind: "attempt", id: a.id })}>
          <span>#{a.number} · <State status={attemptStatus(a, false)} /></span><span>{elapsed(a.started, a.durationMs, a.running, now)}</span>
        </button></li>
      ))}
    </ul>
  );
}

export function Inspector(): React.ReactElement {
  const { selection, tasks, execution, locks, activity, project, detail, connection } = useStore();
  const all = execution?.attempts ?? [];
  const now = useNow(connection !== "disconnected" && all.some(a => a.running));
  const task = selection?.kind === "task" ? tasks.find(t => t.id === selection.id) : undefined;
  const attempt = selection?.kind === "attempt" ? all.find(a => a.id === selection.id) : undefined;
  const lease = selection?.kind === "lock" ? locks?.leases.find(l => l.name === selection.id) : undefined;
  const legacy = selection?.kind === "lock" ? locks?.legacy.find(l => "legacy:" + l.name === selection.id) : undefined;

  if (selection?.kind === "line") {
    return (
      <>
        <PaneHead title="EVENT" meta={"line " + (selection.n + 1)} />
        <div className="scroll">
          <dl>
            <Row label="Source">{selection.source}</Row>
            <Row label="Type">{selection.type}</Row>
            <Row label="Time in line">{selection.at === null ? null : stamp(new Date(selection.at).toISOString())}</Row>
          </dl>
          <Group title="Raw line"><pre className="raw">{selection.raw}</pre><Copy text={selection.raw} /></Group>
        </div>
      </>
    );
  }
  if (task) {
    const attempts = all.filter(a => a.task === task.id.toUpperCase());
    const needs = task.phase.dependsOn;
    const unblocks = (detail?.implementation.plan?.phases ?? []).filter(p => p.dependsOn.includes(task.phase.id)).map(p => p.id);
    return (
      <>
        <PaneHead title="INSPECTOR" meta={<b className="accent">{task.id}</b>} />
        <div className="scroll">
          <dl>
            <Row label="Task">{task.description}</Row>
            <Row label="Status"><State status={task.status} /></Row>
            <Row label="Plan state">{task.state}</Row>
            <Row label="Phase">{task.phase.id} · {task.phase.description}</Row>
            <Row label="Phase depends on">{needs.join(", ") || "nothing"}</Row>
            <Row label="Phase unblocks">{unblocks.join(", ") || "nothing"}</Row>
            <Row label="Components">{task.components.join(", ")}</Row>
          </dl>
          <Group title="Execution attempts"><AttemptList attempts={attempts} now={now} /></Group>
          {task.evidence.length > 0 && <Group title="Recorded evidence"><ul className="plain">{task.evidence.map(e => <li key={e}>{e}</li>)}</ul></Group>}
          <p className="pad"><Link href="/inspector">Open in Execution Inspector</Link></p>
        </div>
      </>
    );
  }
  if (attempt) {
    const agent = activity?.workers.find(w => w.brief === attempt.brief && w.sessionId === attempt.session);
    const held = locks?.leases.filter(l => l.task === attempt.task && l.run === attempt.run) ?? [];
    const process = execution?.live.find(w => attempt.running && w.run === attempt.run && w.brief === attempt.brief);
    return (
      <>
        <PaneHead title="INSPECTOR" meta={<b className="accent">{attempt.task} #{attempt.number}</b>} />
        <div className="scroll">
          <dl>
            <Row label="Status"><State status={attemptStatus(attempt, false)} /></Row>
            <Row label="Attempt">{attempt.id}</Row>
            <Row label="Lane">{attempt.lane}</Row>
            <Row label="Integration">Hermes · OpenCode Go</Row>
            <Row label="Model">{attempt.model}</Row>
            <Row label="Session">{attempt.session}</Row>
            <Row label="Session mode">{attempt.mode}</Row>
            <Row label="New session because">{attempt.rotation}</Row>
            <Row label="Started">{stamp(attempt.started)}</Row>
            <Row label="Duration">{elapsed(attempt.started, attempt.durationMs, attempt.running, now)}</Row>
            <Row label="Exit code">{attempt.exit}</Row>
            <Row label="Process">{process ? `PID ${process.pid}${process.childPid ? " · child " + process.childPid : ""}` : attempt.running ? null : "not running"}</Row>
            <Row label="Locks held">{held.map(l => l.name).join(", ") || "none"}</Row>
            <Row label="Lock heartbeat">{held[0]?.heartbeat ? stamp(held[0].heartbeat) + " (diagnostic)" : null}</Row>
            <Row label="Output file">{attempt.output}</Row>
          </dl>
          {attempt.usage && (
            <Group title="Recorded usage">
              <dl>
                <Row label="Fresh input tokens">{attempt.usage.fresh?.toLocaleString()}</Row>
                <Row label="Cached input tokens">{attempt.usage.cached?.toLocaleString()}</Row>
                <Row label="Output tokens">{attempt.usage.output?.toLocaleString()}</Row>
                <Row label="Model / tool calls">{attempt.usage.modelCalls ?? "?"} / {attempt.usage.toolCalls ?? "?"}</Row>
              </dl>
            </Group>
          )}
          {agent && agent.files.length > 0 && <Group title="Files observed"><ul className="plain">{agent.files.map(f => <li key={f}>{f}</li>)}</ul></Group>}
        </div>
      </>
    );
  }
  if (lease || legacy) {
    const name = lease?.name ?? legacy!.name;
    const command = lease?.task
      ? `force recover-worker --dry-run ${lease.task}`
      : `force recover-worker --dry-run --legacy-quiesced --lane ${name} TASK_ID`;
    return (
      <>
        <PaneHead title="LOCK INSPECTOR" meta={<b className="accent">{name}</b>} />
        <div className="scroll">
          {lease ? (
            <dl>
              <Row label="Ownership">{lease.ownership === "live" ? "Active: owner process alive" : lease.ownership === "terminated" ? "Stale: owner has exited" : "Indeterminate"}</Row>
              <Row label="Owner PID">{lease.pid}</Row>
              <Row label="Child group">{lease.group}</Row>
              <Row label="Process identity">{lease.identity}</Row>
              <Row label="Boot identity">{lease.boot}</Row>
              <Row label="Same boot">{lease.sameBoot === null ? null : lease.sameBoot ? "yes" : "no"}</Row>
              <Row label="Task">{lease.task}</Row>
              <Row label="Run">{lease.run}</Row>
              <Row label="Session">{lease.session}</Row>
              <Row label="Acquired">{stamp(lease.acquiredAt)}</Row>
              <Row label="Heartbeat">{lease.heartbeat ? stamp(lease.heartbeat) + " (diagnostic)" : null}</Row>
              <Row label="Reason">{lease.reason}</Row>
              <Row label="Recovery">{lease.eligibility}</Row>
            </dl>
          ) : (
            <dl>
              <Row label="Ownership">Legacy directory lock: no owner recorded</Row>
              <Row label="Reason">{legacy!.reason}</Row>
              <Row label="Recovery">{legacy!.eligibility}</Row>
            </dl>
          )}
          <Group title="Inspect from a terminal"><pre className="raw">{command}</pre><Copy text={command} label="Copy command" /></Group>
          <p className="pad dim">The dashboard cannot release locks. Heartbeats never decide ownership.</p>
        </div>
      </>
    );
  }
  return (
    <>
      <PaneHead title="INSPECTOR" />
      <div className="scroll">
        {project ? (
          <>
            <dl>
              <Row label="Project">{project.name}</Row>
              <Row label="State">{project.state}</Row>
              <Row label="Spec approval">{execution?.spec ? (execution.spec.approved ? "approved " + stamp(execution.spec.approvedAt) : "not approved") : null}</Row>
              <Row label="Block reason">{project.blockReason ?? "none"}</Row>
            </dl>
            {activity?.orchestrator && (
              <Group title="Orchestrator">
                <dl>
                  <Row label="State">{activity.orchestrator.stateLabel}</Row>
                  <Row label="Status">{activity.orchestrator.status}</Row>
                  <Row label="Model">{activity.orchestrator.model}</Row>
                  <Row label="Last event">{activity.orchestrator.lastEventAt ? stamp(activity.orchestrator.lastEventAt) : null}</Row>
                  <Row label="Tokens in / out">{activity.orchestrator.tokens ? `${activity.orchestrator.tokens.input?.toLocaleString() ?? "?"} / ${activity.orchestrator.tokens.output?.toLocaleString() ?? "?"}` : null}</Row>
                </dl>
              </Group>
            )}
            <p className="pad dim">Select a task, attempt, lock or log line to inspect it.</p>
          </>
        ) : <Empty>No project selected.</Empty>}
      </div>
    </>
  );
}
