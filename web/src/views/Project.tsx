import { useState } from "react";
import { CompletionChart, Ring, StatusBars } from "../charts";
import { IconBots, IconDownload, IconLayers, IconPlug, IconSpark } from "../icons";
import { DecisionCard, EmptyNote, GoalCard, StatusPill } from "../ui";
import { AgentAvatar } from "../visuals";
import type { ProjectDetail } from "../types";
import { SESSION_STATUS_LABEL, formatDateTime, formatPct, resetTimeText, sinceCompact, timeAgo } from "../utils";
import { RateLimitBanner, sessStatusLabel } from "./Overview";
import { PageHead, BriefText, Timeline } from "./shared";
import { TaskBoard } from "./TaskBoard";

const TASK_VIEW_KEY = "cc_task_view";

function loadTaskView(): "list" | "board" {
  try {
    return localStorage.getItem(TASK_VIEW_KEY) === "board" ? "board" : "list";
  } catch {
    return "list";
  }
}

export function ProjectView({
  detail,
  onResolve,
  onVerify,
  onCancel,
  onEdit,
  onConnect,
}: {
  detail: ProjectDetail;
  onResolve: (
    id: string,
    status: "approved" | "denied" | "answered",
    response: string,
  ) => Promise<void>;
  onVerify: (taskId: string) => Promise<void>;
  onCancel: (taskId: string) => Promise<void>;
  onEdit: () => void;
  onConnect: () => void;
}) {
  const { project, progress, goals, tasks, pendingDecisions, events, history } = detail;
  const [taskView, setTaskView] = useState<"list" | "board">(loadTaskView);
  function changeTaskView(next: "list" | "board") {
    setTaskView(next);
    try {
      localStorage.setItem(TASK_VIEW_KEY, next);
    } catch {
      /* ignore */
    }
  }
  const ungrouped = tasks.filter((t) => !t.goalId);
  const claimedOnly = Math.max(0, progress.percent - progress.verifiedPercent);
  const remainingWeight = Math.round((progress.totalWeight - progress.completedWeight) * 10) / 10;
  const doneCount = progress.counts.done + progress.counts.verified;
  const goalsDone = goals.filter((g) => g.taskCount > 0 && g.progress.complete).length;
  const planning = project.status === "planning";

  function exportPlan() {
    const payload = {
      exportedAt: new Date().toISOString(),
      project,
      progress,
      goals,
      tasks,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.slug}-plan.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1200);
  }

  return (
    <>
      <PageHead
        title={
          <span className="title-with-pill">
            {project.name}
            <StatusPill status={project.status} />
          </span>
        }
        sub={<BriefText brief={project.brief} />}
      >
        <button className="btn btn-ghost" onClick={onEdit}>
          Edit project
        </button>
        <button className="btn btn-ghost" onClick={exportPlan}>
          <IconDownload size={14} /> Export plan
        </button>
        <button className="btn btn-ghost" onClick={onConnect}>
          <IconPlug size={14} /> Agent setup
        </button>
      </PageHead>

      {pendingDecisions.length > 0 && (
        <section className="card decisions-card">
          <div className="card-head">
            <div>
              <h2 className="card-title">
                <span className="pulse-dot" /> Needs your input
              </h2>
              <p className="card-sub">Your agent is waiting on these before it can continue</p>
            </div>
            <span className="count-pill amber">{pendingDecisions.length}</span>
          </div>
          <div className="decision-list">
            {pendingDecisions.map((d) => (
              <DecisionCard key={d.id} decision={d} onResolve={onResolve} />
            ))}
          </div>
        </section>
      )}

      {planning && (
        <section className="card callout">
          <div className="callout-ico">
            <IconSpark size={18} />
          </div>
          <div className="callout-text">
            <h3>Waiting for a plan</h3>
            <p>
              Connect an agent to this project. It reads the brief, calls <code>submit_plan</code> with
              goals and tasks, and progress starts counting from there.
            </p>
          </div>
          <button className="btn btn-primary" onClick={onConnect}>
            <IconPlug size={14} /> Connect agents
          </button>
        </section>
      )}

      <RateLimitBanner sessions={detail.sessions} />

      {detail.sessions.length > 0 && (
        <section className="card sessions-strip">
          <div className="sessions-strip-head">
            <span className="sessions-strip-title">
              <IconBots size={14} /> Agents on this project <b>{detail.sessions.length}</b>
            </span>
            <span className="sessions-strip-sub">
              Live sessions via MCP — heartbeats update automatically
            </span>
          </div>
          <div className="sessions-strip-list">
            {detail.sessions.map((s) => (
              <div key={s.id} className={`sess-mini sess-mini-${s.status}`}>
                <AgentAvatar name={s.agent} size={32} status={s.status} />
                <div className="sess-mini-body">
                  <strong>{s.agent}</strong>
                  <span>
                    {s.status === "rate_limited"
                      ? `Paused — resumes ${resetTimeText(s.rateLimitUntil)}${s.rateLimitWindow ? ` · ${s.rateLimitWindow}` : ""}`
                      : s.taskTitle
                        ? `${s.goalTitle ? `${s.goalTitle} › ` : ""}${s.taskTitle}`
                        : (s.statusMessage ?? sessStatusLabel(s))}
                  </span>
                </div>
                <span className="sess-mini-side">
                  <span className={`sess-pill sess-pill-${s.status}`}>
                    {SESSION_STATUS_LABEL[s.status]}
                  </span>
                  <time title={`Started ${formatDateTime(s.startedAt)} · last check-in ${formatDateTime(s.lastSeenAt)}`}>
                    {sinceCompact(s.startedAt)} · {timeAgo(s.lastSeenAt)}
                  </time>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="proj-top">
        <section className="card completion-card">
          <div className="card-head card-head-tight">
            <div>
              <h2 className="card-title">Completion</h2>
              <p className="card-sub">Weighted by task size</p>
            </div>
          </div>
          <div className="completion-ring-wrap">
            <Ring percent={progress.percent} verifiedPercent={progress.verifiedPercent} size={168} stroke={12} />
            <div className="ring-center">
              <span className="ring-num">
                {formatPct(progress.percent)}
                <i>%</i>
              </span>
              <span className="ring-cap">claimed</span>
            </div>
          </div>
          <div className="ring-legend">
            <span>
              <i className="dot-swatch" style={{ background: "#63d29b" }} /> Verified{" "}
              {formatPct(progress.verifiedPercent)}%
            </span>
            <span>
              <i className="dot-swatch" style={{ background: "#a5b4ff" }} /> Claimed only{" "}
              {formatPct(claimedOnly)}%
            </span>
          </div>
          <dl className="kv-list">
            <div>
              <dt>Goals complete</dt>
              <dd>
                {goalsDone}
                <span> / {goals.length}</span>
              </dd>
            </div>
            <div>
              <dt>Tasks done</dt>
              <dd>
                {doneCount}
                <span> / {progress.totalTasks}</span>
              </dd>
            </div>
            <div>
              <dt>Remaining effort</dt>
              <dd>
                {remainingWeight}
                <span> pts</span>
              </dd>
            </div>
            <div>
              <dt>In progress</dt>
              <dd>{progress.counts.in_progress}</dd>
            </div>
            <div>
              <dt>Blocked</dt>
              <dd className={progress.counts.blocked > 0 ? "dd-amber" : ""}>{progress.counts.blocked}</dd>
            </div>
          </dl>
        </section>

        <section className="card trend-card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Progress trend</h2>
              <p className="card-sub">Weighted completion over the last 14 days</p>
            </div>
            <div className="trend-now">
              <span>
                <i style={{ background: "#a5b4ff" }} /> {formatPct(progress.percent)}% claimed
              </span>
              <span>
                <i style={{ background: "#63d29b" }} /> {formatPct(progress.verifiedPercent)}% verified
              </span>
            </div>
          </div>
          <div className="chart-body">
            <CompletionChart
              history={history}
              height={228}
              emptyText="The trend starts after the first plan is submitted."
            />
          </div>
          <div className="chart-foot">
            <span>
              <i className="line-key claimed" /> Claimed
            </span>
            <span>
              <i className="line-key verified" /> Verified
            </span>
            <span>
              <i className="line-key target" /> Target 100%
            </span>
            <span className="chart-foot-note" title={detail.nextStep}>
              {detail.nextStep}
            </span>
          </div>
        </section>
      </div>

      <div className="content-grid">
        <div className="stack">
          {tasks.length > 0 && (
            <div className="section-head tasks-head">
              <h2>Goals &amp; tasks</h2>
              <span className="section-count">{tasks.length}</span>
              <div className="view-toggle" role="group" aria-label="Task view">
                <button
                  type="button"
                  className={`view-toggle-btn ${taskView === "list" ? "active" : ""}`}
                  onClick={() => changeTaskView("list")}
                >
                  List
                </button>
                <button
                  type="button"
                  className={`view-toggle-btn ${taskView === "board" ? "active" : ""}`}
                  onClick={() => changeTaskView("board")}
                >
                  Board
                </button>
              </div>
            </div>
          )}
          {taskView === "board" && tasks.length > 0 && (
            <TaskBoard tasks={tasks} goals={goals} onVerify={onVerify} />
          )}
          {taskView === "list" &&
            goals.map((g) => (
              <GoalCard
                key={g.id}
                goal={g}
                tasks={tasks.filter((t) => t.goalId === g.id)}
                onVerify={onVerify}
                onCancel={onCancel}
              />
            ))}
          {taskView === "list" && ungrouped.length > 0 && (
            <GoalCard tasks={ungrouped} onVerify={onVerify} onCancel={onCancel} />
          )}
          {tasks.length === 0 && (
            <section className="card card-pad">
              <EmptyNote
                icon={<IconLayers size={18} />}
                title="No tasks yet"
                text="Tasks appear here as soon as an agent submits a plan."
              />
            </section>
          )}
        </div>
        <aside className="stack">
          <section className="card card-pad">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">Task mix</h2>
                <p className="card-sub">Tasks by status</p>
              </div>
            </div>
            <StatusBars counts={progress.counts} />
          </section>
          <section className="card card-pad activity-card">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">Activity</h2>
                <p className="card-sub">{events.length} events</p>
              </div>
            </div>
            <div className="activity-scroll">
              <Timeline events={events.slice(0, 40)} />
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}
