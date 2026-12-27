import { IconArrowRight, IconArrowUpRight, IconCheck } from "../icons";
import { DecisionCard, EmptyNote } from "../ui";
import type { WorkspaceOverview } from "../types";
import { PageHead } from "./shared";

export function InboxView({
  overview,
  onResolve,
  onOpenProject,
  onOverview,
}: {
  overview: WorkspaceOverview;
  onResolve: (
    id: string,
    status: "approved" | "denied" | "answered",
    response: string,
  ) => Promise<void>;
  onOpenProject: (slug: string) => void;
  onOverview: () => void;
}) {
  const pending = overview.pendingDecisions;
  const blocked = overview.blockedTasks;
  const projectCount = new Set(pending.map((d) => d.project.slug)).size;

  return (
    <>
      <PageHead
        title="Needs your input"
        sub={
          pending.length > 0
            ? `${pending.length} request${pending.length === 1 ? "" : "s"} waiting across ${projectCount} project${projectCount === 1 ? "" : "s"}. Only you can resolve these — agents read your answer with check_decision.`
            : "Permission requests, decisions and questions from your agents land here."
        }
      />

      {pending.length === 0 ? (
        <section className="card card-pad">
          <EmptyNote
            icon={<IconCheck size={18} />}
            title="You're all caught up"
            text="No agent is waiting on your approval, decision or answer right now."
          >
            <button className="btn btn-ghost" onClick={onOverview} style={{ marginTop: 12 }}>
              Back to overview <IconArrowRight size={13} />
            </button>
          </EmptyNote>
        </section>
      ) : (
        <div className="stack">
          {pending.map((d) => (
            <div className="card inbox-card" key={d.id}>
              <DecisionCard decision={d} onResolve={onResolve} onOpenProject={onOpenProject} />
            </div>
          ))}
        </div>
      )}

      {blocked.length > 0 && (
        <section className="card card-pad" style={{ marginTop: 16 }}>
          <div className="card-head card-head-tight">
            <div>
              <h2 className="card-title">Blocked tasks</h2>
              <p className="card-sub">
                Agents reported these blockers. They do not need approval yet, but you may want to
                help unblock them.
              </p>
            </div>
            <span className="count-pill">{blocked.length}</span>
          </div>
          <ul className="blocked-list">
            {blocked.map((b) => (
              <li key={b.taskId}>
                <button type="button" onClick={() => onOpenProject(b.project.slug)}>
                  <div className="blocked-main">
                    <div className="blocked-top">
                      <strong>{b.title}</strong>
                      <span className="blocked-project">{b.project.name}</span>
                    </div>
                    <p>{b.reason || "No reason given."}</p>
                  </div>
                  <IconArrowUpRight size={14} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
