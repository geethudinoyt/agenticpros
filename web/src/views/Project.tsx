import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import { CompletionChart, Ring, StatusBars } from "../charts";
import { IconCopy, IconDownload, IconLayers, IconPlug, IconSpark, IconStar } from "../icons";
import { DecisionCard, EmptyNote, GoalCard, StatusPill } from "../ui";
import type { AgentMessageView, ProjectDetail, TaskStatus } from "../types";
import { copyText, formatDateTime, formatPct, timeAgo } from "../utils";
import { RateLimitBanner } from "./Overview";
import { PageHead, BriefText, Timeline } from "./shared";
import { TaskBoard } from "./TaskBoard";
import { TeamPanel } from "./TeamPanel";
import { AuditPanel } from "./AuditPanel";

const TASK_VIEW_KEY = "cc_task_view";
const STATUS_FILTER_LABEL: Record<TaskStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Claimed",
  verified: "Verified",
  cancelled: "Cancelled",
};

function loadTaskView(): "list" | "board" {
  try {
    return localStorage.getItem(TASK_VIEW_KEY) === "board" ? "board" : "list";
  } catch {
    return "list";
  }
}

export function ProjectView({
  detail,
  token,
  liveTick = 0,
  pinned = false,
  onTogglePin,
  onResolve,
  onVerify,
  onCancel,
  onEdit,
  onConnect,
  onTeamChanged,
  onNotify,
}: {
  detail: ProjectDetail;
  token: string;
  liveTick?: number;
  pinned?: boolean;
  onTogglePin?: () => void;
  onTeamChanged?: () => void | Promise<void>;
  onNotify?: (kind: "ok" | "err", text: string) => void;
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
  const [statusFilter, setStatusFilter] = useState<TaskStatus | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  function changeTaskView(next: "list" | "board") {
    setTaskView(next);
    try {
      localStorage.setItem(TASK_VIEW_KEY, next);
    } catch {
      /* ignore */
    }
  }
  const visibleTasks = statusFilter ? tasks.filter((t) => t.status === statusFilter) : tasks;
  const filteredGoals = goals
    .map((g) => ({ goal: g, tasks: visibleTasks.filter((t) => t.goalId === g.id) }))
    .filter((x) => x.tasks.length > 0);
  const filteredUngrouped = visibleTasks.filter((t) => !t.goalId);
  function selectStatus(status: TaskStatus | null) {
    setStatusFilter(status);
  }
  const claimedOnly = Math.max(0, progress.percent - progress.verifiedPercent);
  const remainingWeight = Math.round((progress.totalWeight - progress.completedWeight) * 10) / 10;
  const doneCount = progress.counts.done + progress.counts.verified;
  const goalsDone = goals.filter((g) => g.taskCount > 0 && g.progress.complete).length;
  const planning = project.status === "planning";

  /** Short, state-aware prompt for starting a new agent session on this project (multi-agent handoff). */
  function buildHandoffPrompt(): string {
    const goalName = new Map(goals.map((g) => [g.id, g.title]));
    const openTasks = tasks.filter((t) => t.status === "todo" || t.status === "in_progress").slice(0, 12);
    const lines = openTasks.map(
      (t) =>
        `  - [${t.status === "in_progress" ? "in progress" : "todo"}] ${t.title}${t.goalId && goalName.has(t.goalId) ? ` (goal: ${goalName.get(t.goalId)})` : ""} · w${t.weight}`,
    );
    return [
      `You are picking up project "${project.slug}" (${project.name}) in Command Center. The "command-center" MCP server is available in this session.`,
      `1. Call get_project with project "${project.slug}" and read the brief, goals, tasks, pendingDecisions and nextStep.`,
      `2. Platform numbers (do not recompute or report your own): ${formatPct(progress.percent)}% claimed, ${formatPct(progress.verifiedPercent)}% verified, ${progress.remaining} task(s) remaining.`,
      pendingDecisions.length > 0
        ? `3. ${pendingDecisions.length} approval request(s) are already waiting on the user — do not duplicate them; continue with other work.`
        : "3. No approvals are pending.",
      `4. nextStep: ${detail.nextStep}`,
      openTasks.length > 0 ? `Open tasks:\n${lines.join("\n")}` : "No todo/in-progress tasks — ask the user what to add with add_task.",
      `5. Multi-session etiquette: call list_sessions, then register_session with your agent name and project "${project.slug}". Pick a task nobody else is on, call start_task before working, and complete_task only when acceptance criteria are met — with real evidence (commit, test result, file path). Use block_task if stuck, request_permission then wait_for_decision when you need the user, and end_session with a short summary when done. Never report percentages yourself.`,
      `6. Team mode: this project may have a coordinator and teammates. Call join_team (project "${project.slug}", your sessionId) then team_status; take work atomically with claim_next_task (waitSeconds 30-90 if tasks are still being planned) instead of starting a task manually. Hand off with handoff_task if you cannot finish; new goals are added with add_goal and broken into tasks with add_task (goal = goal id).`,
    ].join("\n");
  }

  const [promptBody, setPromptBody] = useState("");
  const [promptTarget, setPromptTarget] = useState<string>("project");
  const [promptState, setPromptState] = useState<"idle" | "sending" | "sent">("idle");
  const [promptError, setPromptError] = useState("");
  const [messages, setMessages] = useState<AgentMessageView[]>([]);
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const promptCardRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setPromptTarget("project");
  }, [project.slug]);

  // If the selected member leaves the team, fall back to the whole project.
  useEffect(() => {
    if (promptTarget.startsWith("s:") && !detail.team.members.some((m) => `s:${m.sessionId}` === promptTarget)) {
      setPromptTarget("project");
    }
  }, [detail.team.members, promptTarget]);

  function promptMember(sessionId: string) {
    setPromptTarget(`s:${sessionId}`);
    promptCardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => promptInputRef.current?.focus(), 250);
  }

  useEffect(() => {
    if (!token) return;
    let stop = false;
    api
      .messages(token, 60)
      .then((res) => {
        if (stop) return;
        setMessages(res.messages.filter((m) => !m.projectId || m.project?.slug === project.slug));
      })
      .catch(() => {
        /* non-fatal */
      });
    return () => {
      stop = true;
    };
  }, [token, project.slug, liveTick, events.length]);

  async function sendPrompt(e: FormEvent) {
    e.preventDefault();
    const body = promptBody.trim();
    if (!body || promptState === "sending") return;
    setPromptState("sending");
    setPromptError("");
    try {
      const sessionId = promptTarget.startsWith("s:") ? promptTarget.slice(2) : null;
      await api.sendPrompt(token, { body, project: project.slug, sessionId });
      setPromptBody("");
      setPromptState("sent");
      window.setTimeout(() => setPromptState("idle"), 1600);
      const res = await api.messages(token, 60);
      setMessages(res.messages.filter((m) => !m.projectId || m.project?.slug === project.slug));
      void onTeamChanged?.();
    } catch (err) {
      setPromptState("idle");
      setPromptError(err instanceof Error ? err.message : String(err));
    }
  }

  async function copyHandoff() {
    const ok = await copyText(buildHandoffPrompt());
    if (ok) {
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 1800);
    }
  }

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
        {onTogglePin && (
          <button
            className={`btn btn-ghost btn-pin ${pinned ? "is-pinned" : ""}`}
            onClick={onTogglePin}
            aria-pressed={pinned}
            title={pinned ? "Unpin this project from the top of the sidebar" : "Pin this project to the top of the sidebar"}
          >
            <IconStar size={14} filled={pinned} /> {pinned ? "Pinned" : "Pin"}
          </button>
        )}
        <button className="btn btn-ghost" onClick={() => void copyHandoff()} title="Copy a ready-to-paste prompt for starting another agent session on this project">
          <IconCopy size={14} /> {promptCopied ? "Copied!" : "Copy task prompt"}
        </button>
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

      <TeamPanel
        detail={detail}
        token={token}
        onChanged={onTeamChanged ?? (() => undefined)}
        onNotify={onNotify ?? (() => undefined)}
        onPromptMember={promptMember}
      />

      <AuditPanel
        detail={detail}
        token={token}
        onChanged={onTeamChanged ?? (() => undefined)}
        onNotify={onNotify ?? (() => undefined)}
      />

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
        <div className="stack" id="tasks-section">
          {tasks.length > 0 && (
            <div className="section-head tasks-head">
              <h2>Goals &amp; tasks</h2>
              <span className="section-count">
                {statusFilter ? `${visibleTasks.length}/${tasks.length}` : tasks.length}
              </span>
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
          {statusFilter && (
            <div className="task-filter-bar" role="status">
              <span className={`task-filter-dot task-filter-dot-${statusFilter}`} />
              <span className="task-filter-text">
                Showing <b>{STATUS_FILTER_LABEL[statusFilter]}</b> tasks · <b>{visibleTasks.length}</b> of{" "}
                {tasks.length}
              </span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => selectStatus(null)}>
                Show all tasks
              </button>
            </div>
          )}
          {taskView === "board" && tasks.length > 0 && (
            <TaskBoard tasks={tasks} goals={goals} onVerify={onVerify} onlyStatus={statusFilter} />
          )}
          {taskView === "list" &&
            filteredGoals.map(({ goal: g, tasks: gt }) => (
              <GoalCard key={g.id} goal={g} tasks={gt} onVerify={onVerify} onCancel={onCancel} />
            ))}
          {taskView === "list" && filteredUngrouped.length > 0 && (
            <GoalCard tasks={filteredUngrouped} onVerify={onVerify} onCancel={onCancel} />
          )}
          {tasks.length > 0 && visibleTasks.length === 0 && (
            <section className="card card-pad">
              <EmptyNote
                icon={<IconLayers size={18} />}
                title="No tasks in this status"
                text="Pick another bar from the Task mix, or show all tasks again."
              >
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => selectStatus(null)}
                  style={{ marginTop: 10 }}
                >
                  Show all tasks
                </button>
              </EmptyNote>
            </section>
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
          <section className="card card-pad prompt-card" ref={promptCardRef}>
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">Prompt the agents</h2>
                <p className="card-sub">
                  Send to everyone on this project or one teammate - same queue as the phone. They read it with
                  get_inbox / wait_for_inbox, can reply with reply_message, and confirm with ack_message.
                </p>
              </div>
            </div>
            <form className="prompt-form" onSubmit={(e) => void sendPrompt(e)}>
              {detail.team.members.length > 0 && (
                <select
                  className="select prompt-target"
                  value={promptTarget}
                  onChange={(e) => setPromptTarget(e.target.value)}
                  aria-label="Prompt target"
                >
                  <option value="project">All agents on this project ({detail.team.members.length})</option>
                  {detail.team.members.map((m) => (
                    <option key={m.sessionId} value={`s:${m.sessionId}`}>
                      {m.isCoordinator ? "Coordinator" : m.role && m.role !== "member" ? m.role : "Agent"} - {m.agent}
                    </option>
                  ))}
                </select>
              )}
              <textarea
                ref={promptInputRef}
                className="input prompt-input"
                rows={2}
                placeholder={promptTarget.startsWith("s:") ? "Message this agent directly..." : "e.g. Finish the payment tests, then report evidence..."}
                value={promptBody}
                onChange={(e) => setPromptBody(e.target.value)}
                aria-label="Prompt for agents"
              />
              {promptError && <p className="form-error">{promptError}</p>}
              <div className="prompt-form-row">
                <span className="prompt-hint">
                  {promptTarget.startsWith("s:") ? "Targeted to one session - delivered on its next inbox check" : "Delivered on each agent's next inbox check"}
                </span>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={!promptBody.trim() || promptState === "sending"}
                >
                  {promptState === "sending" ? "Sending..." : promptState === "sent" ? "Sent" : "Send prompt"}
                </button>
              </div>
            </form>
            {messages.length > 0 && (
              <div className="prompt-history">
                {messages.slice(0, 6).map((m) => (
                  <div className={`pmsg pmsg-${m.status}`} key={m.id}>
                    <div className="pmsg-top">
                      <span className={`pmsg-pill pmsg-pill-${m.status}`}>
                        {m.status === "done" ? "Acked" : m.status === "delivered" ? "Delivered" : "Waiting for agent"}
                      </span>
                      <span className="pmsg-who">
                        {m.projectId ? (m.project?.name ?? "Project") : "All agents"}
                        {m.sessionAgent ? ` · ${m.sessionAgent}` : ""}
                      </span>
                      <time title={formatDateTime(m.createdAt)}>{timeAgo(m.createdAt)}</time>
                    </div>
                    <p className="pmsg-body">{m.body}</p>
                    {m.replies.length > 0 && (
                      <div className="pmsg-replies">
                        {m.replies.map((r) => (
                          <div className="pmsg-reply" key={r.id}>
                            <span className="pmsg-reply-who">Agent replied · {timeAgo(r.createdAt)}</span>
                            {r.body}
                          </div>
                        ))}
                      </div>
                    )}
                    {m.ackNote && <p className="pmsg-note">Agent note: {m.ackNote}</p>}
                  </div>
                ))}
              </div>
            )}
          </section>
          <section className="card card-pad">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">Task mix</h2>
                <p className="card-sub">Tasks by status · click a bar to show those tasks</p>
              </div>
            </div>
            <StatusBars counts={progress.counts} active={statusFilter} onSelect={selectStatus} />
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
