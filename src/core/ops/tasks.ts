import { computeProgress } from "../progress.ts";
import { completeTaskSchema, newTaskSchema, planSchema } from "../schemas.ts";
import type { Event, Goal, Progress, Project, Task } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { OpsError, zodMessage, nowIso, uid, nextStepFor, unmetDependencies } from "./base.ts";
import { recordSnapshot } from "./history.ts";
import { type ProjectDetail, resolveProject, refreshStatus, event, getProjectDetail } from "./projects.ts";

export async function submitPlan(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  rawPlan: unknown,
): Promise<ProjectDetail> {
  const project = await resolveProject(store, workspaceId, slug);

  let plan: ReturnType<typeof planSchema.parse>;
  try {
    plan = planSchema.parse(rawPlan);
  } catch (err) {
    throw new OpsError(400, `Invalid plan: ${zodMessage(err)}`);
  }

  const existing = await store.listTasks(project.id);
  const started = existing.filter((t) => t.status !== "todo" && t.status !== "cancelled");
  if (started.length > 0) {
    throw new OpsError(
      409,
      "The plan is locked because work has already started. Use add_task for new work; do not resubmit the whole plan.",
    );
  }

  const now = nowIso();
  // Goals added directly by the user (dashboard/phone/team goal composer) survive submit_plan.
  // A plan goal with the same title reuses that user goal instead of duplicating it.
  const existingGoals = await store.listGoals(project.id);
  const userGoals = existingGoals.filter((g) => g.source === "user");
  const goals: Goal[] = userGoals.map((g, i) => ({ ...g, position: i }));
  let nextGoalPosition = goals.length;
  const keyToGoalId = new Map<string, string>();
  const usedUserGoalIds = new Set<string>();
  for (const g of plan.goals) {
    const key = g.key.trim().toLowerCase();
    if (keyToGoalId.has(key)) {
      throw new OpsError(400, `Invalid plan: duplicate goal key "${g.key}".`);
    }
    const match = goals.find(
      (x) =>
        x.source === "user" &&
        !usedUserGoalIds.has(x.id) &&
        x.title.trim().toLowerCase() === g.title.trim().toLowerCase(),
    );
    if (match) {
      usedUserGoalIds.add(match.id);
      if (!match.description && g.description.trim()) match.description = g.description.trim();
      keyToGoalId.set(key, match.id);
      continue;
    }
    const id = uid("goal");
    keyToGoalId.set(key, id);
    goals.push({
      id,
      projectId: project.id,
      title: g.title.trim(),
      description: g.description.trim(),
      weight: 1,
      position: nextGoalPosition++,
      source: "plan",
      priority: "normal",
      targetDate: "",
      createdAt: now,
    });
  }

  const taskIds = plan.tasks.map(() => uid("task"));
  const taskKeyToIndex = new Map<string, number>();
  plan.tasks.forEach((t, i) => {
    const key = t.key?.trim().toLowerCase();
    if (key) {
      if (taskKeyToIndex.has(key)) {
        throw new OpsError(400, `Invalid plan: duplicate task key "${t.key}".`);
      }
      taskKeyToIndex.set(key, i);
    }
  });
  const depIndexes: number[][] = plan.tasks.map((t, i) => {
    const deps: number[] = [];
    for (const raw of t.dependsOn) {
      const key = raw.trim().toLowerCase();
      const depIndex = taskKeyToIndex.get(key);
      if (depIndex === undefined) {
        throw new OpsError(
          400,
          `Invalid plan: task "${t.title}" depends on unknown task key "${raw}". Every task referenced in dependsOn needs a "key".`,
        );
      }
      if (depIndex === i) throw new OpsError(400, `Invalid plan: task "${t.title}" cannot depend on itself.`);
      if (!deps.includes(depIndex)) deps.push(depIndex);
    }
    return deps;
  });
  // Reject dependency cycles (DFS colouring).
  const colour = new Array<number>(plan.tasks.length).fill(0);
  const visit = (i: number): void => {
    if (colour[i] === 1) throw new OpsError(400, "Invalid plan: task dependencies contain a cycle.");
    if (colour[i] === 2) return;
    colour[i] = 1;
    for (const j of depIndexes[i]) visit(j);
    colour[i] = 2;
  };
  for (let i = 0; i < plan.tasks.length; i += 1) visit(i);

  const tasks: Task[] = [];
  plan.tasks.forEach((t, i) => {
    let goalId: string | null = null;
    if (t.goal) {
      const goalKey = t.goal.trim().toLowerCase();
      goalId = keyToGoalId.get(goalKey) ?? null;
      if (!goalId) {
        throw new OpsError(
          400,
          `Invalid plan: task "${t.title}" references unknown goal "${t.goal}". Goal keys: ${[...keyToGoalId.keys()].join(", ")}.`,
        );
      }
    }
    tasks.push({
      id: taskIds[i],
      projectId: project.id,
      goalId,
      title: t.title.trim(),
      description: t.description.trim(),
      acceptance: t.acceptance.map((a) => a.trim()).filter(Boolean),
      dependsOn: depIndexes[i].map((j) => taskIds[j]),
      weight: t.weight,
      estimate: t.estimate.trim(),
      status: "todo",
      owner: "",
      evidence: [],
      note: "",
      position: i,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    });
  });

  await store.transaction(async () => {
    await store.replaceGoalsAndTasks(project.id, goals, tasks);
    await refreshStatus(store, { ...project, updatedAt: now });
    await event(store, project.id, {
      type: "plan_submitted",
      message: `Plan submitted: ${goals.length} goal(s), ${tasks.length} task(s)`,
      data: { goals: goals.length, tasks: tasks.length },
    });
    await recordSnapshot(store, project.id);
  });
  return getProjectDetail(store, workspaceId, project.slug);
}

