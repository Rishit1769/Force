"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Dot, Empty, PaneHead } from "./ui";
import { useStore } from "./store";
import { attemptStatus } from "@/lib/model";

function Section({ title, count, children, initial = true }: { title: string; count?: number; children: React.ReactNode; initial?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <section className="tree">
      <button type="button" className="tree-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? "⌄" : "›"}</span>{title}{count !== undefined && <span className="count">{count}</span>}
      </button>
      {open && <ul>{children}</ul>}
    </section>
  );
}

export function Explorer(): React.ReactElement {
  const { projects, project, selectProject, detail, execution, attempts, tasks, selection, select, prefs, setPrefs } = useStore();
  const router = useRouter();
  const plan = detail?.implementation.plan;
  const artifacts = [...(execution?.briefs ?? []).map(f => "briefs/" + f.name), ...(execution?.outputs ?? []).map(f => "runs/" + f.name)];

  return (
    <>
      <PaneHead title="EXPLORER" />
      <div className="scroll">
        {projects?.length === 0 && <Empty>No projects registered. Run <code>force init</code> in a repository.</Empty>}
        <Section title="PROJECTS" count={projects?.length}>
          {(projects ?? []).map(p => (
            <li key={p.id}>
              <button type="button" aria-current={p.id === project?.id} onClick={() => selectProject(p.id)}>
                <span className="name">{p.name}</span><span className="tail">{p.state}</span>
              </button>
            </li>
          ))}
        </Section>
        <Section title="SPECIFICATION AND PLAN">
          <li><button type="button" onClick={() => router.push("/explorer")}>
            <span className="name">dream_build.md</span>
            <span className="tail">{execution?.spec ? (execution.spec.approved ? "approved" : "not approved") : "unreadable"}</span>
          </button></li>
          <li><button type="button" onClick={() => router.push("/graph")}>
            <span className="name">implementation plan</span><span className="tail">{plan ? plan.state : detail?.implementation.status ?? "—"}</span>
          </button></li>
        </Section>
        <Section title="TASK GROUPS" count={tasks.length}>
          {plan?.phases.map(phase => (
            <li key={phase.id}>
              <span className="group-label" title={phase.description}>{phase.id} · {phase.description}</span>
              <ul>
                {tasks.filter(t => t.phase.id === phase.id).map(task => (
                  <li key={task.id}>
                    <button type="button" aria-current={selection?.kind === "task" && selection.id === task.id} onClick={() => select({ kind: "task", id: task.id })}>
                      <span className="name">{task.id} · {task.description}</span><Dot status={task.status} />
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
          {!plan && <li><span className="group-label">No readable plan</span></li>}
        </Section>
        <Section title="WORKER SESSIONS" count={attempts.length}>
          {[...attempts].reverse().map(a => (
            <li key={a.id}>
              <button type="button" aria-current={selection?.kind === "attempt" && selection.id === a.id}
                onClick={() => { select({ kind: "attempt", id: a.id }); if (!prefs.inspectorOpen) setPrefs({ inspectorOpen: true }); }}>
                <span className="name">{a.id.slice(0, 8)}</span><span className="tail">{a.task} #{a.number}</span><Dot status={attemptStatus(a, false)} />
              </button>
            </li>
          ))}
        </Section>
        <Section title="ARTIFACTS" count={artifacts.length} initial={false}>
          {artifacts.map(name => (
            <li key={name}><button type="button" onClick={() => router.push("/logs")}><span className="name">{name}</span></button></li>
          ))}
        </Section>
      </div>
    </>
  );
}
