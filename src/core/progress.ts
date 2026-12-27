import type { Progress, ProgressCounts, Task, TaskStatus } from "./types.ts";

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function safeWeight(w: number): number {
  return Number.isFinite(w) && w > 0 ? w : 1;
}

export function emptyCounts(): ProgressCounts {
  return { todo: 0, in_progress: 0, blocked: 0, done: 0, verified: 0, cancelled: 0 };
}

export function countStatuses(tasks: Task[]): ProgressCounts {
  const counts = emptyCounts();
  for (const t of tasks) {
    if (t.status in counts) counts[t.status as TaskStatus] += 1;
  }
  return counts;
}

/**
 * Progress is computed by the platform from task states and weights.
 * Agents never submit a percentage; they only move tasks between states.
 * `percent` counts claimed-done work, `verifiedPercent` counts verified work.
 */
export function computeProgress(tasks: Task[]): Progress {
  const counts = countStatuses(tasks);
  let totalWeight = 0;
  let completedWeight = 0;
  let verifiedWeight = 0;
  let totalTasks = 0;
  let remaining = 0;

  for (const t of tasks) {
    if (t.status === "cancelled") continue;
    const w = safeWeight(t.weight);
    totalTasks += 1;
    totalWeight += w;
    if (t.status === "done" || t.status === "verified") completedWeight += w;
    if (t.status === "verified") verifiedWeight += w;
    if (t.status !== "done" && t.status !== "verified") remaining += 1;
  }

  const percent = totalWeight > 0 ? round1((completedWeight / totalWeight) * 100) : 0;
  const verifiedPercent =
    totalWeight > 0 ? round1((verifiedWeight / totalWeight) * 100) : 0;

  return {
    percent: Math.min(100, Math.max(0, percent)),
    verifiedPercent: Math.min(100, Math.max(0, verifiedPercent)),
    totalWeight: round1(totalWeight),
    completedWeight: round1(completedWeight),
    verifiedWeight: round1(verifiedWeight),
    totalTasks,
    remaining,
    counts,
    complete: totalTasks > 0 && remaining === 0,
  };
}

/** Project status is derived from its tasks; never accepted as free text from an agent. */
export function deriveProjectStatus(
  tasks: Task[],
): "planning" | "active" | "complete" {
  const p = computeProgress(tasks);
  if (p.totalTasks === 0) return "planning";
  return p.complete ? "complete" : "active";
}
