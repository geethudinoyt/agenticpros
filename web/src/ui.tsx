import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Ring } from "./charts";
import { IconAlert, IconCheck, IconCopy, IconShield, IconX } from "./icons";
import type {
  Decision,
  GoalWithProgress,
  Project,
  ProjectRef,
  Task,
  TaskStatus,
} from "./types";
import { copyText, formatPct, timeAgo } from "./utils";

/* ---------------------------------- badges -------------------------------- */

const STATUS_LABEL: Record<string, string> = {
  planning: "Planning",
  active: "Active",
  complete: "Complete",
  todo: "To do",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Claimed",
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

export function DecisionKindLabel({ kind }: { kind: Decision["kind"] }) {
  return (
    <span className={`kind kind-${kind}`}>
      {kind === "permission" ? "Permission" : kind === "question" ? "Question" : "Decision"}
    </span>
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
      <div className={`modal ${wide ? "modal-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <header className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IconX size={15} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

/* --------------------------------- copy block ----------------------------- */

export function CopyBlock({
  value,
  label,
  hint,
}: {
  value: string;
  label?: string;
  hint?: string;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    const ok = await copyText(value);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } else {
      setCopied(false);
    }
  }
  return (
    <div className="copy-block">
      {label && (
        <div className="copy-head">
          <span className="copy-label">{label}</span>
          {hint && <span className="copy-hint">{hint}</span>}
          <button className="btn btn-ghost btn-sm copy-btn" onClick={copy} type="button">
            {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}
      <div className={`copy-frame ${!label ? "copy-frame-float" : ""}`}>
        {!label && (
          <button className="btn btn-ghost btn-sm copy-btn copy-btn-float" onClick={copy} type="button">
            {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
            {copied ? "Copied" : "Copy"}
          </button>
        )}
        <code>{value}</code>
      </div>
    </div>
  );
}

/* --------------------------------- decisions ------------------------------ */

export function DecisionCard({
  decision,
  project,
  onResolve,
  onOpenProject,
}: {
  decision: Decision | (Decision & { project?: ProjectRef });
  project?: ProjectRef;
  onResolve: (
    id: string,
    status: "approved" | "denied" | "answered",
    response: string,
  ) => Promise<void>;
  onOpenProject?: (slug: string) => void;
}) {
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const ref = project ?? (decision as Decision & { project?: ProjectRef }).project;

  async function act(status: "approved" | "denied" | "answered") {
    setBusy(status);
    setError("");
    try {
      await onResolve(decision.id, status, response.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  }

  const permission = decision.kind === "permission";

  return (
    <div className={`decision decision-${decision.kind}`}>
      <div className="decision-top">
        <div className="decision-tags">
          <DecisionKindLabel kind={decision.kind} />
          {ref && (
            <button
              className="decision-project"
              type="button"
              onClick={() => onOpenProject?.(ref.slug)}
              disabled={!onOpenProject}
              title={onOpenProject ? `Open ${ref.name}` : ref.name}
            >
              {ref.name}
            </button>
          )}
        </div>
        <time title={new Date(decision.createdAt).toLocaleString()}>
          {timeAgo(decision.createdAt)}
        </time>
      </div>
      <p className="decision-prompt">{decision.prompt}</p>
      <textarea
        className="input"
        rows={2}
        placeholder={permission ? "Optional note or condition for the agent…" : "Type your answer for the agent…"}
        value={response}
        onChange={(e) => setResponse(e.target.value)}
        disabled={busy !== null}
        aria-label="Response to agent"
      />
      {error && <p className="form-error">{error}</p>}
      <div className="decision-actions">
        {permission ? (
          <>
            <button className="btn btn-approve" disabled={busy !== null} onClick={() => act("approved")}>
              <IconCheck size={14} />
              {busy === "approved" ? "Approving…" : "Approve"}
            </button>
            <button className="btn btn-deny" disabled={busy !== null} onClick={() => act("denied")}>
              <IconX size={13} />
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
            <button className="btn btn-deny" disabled={busy !== null} onClick={() => act("denied")}>
              {busy === "denied" ? "Dismissing…" : "Dismiss"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------- tasks --------------------------------- */

const TASK_MARKER: Record<TaskStatus, ReactNode> = {
  todo: null,
  in_progress: null,
  blocked: "!",
  done: null,
  verified: <IconCheck size={11} />,
  cancelled: "–",
};

function TaskRow({
  task,
  onVerify,
  onCancel,
}: {
  task: Task;
  onVerify: (taskId: string) => Promise<void>;
  onCancel?: (taskId: string) => Promise<void>;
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

  async function cancel() {
    if (!onCancel) return;
    if (!window.confirm(`Cancel "${task.title}"? Cancelled tasks are excluded from progress.`)) return;
    setBusy(true);
    setError("");
    try {
      await onCancel(task.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={`task task-${task.status}`} title={`Task id: ${task.id}`}>
      <span className="task-marker" aria-hidden="true">
        {TASK_MARKER[task.status]}
      </span>
      <div className="task-body">
        <div className="task-head">
          <span className="task-title">{task.title}</span>
          <StatusPill status={task.status} />
          {task.owner && (
            <span className="meta-chip" title="Agent / session working on this task">
              {task.owner}
            </span>
          )}
          <span className="meta-chip" title="Relative effort weight (used in progress math)">
            w{task.weight}
          </span>
          {task.estimate && (
            <span className="meta-chip" title="Agent's rough estimate — not used in progress math">
              ~{task.estimate}
            </span>
          )}
          {task.dependsOn.length > 0 && (
            <span
              className="meta-chip meta-chip-deps"
              title={`Waiting on ${task.dependsOn.length} prerequisite task(s) first`}
            >
              needs {task.dependsOn.length} first
            </span>
          )}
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
        {(task.status === "todo" || task.status === "in_progress" || task.status === "blocked") &&
          onCancel && (
            <div className="task-actions">
              <button
                type="button"
                className="btn btn-danger-ghost btn-sm"
                disabled={busy}
                onClick={() => void cancel()}
              >
                Cancel task
              </button>
            </div>
          )}
        {task.status === "done" && (
          <div className="task-actions">
            <button className="btn btn-verify btn-sm" disabled={busy} onClick={verify}>
              <IconShield size={13} />
              {busy ? "Verifying…" : "Mark verified"}
            </button>
            <span className="task-hint">
              Agent claims this is done — check the evidence before verifying.
            </span>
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
  onCancel,
}: {
  goal?: GoalWithProgress;
  tasks: Task[];
  onVerify: (taskId: string) => Promise<void>;
  onCancel?: (taskId: string) => Promise<void>;
}) {
  const active = tasks.filter((t) => t.status !== "cancelled");
  const totalWeight = active.reduce((sum, t) => sum + t.weight, 0);
  const completedWeight = active
    .filter((t) => t.status === "done" || t.status === "verified")
    .reduce((sum, t) => sum + t.weight, 0);
  const verifiedWeight = active
    .filter((t) => t.status === "verified")
    .reduce((sum, t) => sum + t.weight, 0);
  const percent = totalWeight > 0 ? Math.round((completedWeight / totalWeight) * 1000) / 10 : 0;
  const verifiedPercent = totalWeight > 0 ? Math.round((verifiedWeight / totalWeight) * 1000) / 10 : 0;
  const doneCount = active.filter((t) => t.status === "done" || t.status === "verified").length;

  return (
    <section className="card goal">
      <header className="goal-head">
        <div className="goal-titles">
          <h3>
            {goal?.title ?? "Other tasks"}
            {goal && (
              <span className="goal-badges">
                {goal.priority === "high" && <span className="goal-badge high">High priority</span>}
                {goal.priority === "low" && <span className="goal-badge low">Low priority</span>}
                {goal.targetDate && <span className="goal-badge date">Target {goal.targetDate}</span>}
                {goal.source === "user" && <span className="goal-badge user">Added by you</span>}
              </span>
            )}
          </h3>
          {goal?.description && <p>{goal.description}</p>}
        </div>
        <div className="goal-side">
          <Ring percent={percent} verifiedPercent={verifiedPercent} size={46} stroke={5} />
          <div className="goal-pct">
            <strong>{formatPct(percent)}%</strong>
            <span>
              {doneCount}/{active.length} tasks · {formatPct(verifiedPercent)}% verified
            </span>
          </div>
        </div>
      </header>
      <div className="goal-bar">
        <span className="bar-claimed" style={{ width: `${Math.max(0, percent - verifiedPercent)}%` }} />
        <span className="bar-verified" style={{ width: `${verifiedPercent}%` }} />
      </div>
      <ul className="task-list">
        {tasks.map((t) => (
          <TaskRow key={t.id} task={t} onVerify={onVerify} onCancel={onCancel} />
        ))}
      </ul>
    </section>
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
      subtitle="Write the brief your agents will read. Progress stays at 0% until an agent submits a plan and completes work."
      onClose={onClose}
    >
      <form className="form" onSubmit={submit}>
        <label className="field">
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
        <label className="field">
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
        <label className="field">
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

/* --------------------------------- states --------------------------------- */

export function EmptyNote({
  icon,
  title,
  text,
  children,
}: {
  icon?: ReactNode;
  title: string;
  text?: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-note">
      {icon && <span className="empty-ico">{icon}</span>}
      <strong>{title}</strong>
      {text && <p>{text}</p>}
      {children}
    </div>
  );
}

export function Notice({
  tone = "amber",
  children,
}: {
  tone?: "amber" | "red" | "neutral";
  children: ReactNode;
}) {
  return (
    <div className={`notice notice-${tone}`}>
      <IconAlert size={15} />
      <div>{children}</div>
    </div>
  );
}

/* ------------------------------ edit project modal ------------------------ */

export function EditProjectModal({
  project,
  onClose,
  onSave,
  onDelete,
}: {
  project: Project;
  onClose: () => void;
  onSave: (input: { name: string; brief: string; repoPath: string }) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [name, setName] = useState(project.name);
  const [brief, setBrief] = useState(project.brief);
  const [repoPath, setRepoPath] = useState(project.repoPath ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave({ name: name.trim(), brief: brief.trim(), repoPath: repoPath.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  async function remove() {
    if (
      !window.confirm(
        `Delete project "${project.name}" and all its tasks, events, sessions and history? This cannot be undone.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onDelete();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Edit project"
      subtitle={`/${project.slug} — update what agents read, point it at a local repository, or delete it.`}
      onClose={onClose}
    >
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Project name</span>
          <input
            className="input"
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Brief for the agents</span>
          <textarea
            className="input"
            rows={6}
            maxLength={8000}
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
          />
        </label>
        <label className="field">
          <span>
            Repository path on this machine <em>optional — enables evidence checks on verify</em>
          </span>
          <input
            className="input mono-input"
            maxLength={500}
            placeholder="C:\\code\\my-app  or  /Users/you/code/my-app"
            value={repoPath}
            onChange={(e) => setRepoPath(e.target.value)}
          />
        </label>
        <p className="field-hint">
          When set, “Mark verified” checks commit evidence with git and file evidence against this
          folder before accepting it. The engine never runs commands from evidence.
        </p>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions form-actions-split">
          <button
            type="button"
            className="btn btn-danger-ghost"
            disabled={busy}
            onClick={() => void remove()}
          >
            Delete project
          </button>
          <span className="form-actions-right">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || name.trim().length === 0}>
              {busy ? "Saving…" : "Save changes"}
            </button>
          </span>
        </div>
      </form>
    </Modal>
  );
}
