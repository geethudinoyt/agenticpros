import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { API_BASE } from "./api";
import type {
  ActivityEvent,
  Decision,
  GoalWithProgress,
  ProjectDetail,
  Task,
  TaskStatus,
} from "./types";

/* ---------------------------------- utils --------------------------------- */

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "—";
  const s = Math.floor(Math.max(0, Date.now() - t) / 1000);
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function formatPct(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function progressTone(p: number): string {
  if (p >= 100) return "var(--green)";
  if (p <= 0) return "var(--faint)";
  return "var(--sky)";
}

const STATUS_LABEL: Record<string, string> = {
  planning: "Planning",
  active: "Active",
  complete: "Complete",
  todo: "To do",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Claimed done",
  verified: "Verified",
  cancelled: "Cancelled",
};

export function StatusPill({ status }: { status: string }) {
  return (
    <span className={`pill pill-${status}`}>
      <i className="pill-dot" />
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

/* ---------------------------------- charts -------------------------------- */

export function Ring({
  percent,
  verifiedPercent,
  size = 184,
  stroke = 15,
}: {
  percent: number;
  verifiedPercent: number;
  size?: number;
  stroke?: number;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, percent));
  const v = Math.max(0, Math.min(100, verifiedPercent));
  const claimed = Math.max(0, p - v);
  const vLen = (v / 100) * c;
  const cLen = (claimed / 100) * c;
  const mid = size / 2;
  const rotate = `rotate(-90 ${mid} ${mid})`;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="ring"
      role="img"
      aria-label={`${formatPct(p)} percent complete, ${formatPct(v)} percent verified`}
    >
      <circle
        cx={mid}
        cy={mid}
        r={r}
        fill="none"
        stroke="var(--ring-track)"
        strokeWidth={stroke}
      />
      {cLen > 0.5 && (
        <circle
          className="ring-claimed"
          cx={mid}
          cy={mid}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeDasharray={`${cLen} ${c - cLen}`}
          strokeDashoffset={-vLen}
          transform={rotate}
        />
      )}
      {vLen > 0.5 && (
        <circle
          className="ring-verified"
          cx={mid}
          cy={mid}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeDasharray={`${vLen} ${c - vLen}`}
          transform={rotate}
        />
      )}
    </svg>
  );
}

export function ProgressBar({
  percent,
  verifiedPercent,
  height = 8,
}: {
  percent: number;
  verifiedPercent: number;
  height?: number;
}) {
  const p = Math.max(0, Math.min(100, percent));
  const v = Math.max(0, Math.min(100, verifiedPercent));
  const claimed = Math.max(0, p - v);
  return (
    <div className="bar" style={{ height }}>
      <span className="bar-claimed" style={{ width: `${claimed}%` }} />
      <span className="bar-verified" style={{ width: `${v}%` }} />
    </div>
  );
}

export function Stat({
  label,
  value,
  hint,
  tone = "muted",
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "sky" | "green" | "amber" | "muted";
}) {
  return (
    <div className={`stat tone-${tone}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      <span className="stat-hint">{hint}</span>
    </div>
  );
}

/* ---------------------------------- modal --------------------------------- */

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "modal-wide" : ""}`} role="dialog" aria-modal="true">
        <header className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function CopyBlock({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="copy-block">
      {label && <span className="copy-label">{label}</span>}
      <div className="copy-row">
        <code>{value}</code>
        <button className="btn btn-ghost btn-sm" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

/* -------------------------------- decisions ------------------------------- */

export function DecisionsPanel({
  decisions,
  onResolve,
}: {
  decisions: Decision[];
  onResolve: (
    id: string,
    status: "approved" | "denied" | "answered",
    response: string,
  ) => Promise<void>;
}) {
  return (
    <section className="decisions card">
      <div className="decisions-head">
        <span className="pulse" />
        <h2>Needs your input</h2>
        <span className="count-badge">{decisions.length}</span>
        <span className="decisions-sub">Your agent is waiting on these</span>
      </div>
      <div className="decision-list">
        {decisions.map((d) => (
          <DecisionItem key={d.id} decision={d} onResolve={onResolve} />
        ))}
      </div>
    </section>
  );
}

function DecisionItem({
  decision,
  onResolve,
}: {
  decision: Decision;
  onResolve: (
    id: string,
    status: "approved" | "denied" | "answered",
    response: string,
  ) => Promise<void>;
}) {
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function act(status: "approved" | "denied" | "answered") {
    setBusy(status);
    setError("");
    try {
      await onResolve(decision.id, status, response.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const kindLabel =
    decision.kind === "permission"
      ? "Permission"
      : decision.kind === "question"
        ? "Question"
        : "Decision";

  return (
    <div className={`decision decision-${decision.kind}`}>
      <div className="decision-top">
        <span className={`kind kind-${decision.kind}`}>{kindLabel}</span>
        <time>{timeAgo(decision.createdAt)}</time>
      </div>
      <p className="decision-prompt">{decision.prompt}</p>
      <textarea
        className="input"
        rows={2}
        placeholder={
          decision.kind === "permission"
            ? "Optional note or condition for the agent…"
            : "Type your answer for the agent…"
        }
        value={response}
        onChange={(e) => setResponse(e.target.value)}
        disabled={busy !== null}
      />
      {error && <p className="form-error">{error}</p>}
      <div className="decision-actions">
        {decision.kind === "permission" ? (
          <>
            <button
              className="btn btn-approve"
              disabled={busy !== null}
              onClick={() => act("approved")}
            >
              {busy === "approved" ? "Approving…" : "Approve"}
            </button>
            <button
              className="btn btn-deny"
              disabled={busy !== null}
              onClick={() => act("denied")}
            >
              {busy === "denied" ? "Denying…" : "Deny"}
            </button>
          </>
        ) : (
          <>
            <button
              className="btn btn-approve"
              disabled={busy !== null || response.trim().length === 0}
              onClick={() => act("answered")}
            >
              {busy === "answered" ? "Sending…" : "Send answer"}
            </button>
            <button
              className="btn btn-deny"
              disabled={busy !== null}
              onClick={() => act("denied")}
            >
              Dismiss
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------- tasks --------------------------------- */

const TASK_ICON: Record<TaskStatus, string> = {
  todo: "",
  in_progress: "",
  blocked: "!",
  done: "",
  verified: "",
  cancelled: "–",
};

function TaskRow({
  task,
  onVerify,
}: {
  task: Task;
  onVerify: (taskId: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function verify() {
    setBusy(true);
    setError("");
    try {
      await onVerify(task.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={`task task-${task.status}`} title={`Task id: ${task.id}`}>
      <span className="task-marker" aria-hidden="true">
        {task.status === "verified" ? "✓" : TASK_ICON[task.status]}
      </span>
      <div className="task-body">
        <div className="task-head">
          <span className="task-title">{task.title}</span>
          <StatusPill status={task.status} />
          <span className="task-weight" title="Relative effort weight">
            w{task.weight}
          </span>
          {task.estimate && <span className="task-est">~{task.estimate}</span>}
        </div>
        {task.description && <p className="task-desc">{task.description}</p>}
        {task.acceptance.length > 0 && task.status !== "verified" && (
          <ul className="acceptance">
            {task.acceptance.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        )}
        {task.status === "verified" && task.acceptance.length > 0 && (
          <details className="acceptance-details">
            <summary>Acceptance criteria</summary>
            <ul className="acceptance">
              {task.acceptance.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </details>
        )}
        {task.note && (task.status === "blocked" || task.status === "done" || task.status === "verified") && (
          <p className={`task-note ${task.status === "blocked" ? "note-blocked" : ""}`}>
            {task.status === "blocked" ? "Blocker: " : task.status === "done" ? "Agent summary: " : "Note: "}
            {task.note}
          </p>
        )}
        {task.evidence.length > 0 && (
          <div className="evidence">
            {task.evidence.map((e, i) => (
              <span className="evidence-item" key={i} title={e.note ?? ""}>
                <span className="evidence-type">{e.type}</span>
                <code>{e.ref}</code>
              </span>
            ))}
          </div>
        )}
        {error && <p className="form-error">{error}</p>}
        {task.status === "done" && (
          <div className="task-actions">
            <button className="btn btn-verify btn-sm" disabled={busy} onClick={verify}>
              {busy ? "Verifying…" : "✓ Mark verified"}
            </button>
            <span className="task-hint">Agent claimed this is done. Verify the evidence to count it as verified.</span>
          </div>
        )}
      </div>
    </li>
  );
}

export function GoalCard({
  goal,
  tasks,
  onVerify,
}: {
  goal?: GoalWithProgress;
  tasks: Task[];
  onVerify: (taskId: string) => Promise<void>;
}) {
  const totalWeight = tasks
    .filter((t) => t.status !== "cancelled")
    .reduce((sum, t) => sum + t.weight, 0);
  const completedWeight = tasks
    .filter((t) => t.status === "done" || t.status === "verified")
    .reduce((sum, t) => sum + t.weight, 0);
  const verifiedWeight = tasks
    .filter((t) => t.status === "verified")
    .reduce((sum, t) => sum + t.weight, 0);
  const percent = totalWeight > 0 ? Math.round((completedWeight / totalWeight) * 1000) / 10 : 0;
  const verifiedPercent =
    totalWeight > 0 ? Math.round((verifiedWeight / totalWeight) * 1000) / 10 : 0;

  return (
    <section className="goal card">
      <header className="goal-head">
        <div className="goal-titles">
          <h3>{goal?.title ?? "Other tasks"}</h3>
          {goal?.description && <p>{goal.description}</p>}
        </div>
        <div className="goal-pct">
          <strong style={{ color: progressTone(percent) }}>{formatPct(percent)}%</strong>
          <span>
            {tasks.filter((t) => t.status === "done" || t.status === "verified").length}/{tasks.length} tasks
          </span>
        </div>
      </header>
      <ProgressBar percent={percent} verifiedPercent={verifiedPercent} height={6} />
      <ul className="task-list">
        {tasks.map((t) => (
          <TaskRow key={t.id} task={t} onVerify={onVerify} />
        ))}
      </ul>
    </section>
  );
}

/* --------------------------------- activity ------------------------------- */

const EVENT_LABEL: Record<string, string> = {
  project_created: "Project",
  plan_submitted: "Plan",
  task_added: "Task added",
  task_started: "Started",
  task_completed: "Completed",
  task_verified: "Verified",
  task_blocked: "Blocked",
  task_reopened: "Reopened",
  update: "Update",
  decision_requested: "Asked you",
  decision_resolved: "You answered",
};

function eventTone(type: string): string {
  if (type === "task_verified" || type === "decision_resolved") return "green";
  if (type === "task_blocked" || type === "decision_requested") return "amber";
  if (type === "task_completed" || type === "plan_submitted") return "sky";
  if (type === "task_reopened") return "violet";
  return "muted";
}

export function ActivityFeed({ events }: { events: ActivityEvent[] }) {
  const [limit, setLimit] = useState(25);
  const shown = events.slice(0, limit);
  return (
    <section className="activity card">
      <header className="activity-head">
        <h3>Activity</h3>
        <span className="muted-count">{events.length}</span>
      </header>
      {events.length === 0 ? (
        <p className="empty-note">No activity yet. Agent updates will appear here.</p>
      ) : (
        <ol className="timeline">
          {shown.map((e) => (
            <li key={e.id} className={`timeline-item tone-${eventTone(e.type)}`}>
              <span className="timeline-dot" />
              <div className="timeline-body">
                <div className="timeline-top">
                  <span className="timeline-type">{EVENT_LABEL[e.type] ?? e.type}</span>
                  <time>{timeAgo(e.createdAt)}</time>
                </div>
                <p>{e.message}</p>
                <span className={`actor actor-${e.actor}`}>{e.actor}</span>
              </div>
            </li>
          ))}
        </ol>
      )}
      {events.length > shown.length && (
        <button className="btn btn-ghost btn-sm activity-more" onClick={() => setLimit((n) => n + 25)}>
          Show older
        </button>
      )}
    </section>
  );
}

/* ------------------------------- connect modal ---------------------------- */

const AGENT_PROMPT = (slug: string) =>
  `You are working on project "${slug}" tracked in Command Center (MCP server "command-center"). ` +
  `At the start of this session call the get_project tool. If the project is in "planning" status, ` +
  `inspect the codebase and call submit_plan with concrete goals and tasks (each with acceptance criteria, ` +
  `a weight from 1 to 5, and a rough estimate). Then follow nextStep exactly: call start_task before working, ` +
  `complete_task with real evidence (commit, test result, file path) only when acceptance criteria are met, ` +
  `block_task when stuck, and request_permission when you need my approval. Never report percentages yourself.`;

export function ConnectModal({
  token,
  projectSlug,
  onClose,
}: {
  token: string;
  projectSlug: string | null;
  onClose: () => void;
}) {
  const mcpUrl = `${API_BASE}/mcp`;
  const slug = projectSlug ?? "<your-project>";
  const opencodeConfig = JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      mcp: {
        "command-center": {
          type: "remote",
          url: mcpUrl,
          headers: { Authorization: `Bearer ${token}` },
          enabled: true,
        },
      },
    },
    null,
    2,
  );

  return (
    <Modal
      title="Connect an agent"
      subtitle="Give your coding agent the MCP endpoint and token. Any harness that supports remote MCP works."
      onClose={onClose}
      wide
    >
      <div className="connect-grid">
        <CopyBlock label="MCP endpoint (Streamable HTTP)" value={mcpUrl} />
        <CopyBlock label="Authorization header" value={`Authorization: Bearer ${token}`} />
        <CopyBlock label="Task prompt — paste into the agent chat or AGENTS.md" value={AGENT_PROMPT(slug)} />
        <CopyBlock label="Claude Code (one command)" value={`claude mcp add --transport http command-center ${mcpUrl} --header "Authorization: Bearer ${token}"`} />
        <CopyBlock label="OpenCode — add to opencode.json" value={opencodeConfig} />
        <div className="connect-note">
          <strong>No remote MCP support?</strong> Build the stdio bridge with <code>npm run build:bridge</code> in
          the repo, then register <code>node dist/bridge.mjs</code> as a local MCP server with{" "}
          <code>CC_URL={API_BASE}</code> and <code>CC_TOKEN</code> in its environment. The same tools are
          exposed.
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------ new project modal ------------------------- */

export function NewProjectModal({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (input: { name: string; slug?: string; brief: string }) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onCreate({ name: name.trim(), slug: slug.trim() || undefined, brief: brief.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="New project"
      subtitle="Describe the product. Progress stays at 0% until an agent submits a plan and completes tasks."
      onClose={onClose}
    >
      <form className="form" onSubmit={submit}>
        <label>
          <span>Project name</span>
          <input
            className="input"
            autoFocus
            required
            maxLength={120}
            placeholder="e.g. TaskFlow — team task manager"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          <span>
            Slug <em>optional — generated from the name</em>
          </span>
          <input
            className="input"
            maxLength={40}
            placeholder="taskflow"
            pattern="[a-z0-9][a-z0-9-]*"
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
          />
        </label>
        <label>
          <span>Brief for the agents</span>
          <textarea
            className="input"
            rows={5}
            maxLength={8000}
            placeholder="What are we building? Who is it for? Must-have features, constraints, stack, definition of done…"
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
          />
        </label>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || name.trim().length === 0}>
            {busy ? "Creating…" : "Create project"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* -------------------------------- project view ---------------------------- */

export function ProjectView({
  detail,
  syncedAt,
  apiIssue,
  onVerify,
  onResolve,
  onConnect,
}: {
  detail: ProjectDetail;
  syncedAt: Date | null;
  apiIssue: string | null;
  onVerify: (taskId: string) => Promise<void>;
  onResolve: (
    id: string,
    status: "approved" | "denied" | "answered",
    response: string,
  ) => Promise<void>;
  onConnect: () => void;
}) {
  const { project, progress, goals, tasks, pendingDecisions, events } = detail;
  const ungrouped = tasks.filter((t) => !t.goalId);
  const verifiedPct = progress.verifiedPercent;
  const claimedPct = Math.max(0, progress.percent - verifiedPct);
  const noPlan = progress.totalTasks === 0;

  return (
    <>
      <header className="topbar">
        <div className="title-row">
          <h1>{project.name}</h1>
          <StatusPill status={project.status} />
        </div>
        <div className="topbar-meta">
          <code>/{project.slug}</code>
          <span className="dot-sep">·</span>
          <span>{syncedAt ? `synced ${timeAgo(syncedAt.toISOString())}` : "syncing…"}</span>
          {apiIssue && <span className="api-issue">⚠ {apiIssue}</span>}
          <button className="btn btn-ghost btn-sm topbar-btn" onClick={onConnect}>
            Agent setup
          </button>
        </div>
        {project.brief && <p className="brief">{project.brief}</p>}
      </header>

      {pendingDecisions.length > 0 && (
        <DecisionsPanel decisions={pendingDecisions} onResolve={onResolve} />
      )}

      {project.status === "planning" && (
        <section className="callout card">
          <div className="callout-icon">◇</div>
          <div>
            <h3>Waiting for a plan</h3>
            <p>
              Connect an agent to the MCP endpoint. It reads this brief, submits goals and tasks, and the
              platform starts computing progress from there.
            </p>
          </div>
          <button className="btn btn-primary" onClick={onConnect}>
            Connect agent
          </button>
        </section>
      )}

      <section className="hero card">
        <div className="ring-wrap">
          <Ring percent={progress.percent} verifiedPercent={progress.verifiedPercent} />
          <div className="ring-center">
            <span className="ring-num">
              {formatPct(progress.percent)}
              <i>%</i>
            </span>
            <span className="ring-cap">complete</span>
          </div>
        </div>
        <div className="hero-body">
          <div className="hero-kicker">PLATFORM-COMPUTED PROGRESS</div>
          <p className="next-step">{detail.nextStep}</p>
          <div className="stat-grid">
            <Stat
              label="Tasks done"
              value={noPlan ? "—" : `${progress.counts.done + progress.counts.verified}/${progress.totalTasks}`}
              hint={noPlan ? "no plan yet" : `${progress.remaining} remaining`}
              tone="sky"
            />
            <Stat
              label="Verified"
              value={noPlan ? "—" : `${formatPct(verifiedPct)}%`}
              hint={noPlan ? "nothing to verify" : "evidence checked"}
              tone="green"
            />
            <Stat
              label="In progress"
              value={noPlan ? "—" : String(progress.counts.in_progress)}
              hint={noPlan ? "waiting for agent" : `${progress.counts.todo} to do`}
              tone="sky"
            />
            <Stat
              label="Blocked"
              value={noPlan ? "—" : String(progress.counts.blocked)}
              hint={noPlan ? "waiting for agent" : progress.counts.blocked ? "needs attention" : "nothing blocked"}
              tone={!noPlan && progress.counts.blocked ? "amber" : "muted"}
            />
          </div>
          {progress.totalTasks > 0 && (
            <div className="workload">
              <div className="workload-head">
                <span>Weighted workload</span>
                <span>
                  {progress.completedWeight} / {progress.totalWeight} pts
                </span>
              </div>
              <ProgressBar percent={progress.percent} verifiedPercent={progress.verifiedPercent} height={10} />
              <div className="legend">
                <span>
                  <i className="sw sw-verified" /> Verified {formatPct(verifiedPct)}%
                </span>
                <span>
                  <i className="sw sw-claimed" /> Claimed {formatPct(claimedPct)}%
                </span>
                <span>
                  <i className="sw sw-track" /> Remaining {formatPct(Math.max(0, 100 - progress.percent))}%
                </span>
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="content-grid">
        <div className="col-main">
          {goals.map((g) => (
            <GoalCard
              key={g.id}
              goal={g}
              tasks={tasks.filter((t) => t.goalId === g.id)}
              onVerify={onVerify}
            />
          ))}
          {ungrouped.length > 0 && <GoalCard tasks={ungrouped} onVerify={onVerify} />}
          {tasks.length === 0 && (
            <section className="card empty-card">
              <p>No tasks yet. They appear here as soon as an agent submits a plan.</p>
            </section>
          )}
        </div>
        <aside className="col-side">
          <ActivityFeed events={events} />
        </aside>
      </div>
    </>
  );
}
