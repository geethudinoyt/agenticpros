import { useState } from "react";
import { IconShield } from "../icons";
import type { GoalWithProgress, Task, TaskStatus } from "../types";

interface Column {
  key: TaskStatus;
  label: string;
  tone: string;
}

/** Kanban-style board of tasks grouped by status — read-mostly, with Mark verified on claimed cards. */
export function TaskBoard({
  tasks,
  goals,
  onVerify,
  onlyStatus = null,
}: {
  tasks: Task[];
  goals: GoalWithProgress[];
  onVerify: (taskId: string) => Promise<void>;
  onlyStatus?: TaskStatus | null;
}) {
  const goalTitle = new Map(goals.map((g) => [g.id, g.title]));
  const hasCancelled = tasks.some((t) => t.status === "cancelled");
  const allColumns: Column[] = [
    { key: "todo", label: "To do", tone: "todo" },
    { key: "in_progress", label: "In progress", tone: "progress" },
    { key: "blocked", label: "Blocked", tone: "blocked" },
    { key: "done", label: "Claimed", tone: "done" },
    { key: "verified", label: "Verified", tone: "verified" },
    ...(hasCancelled ? [{ key: "cancelled" as TaskStatus, label: "Cancelled", tone: "cancelled" }] : []),
  ];
  const columns = onlyStatus ? allColumns.filter((c) => c.key === onlyStatus) : allColumns;
  const groups = new Map<TaskStatus, Task[]>(columns.map((c) => [c.key, []]));
  for (const t of tasks) groups.get(t.status)?.push(t);

  return (
    <div className="task-board" aria-label="Task board">
      {columns.map((col) => {
        const items = groups.get(col.key) ?? [];
        return (
          <section className={`kb-col kb-col-${col.tone}`} key={col.key} aria-label={col.label}>
            <header className="kb-head">
              <span className="kb-dot" />
              <span className="kb-title">{col.label}</span>
              <span className="kb-count">{items.length}</span>
            </header>
            <div className="kb-items">
              {items.length === 0 && <div className="kb-empty">—</div>}
              {items.map((t) => (
                <BoardCard
                  key={t.id}
                  task={t}
                  goalTitle={t.goalId ? (goalTitle.get(t.goalId) ?? null) : null}
                  onVerify={onVerify}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function BoardCard({
  task,
  goalTitle,
  onVerify,
}: {
  task: Task;
  goalTitle: string | null;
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
    <article className={`kb-card kb-card-${task.status}`} title={`Task id: ${task.id}`}>
      <h4>{task.title}</h4>
      {goalTitle && <span className="kb-goal">{goalTitle}</span>}
      <div className="kb-meta">
        <span className="kb-chip">w{task.weight}</span>
        {task.evidence.length > 0 && <span className="kb-chip">{task.evidence.length} evidence</span>}
        {task.dependsOn.length > 0 && <span className="kb-chip kb-chip-deps">needs {task.dependsOn.length}</span>}
        {task.owner && (
          <span className="kb-chip kb-chip-owner" title={task.owner}>
            {task.owner}
          </span>
        )}
      </div>
      {task.note && (task.status === "blocked" || task.status === "done") && (
        <p className="kb-note">{task.note}</p>
      )}
      {error && <p className="form-error">{error}</p>}
      {task.status === "done" && (
        <button type="button" className="btn btn-verify btn-sm kb-btn" disabled={busy} onClick={() => void verify()}>
          <IconShield size={12} /> {busy ? "Verifying…" : "Mark verified"}
        </button>
      )}
    </article>
  );
}