export async function addTask(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  raw: unknown,
): Promise<{ task: Task; progress: Progress }> {
  const project = await resolveProject(store, workspaceId, slug);
  let input: ReturnType<typeof newTaskSchema.parse>;
  try {
    input = newTaskSchema.parse(raw);
  } catch (err) {
    throw new OpsError(400, `Invalid task: ${zodMessage(err)}`);
  }
  const [goals, tasks] = await Promise.all([
    store.listGoals(project.id),
    store.listTasks(project.id),
  ]);
  let goalId: string | null = null;
  if (input.goal) {
    const g = goals.find(
      (x) => x.id === input.goal || x.title.toLowerCase() === input.goal!.trim().toLowerCase(),
    );
    if (!g) {
      throw new OpsError(
        400,
        `Goal "${input.goal}" not found. Existing goals: ${goals.map((x) => `${x.id} (${x.title})`).join("; ") || "none"}`,
      );
    }
    goalId = g.id;
  }
  const now = nowIso();
  const task: Task = {
    id: uid("task"),
    projectId: project.id,
    goalId,
    title: input.title.trim(),
    description: input.description.trim(),
    acceptance: input.acceptance,
    dependsOn: [],
    weight: input.weight,
    estimate: input.estimate.trim(),
    status: "todo",
    owner: "",
    evidence: [],
    note: "",
    position: tasks.length,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
  await store.insertTask(task);
  await refreshStatus(store, project);
  await event(store, project.id, {
    taskId: task.id,
    type: "task_added",
    message: `Task added: "${task.title}"`,
  });
  await recordSnapshot(store, project.id);
  const all = await store.listTasks(project.id);
  return { task, progress: computeProgress(all) };
}

export async function requireTask(
  store: SqlStore,
  project: Project,
  taskId: string,
): Promise<Task> {
  const task = await store.getTask(project.id, taskId);
  if (!task) {
    throw new OpsError(
      404,
      `Task "${taskId}" not found in project "${project.slug}". Call get_project to list task ids.`,
    );
  }
  return task;
}

export async function taskResult(
  store: SqlStore,
  workspaceId: string,
  project: Project,
  taskId: string,
): Promise<{ task: Task; progress: Progress; projectStatus: Project["status"]; nextStep: string }> {
  const updated = await refreshStatus(store, project);
  const [tasks, decisions] = await Promise.all([
    store.listTasks(project.id),
    store.listDecisions(project.id),
  ]);
  const progress = computeProgress(tasks);
  const task = await requireTask(store, project, taskId);
  return {
    task,
    progress,
    projectStatus: updated.status,
    nextStep: nextStepFor(
      updated,
      progress,
      decisions.filter((d) => d.status === "pending").length,
    ),
  };
}

export async function startTask(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  taskId: string,
  owner?: string,
): Promise<{ task: Task; progress: Progress; projectStatus: Project["status"]; nextStep: string }> {
  const project = await resolveProject(store, workspaceId, slug);
  const task = await requireTask(store, project, taskId);
  if (task.status === "in_progress") {
    return { ...(await taskResult(store, workspaceId, project, taskId)) };
  }
  if (task.status !== "todo") {
    throw new OpsError(
      409,
      `Task "${task.title}" is ${task.status}; only todo tasks can be started. ${
        task.status === "blocked" ? "Resolve the blocker first." : ""
      }`,
    );
  }
  const allTasks = await store.listTasks(project.id);
  const blockers = unmetDependencies(task, allTasks);
  if (blockers.length > 0) {
    throw new OpsError(
      409,
      `Task "${task.title}" is waiting on ${blockers.map((b) => `"${b.title}" (${b.status})`).join(", ")}. Finish those tasks first.`,
    );
  }
  const now = nowIso();
  await store.transaction(async () => {
    await store.updateTask(task.id, {
      status: "in_progress",
      owner: owner?.trim() || task.owner || "agent",
      updatedAt: now,
    });
    await event(store, project.id, {
      taskId: task.id,
      type: "task_started",
      message: `Started: "${task.title}"`,
    });
  });
  return taskResult(store, workspaceId, project, taskId);
}

export async function completeTask(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  taskId: string,
  raw: unknown,
): Promise<{ task: Task; progress: Progress; projectStatus: Project["status"]; nextStep: string }> {
  const project = await resolveProject(store, workspaceId, slug);
  const task = await requireTask(store, project, taskId);
  let input: ReturnType<typeof completeTaskSchema.parse>;
  try {
    input = completeTaskSchema.parse(raw);
  } catch (err) {
    throw new OpsError(400, `Invalid completion: ${zodMessage(err)}`);
  }
  if (task.status === "verified") {
    throw new OpsError(409, `Task "${task.title}" is already verified.`);
  }
  if (task.status === "cancelled") {
    throw new OpsError(409, `Task "${task.title}" is cancelled; reopen it first.`);
  }
  const now = nowIso();
  const seen = new Set(task.evidence.map((e) => `${e.type}:${e.ref}`));
  const merged = [...task.evidence];
  for (const e of input.evidence) {
    const key = `${e.type}:${e.ref}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(e);
    }
  }
  await store.transaction(async () => {
    await store.updateTask(task.id, {
      status: "done",
      owner: task.owner || "agent",
      evidence: merged,
      note: input.summary.trim(),
      completedAt: now,
      updatedAt: now,
    });
    await event(store, project.id, {
      taskId: task.id,
      type: "task_completed",
      message: `Completed (claimed): "${task.title}"`,
      data: { summary: input.summary.trim(), evidence: input.evidence },
    });
    await recordSnapshot(store, project.id);
  });
  return taskResult(store, workspaceId, project, taskId);
}

export async function verifyTask(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  taskId: string,
  actor: Event["actor"] = "agent",
  note?: string,
): Promise<{ task: Task; progress: Progress; projectStatus: Project["status"]; nextStep: string }> {
  const project = await resolveProject(store, workspaceId, slug);
  const task = await requireTask(store, project, taskId);
  if (task.status !== "done") {
    throw new OpsError(
      409,
      `Task "${task.title}" is ${task.status}; only tasks claimed done (with evidence) can be verified.`,
    );
  }
  await store.transaction(async () => {
    await store.updateTask(task.id, {
      status: "verified",
      note: note?.trim() ? `${task.note}${task.note ? " | " : ""}Verified: ${note.trim()}` : task.note,
      updatedAt: nowIso(),
    });
    await event(store, project.id, {
      taskId: task.id,
      type: "task_verified",
      actor,
      message: `Verified: "${task.title}"`,
      data: note ? { note } : {},
    });
    await recordSnapshot(store, project.id);
  });
  return taskResult(store, workspaceId, project, taskId);
}

export async function blockTask(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  taskId: string,
  reason: string,
): Promise<{ task: Task; progress: Progress; projectStatus: Project["status"]; nextStep: string }> {
  const project = await resolveProject(store, workspaceId, slug);
  const task = await requireTask(store, project, taskId);
  const clean = (reason ?? "").trim();
  if (!clean) throw new OpsError(400, "A blocker reason is required.");
  if (task.status !== "todo" && task.status !== "in_progress" && task.status !== "blocked") {
    throw new OpsError(409, `Task "${task.title}" is ${task.status}; only open tasks can be blocked.`);
  }
  await store.updateTask(task.id, {
    status: "blocked",
    note: clean,
    updatedAt: nowIso(),
  });
  await event(store, project.id, {
    taskId: task.id,
    type: "task_blocked",
    message: `Blocked: "${task.title}" — ${clean}`,
  });
  return taskResult(store, workspaceId, project, taskId);
}

export async function reopenTask(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  taskId: string,
  reason?: string,
): Promise<{ task: Task; progress: Progress; projectStatus: Project["status"]; nextStep: string }> {
  const project = await resolveProject(store, workspaceId, slug);
  const task = await requireTask(store, project, taskId);
  if (task.status === "todo") {
    return taskResult(store, workspaceId, project, taskId);
  }
  if (task.status === "cancelled") {
    throw new OpsError(409, `Task "${task.title}" is cancelled; it cannot be reopened.`);
  }
  const wasCompleted = task.status === "done" || task.status === "verified";
  const now = nowIso();
  const clean = (reason ?? "").trim();
  await store.transaction(async () => {
    await store.updateTask(task.id, {
      status: "todo",
      note: clean,
      completedAt: null,
      updatedAt: now,
    });
    await event(store, project.id, {
      taskId: task.id,
      type: "task_reopened",
      message: `Reopened: "${task.title}"${clean ? ` — ${clean}` : ""}`,
    });
    if (wasCompleted) await recordSnapshot(store, project.id);
  });
  return taskResult(store, workspaceId, project, taskId);
}

export async function cancelTask(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  taskId: string,
  reason?: string,
): Promise<{ task: Task; progress: Progress; projectStatus: Project["status"]; nextStep: string }> {
  const project = await resolveProject(store, workspaceId, slug);
  const task = await requireTask(store, project, taskId);
  if (task.status !== "todo" && task.status !== "in_progress" && task.status !== "blocked") {
    throw new OpsError(
      409,
      `Task "${task.title}" is ${task.status}; only todo, in-progress or blocked tasks can be cancelled. Reopen it first if needed.`,
    );
  }
  const clean = (reason ?? "").trim();
  const now = nowIso();
  await store.transaction(async () => {
    await store.updateTask(task.id, { status: "cancelled", note: clean || task.note, updatedAt: now });
    await event(store, project.id, {
      taskId: task.id,
      type: "task_cancelled",
      actor: "user",
      message: `Cancelled: "${task.title}"${clean ? ` — ${clean}` : ""}`,
    });
    await recordSnapshot(store, project.id);
  });
  return taskResult(store, workspaceId, project, taskId);
}

export async function postUpdate(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  message: string,
  taskId?: string,
): Promise<{ event: Event }> {
  const project = await resolveProject(store, workspaceId, slug);
  const clean = (message ?? "").trim();
  if (!clean) throw new OpsError(400, "Message is required.");
  if (clean.length > 2000) throw new OpsError(400, "Message is too long (max 2000).");
  if (taskId) await requireTask(store, project, taskId);
  const ev = await event(store, project.id, {
    taskId: taskId ?? null,
    type: "update",
    message: clean,
  });
  await store.updateProject(project.id, { updatedAt: nowIso() });
  return { event: ev };
}
