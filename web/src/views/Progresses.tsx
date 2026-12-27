import { useEffect, useState } from "react";
import { ApiError, api } from "../api";
import { Ring, SegmentedProgress } from "../charts";
import { IconAlert, IconArrowRight, IconProgress } from "../icons";
import { EmptyNote, StatusPill } from "../ui";
import type { ProgressBoard } from "../types";
import { SESSION_STATUS_LABEL, formatPct, resetTimeText, timeAgo } from "../utils";
import { SessionDots } from "./Overview";
import { PageHead } from "./shared";

export function ProgressesView({
  token,
  liveTick = 0,
  onUnauthorized,
  onOpenProject,
  onOverview,
}: {
  token: string;
  liveTick?: number;
  onUnauthorized: (message: string) => void;
  onOpenProject: (slug: string) => void;
  onOverview: () => void;
}) {
  const [board, setBoard] = useState<ProgressBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    const load = async () => {
      controller = new AbortController();
      try {
        const data = await api.progresses(token, controller.signal);
        if (stop) return;
        setBoard(data);
        setError(null);
        setLoading(false);
      } catch (err) {
        if (stop || (err instanceof DOMException && err.name === "AbortError")) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized(err.message);
          return;
        }
        if (err instanceof ApiError) {
          setError(err.message);
          setLoading(false);
        }
      }
      if (!stop) timer = window.setTimeout(load, 3000);
    };
    void load();
    return () => {
      stop = true;
      controller?.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, [token, onUnauthorized, liveTick]);

  return (
    <>
      <PageHead
        title="Progresses"
        sub="Weighted progress for every project and goal — hover any bar for exact claimed, verified and remaining details."
      />
      {error && (
        <div className="notice notice-red" style={{ marginBottom: 14 }}>
          <IconAlert size={15} />
          <div>{error}</div>
        </div>
      )}
      {!board && loading && (
        <div className="loading-block">
          <span className="spinner" />
          <span>Loading progress…</span>
        </div>
      )}
      {board && board.totals.projects === 0 && (
        <section className="card card-pad">
          <EmptyNote
            icon={<IconProgress size={18} />}
            title="Nothing to chart yet"
            text="Create a project and let an agent submit a plan. Every project and each of its goals gets its own weighted progress bar here."
          >
            <button className="btn btn-ghost" onClick={onOverview} style={{ marginTop: 12 }}>
              Back to overview <IconArrowRight size={13} />
            </button>
          </EmptyNote>
        </section>
      )}
      {board && board.totals.projects > 0 && (
        <>
          <section className="card progress-summary">
            <div className="ps-head">
              <div className="ps-ring">
                <Ring percent={board.totals.percent} verifiedPercent={board.totals.verifiedPercent} size={74} stroke={8} />
              </div>
              <div className="ps-head-text">
                <h2 className="card-title">All projects</h2>
                <p className="card-sub">
                  {board.totals.projects} project{board.totals.projects === 1 ? "" : "s"} ·{" "}
                  {board.totals.completedWeight} of {board.totals.totalWeight} weighted points claimed
                </p>
              </div>
              <div className="ps-values">
                <span>
                  <b>{formatPct(board.totals.percent)}%</b> claimed
                </span>
                <span className="ps-verified">
                  <b>{formatPct(board.totals.verifiedPercent)}%</b> verified
                </span>
              </div>
            </div>
            <SegmentedProgress
              percent={board.totals.percent}
              verifiedPercent={board.totals.verifiedPercent}
              height={10}
              points={{
                total: board.totals.totalWeight,
                completed: board.totals.completedWeight,
                verified: board.totals.verifiedWeight,
              }}
              label="Overall weighted progress across all projects"
            />
            <div className="chart-foot ps-foot">
              <span>
                <i className="line-key" style={{ borderTopColor: "var(--green)" }} /> Verified{" "}
                {formatPct(board.totals.verifiedPercent)}%
              </span>
              <span>
                <i className="line-key" /> Claimed {formatPct(board.totals.percent)}%
              </span>
              <span>
                <i className="line-key" style={{ borderTopColor: "#3f4550" }} /> Remaining{" "}
                {formatPct(Math.max(0, 100 - board.totals.percent))}%
              </span>
              <span className="chart-foot-note">
                {board.sessionSummary.total > 0
                  ? `${board.sessionSummary.active} live session${board.sessionSummary.active === 1 ? "" : "s"} across projects`
                  : "No live sessions right now"}
              </span>
            </div>
          </section>

          <div className="progress-list">
            {board.projects.map((item) => {
              const p = item.project;
              const pr = item.progress;
              const goalsDone = item.goals.filter((g) => g.taskCount > 0 && g.progress.complete).length;
              return (
                <article key={p.id} className={`card pbar-card status-${p.status}`}>
                  <header className="pbar-head">
                    <div className="pbar-title">
                      <span className="pbar-ring">
                        <Ring percent={pr.percent} verifiedPercent={pr.verifiedPercent} size={46} stroke={5} />
                      </span>
                      <h3>{p.name}</h3>
                      <StatusPill status={p.status} />
                      <SessionDots sessions={item.sessions} />
                    </div>
                    <div className="pbar-right">
                      <span className="pbar-pct">{formatPct(pr.percent)}%</span>
                      <span className="pbar-sub">{formatPct(pr.verifiedPercent)}% verified</span>
                      <button className="btn btn-ghost btn-sm" onClick={() => onOpenProject(p.slug)}>
                        Open project <IconArrowRight size={12} />
                      </button>
                    </div>
                  </header>
                  <SegmentedProgress
                    percent={pr.percent}
                    verifiedPercent={pr.verifiedPercent}
                    height={12}
                    points={{
                      total: pr.totalWeight,
                      completed: pr.completedWeight,
                      verified: pr.verifiedWeight,
                    }}
                    label={`${p.name}: ${formatPct(pr.percent)} percent claimed`}
                  />
                  <div className="pbar-meta">
                    {item.goals.length > 0 && (
                      <span>
                        <b>
                          {goalsDone}/{item.goals.length}
                        </b>{" "}
                        goals complete
                      </span>
                    )}
                    <span>
                      <b>
                        {pr.counts.done + pr.counts.verified}/{pr.totalTasks}
                      </b>{" "}
                      tasks done
                    </span>
                    <span>
                      <b>{pr.remaining}</b> remaining
                    </span>
                    <span>
                      <b>{Math.round((pr.totalWeight - pr.completedWeight) * 10) / 10}</b> pts left
                    </span>
                    {pr.counts.in_progress > 0 && (
                      <span>
                        <b>{pr.counts.in_progress}</b> in progress
                      </span>
                    )}
                    {pr.counts.blocked > 0 && (
                      <span className="pc-warn">
                        <b>{pr.counts.blocked}</b> blocked
                      </span>
                    )}
                    {item.pendingDecisions > 0 && (
                      <span className="pc-warn">
                        <b>{item.pendingDecisions}</b> waiting for you
                      </span>
                    )}
                    {item.lastActivityAt && (
                      <span className="pbar-last">active {timeAgo(item.lastActivityAt)}</span>
                    )}
                  </div>
                  {item.sessions.length > 0 && (
                    <ul className="pbar-sessions">
                      {item.sessions.map((s) => (
                        <li key={s.id} className={`sess-pill-row sess-row-${s.status}`}>
                          <i className={`sess-dot sess-dot-${s.status}`} />
                          <b>{s.agent}</b>
                          <span>
                            {s.status === "rate_limited"
                              ? `paused by rate limit — resumes ${resetTimeText(s.rateLimitUntil)}`
                              : s.taskTitle
                                ? `${s.goalTitle ? `${s.goalTitle} › ` : ""}${s.taskTitle}`
                                : (s.statusMessage ?? SESSION_STATUS_LABEL[s.status])}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="pbar-goals">
                    {item.goals.map((g) => (
                      <div className="pbar-goal" key={g.id}>
                        <div className="pg-top">
                          <span className="pg-title">{g.title}</span>
                          <span className="pg-pct">
                            {formatPct(g.progress.percent)}% · {g.doneCount}/{g.taskCount} tasks
                          </span>
                        </div>
                        <SegmentedProgress
                          percent={g.progress.percent}
                          verifiedPercent={g.progress.verifiedPercent}
                          height={5}
                          points={{
                            total: g.progress.totalWeight,
                            completed: g.progress.completedWeight,
                            verified: g.progress.verifiedWeight,
                          }}
                          label={`${g.title}: ${formatPct(g.progress.percent)} percent claimed`}
                        />
                      </div>
                    ))}
                    {item.goals.length === 0 && (
                      <p className="pg-empty">
                        No plan yet — an agent has not submitted goals and tasks for this project.
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
