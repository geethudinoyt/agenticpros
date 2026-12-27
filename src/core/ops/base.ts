import { generateToken, hashToken } from "../auth.ts";
import type { Progress, Project, Task } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";

export class OpsError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "OpsError";
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

export function zodMessage(err: unknown): string {
  if (err && typeof err === "object" && "issues" in err) {
    const issues = (err as { issues: Array<{ path: Array<string | number>; message: string }> })
      .issues;
    return issues
      .slice(0, 8)
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
  }
  return err instanceof Error ? err.message : String(err);
}

export async function createWorkspace(store: SqlStore, name: string): Promise<{
  workspaceId: string;
  token: string;
  name: string;
}> {
  const clean = name.trim();
  if (!clean || clean.length > 80) throw new OpsError(400, "Workspace name is required.");
  const workspaceId = uid("ws");
  const createdAt = nowIso();
  await store.createWorkspace({ id: workspaceId, name: clean, createdAt });
  const token = generateToken();
  await store.createApiKey({
    id: uid("key"),
    workspaceId,
    name: "default",
    tokenHash: await hashToken(token),
    createdAt,
  });
  return { workspaceId, token, name: clean };
}

export function isFinishedStatus(status: Task["status"]): boolean {
  return status === "done" || status === "verified" || status === "cancelled";
}

/** Unfinished tasks this task depends on. */

export function unmetDependencies(task: Task, tasks: Task[]): Task[] {
  if (task.dependsOn.length === 0) return [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return task.dependsOn
    .map((id) => byId.get(id))
    .filter((t): t is Task => Boolean(t) && !isFinishedStatus(t!.status));
}

export function nextStepFor(project: Project, progress: Progress, pending: number): string {
  if (project.status === "planning") {
    return "No plan yet: understand the brief and the codebase, then call submit_plan.";
  }
  if (pending > 0) {
    return `${pending} decision(s) wait for the user. Call check_decision, or keep working on tasks that are not blocked.`;
  }
  if (project.status === "complete") {
    return "All tasks are claimed complete. Nothing remains unless verification reopens a task.";
  }
  return "Pick the first todo task in nextActions, call start_task, do the work, then complete_task with concrete evidence.";
}

export async function authenticateToken(
  store: SqlStore,
  token: string | undefined,
): Promise<{ workspaceId: string } | null> {
  if (!token) return null;
  const hash = await hashToken(token);
  const workspace = await store.findWorkspaceByTokenHash(hash);
  return workspace ? { workspaceId: workspace.id } : null;
}

export const DAY_MS = 86_400_000;

export function clampDays(raw: number | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 14;
  return Math.min(90, Math.max(1, Math.floor(n)));
}

export function roundPct(completed: number, total: number): number {
  return total > 0 ? Math.round((completed / total) * 1000) / 10 : 0;
}

/** Record the current computed progress so charts can show a real trend. */
