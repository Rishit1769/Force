"use client";
import { useStore } from "@/components/store";
import { useSelectRow } from "@/components/select-row";
import { Empty, PaneHead, State, stamp } from "@/components/ui";

export default function Page(): React.ReactElement {
  const { projects, project, selectProject, detail, execution, activity, runs, tasks, loading } = useStore();
  const row = useSelectRow();
  const plan = detail?.implementation.plan ?? null;
  const receipt = detail?.implementation.completion ?? null;

  return (
    <>
      <PaneHead title="PROJECT AND PLAN EXPLORER" meta={project?.path} />
      <div className="scroll">
        <h3 className="section-title">Registered projects</h3>
        {projects?.length === 0 && <Empty>{loading ? "Loading…" : "No projects registered. Run force init in a repository."}</Empty>}
        {projects && projects.length > 0 && (
          <table className="grid">
            <thead><tr><th>Name</th><th>State</th><th>Spec</th><th>Repository</th><th>Updated</th></tr></thead>
            <tbody>
              {projects.map(p => (
                <tr key={p.id} tabIndex={0} aria-selected={p.id === project?.id} onClick={() => selectProject(p.id)}
                  onKeyDown={e => { if (e.key === "Enter") selectProject(p.id); }}>
                  <td>{p.name}</td><td className="nowrap">{p.state}</td><td className="nowrap">{p.specStatus ?? "—"}</td><td>{p.path}</td><td className="nowrap">{stamp(p.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {project && (
          <>
            <h3 className="section-title">Specification and plan</h3>
            <dl className="facts">
              <div><dt>Approval</dt><dd>{execution?.spec ? (execution.spec.approved ? "Approved " + stamp(execution.spec.approvedAt) : "Not approved") : "dream_build.md not readable"}</dd></div>
              <div><dt>Specification SHA-256</dt><dd>{execution?.spec?.hash ?? "—"}</dd></div>
              <div><dt>Git branch</dt><dd>{execution?.project.branch ?? "—"}</dd></div>
              <div><dt>Plan</dt><dd>{plan ? `${plan.state}, reviewed through line ${plan.reviewedThroughLine}` : detail?.implementation.reason ?? activity?.planIssue ?? detail?.implementation.status ?? "—"}</dd></div>
              <div><dt>Declared test command</dt><dd>{detail?.spec?.testCommand ?? "none declared"}</dd></div>
              <div><dt>Completion receipt</dt><dd>{receipt ? `${stamp(receipt.at)} at ${receipt.head.slice(0, 12)}` : "none"}</dd></div>
            </dl>
          </>
        )}

        {plan && (
          <>
            <h3 className="section-title">Task groups and tasks</h3>
            <table className="grid">
              <thead><tr><th>Group</th><th>Task</th><th>Description</th><th>Status</th><th>Depends on</th><th>Commits</th></tr></thead>
              <tbody>
                {tasks.map((t, i) => (
                  <tr key={t.id} {...row({ kind: "task", id: t.id })}>
                    <td title={t.phase.description}>{i === 0 || tasks[i - 1].phase.id !== t.phase.id ? `${t.phase.id} · ${t.phase.description}` : ""}</td>
                    <td className="nowrap">{t.id}</td><td>{t.description}</td>
                    <td className="nowrap"><State status={t.status} /></td>
                    <td className="nowrap">{t.phase.dependsOn.join(", ") || "—"}</td>
                    <td className="nowrap">{t.commits.map(c => c.slice(0, 8)).join(", ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <h3 className="section-title">Requirements and checks</h3>
            <table className="grid">
              <thead><tr><th>ID</th><th>Requirement or condition</th></tr></thead>
              <tbody>
                {plan.requirements.map(r => <tr key={"r" + r.id}><td className="nowrap">{r.id}</td><td>{r.description}</td></tr>)}
                {plan.conditions.map(c => <tr key={"c" + c.id}><td className="nowrap">{c.id}</td><td>{c.description} <span className="dim">checks: {c.checkIds.join(", ") || "none"}</span></td></tr>)}
                {plan.checks.map(c => <tr key={"k" + c.id}><td className="nowrap">{c.id}</td><td>{c.kind}: {c.command}</td></tr>)}
              </tbody>
            </table>
            {(plan.blockers.length > 0 || plan.ambiguities.length > 0) && (
              <>
                <h3 className="section-title">Blockers and ambiguities</h3>
                <ul className="plain pad-x">
                  {plan.blockers.map(b => <li key={b} className="warn">Blocker: {b}</li>)}
                  {plan.ambiguities.map(a => <li key={a}>Ambiguity: {a}</li>)}
                </ul>
              </>
            )}
          </>
        )}

        {project && (
          <>
            <h3 className="section-title">Execution history</h3>
            {runs.length === 0 ? <Empty>No runs recorded.</Empty> : (
              <table className="grid">
                <thead><tr><th>Run</th><th>Orchestrator</th><th>Started</th><th>Ended</th><th>Outcome</th></tr></thead>
                <tbody>
                  {runs.map(r => <tr key={r.id}><td>{r.id}</td><td>{r.orchestrator === "claude" ? "Claude Code" : "Codex"}</td><td className="nowrap">{stamp(r.startedAt)}</td><td className="nowrap">{stamp(r.endedAt)}</td><td>{r.endState ?? "open"}</td></tr>)}
                </tbody>
              </table>
            )}
            <h3 className="section-title">Recorded checks</h3>
            {(activity?.verifications.length ?? 0) === 0 ? <Empty>No check results recorded.</Empty> : (
              <table className="grid">
                <thead><tr><th>Time</th><th>Result</th><th>Command</th><th>Summary</th></tr></thead>
                <tbody>
                  {activity!.verifications.map((v, i) => <tr key={i}><td className="nowrap">{stamp(v.at)}</td><td className="nowrap"><State status={v.passed ? "completed" : "failed"} /></td><td>{v.command}</td><td>{v.summary ?? ""}</td></tr>)}
                </tbody>
              </table>
            )}
            <h3 className="section-title">Recent commits</h3>
            {(activity?.commits.length ?? 0) === 0 ? <Empty>No commits recorded for this run.</Empty> : (
              <table className="grid">
                <thead><tr><th>Commit</th><th>Date</th><th>Subject</th></tr></thead>
                <tbody>{activity!.commits.map(c => <tr key={c.hash}><td className="nowrap">{c.hash.slice(0, 10)}</td><td className="nowrap">{stamp(c.date)}</td><td>{c.subject}</td></tr>)}</tbody>
              </table>
            )}
          </>
        )}
      </div>
    </>
  );
}
