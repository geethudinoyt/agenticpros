import { computeProgress, deriveProjectStatus } from "../progress.ts";
import type { Decision, Event, Goal, Progress, Project, Task } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { OpsError, nowIso, uid, unmetDependencies, nextStepFor, roundPct } from "./base.ts";
import { type SessionView, type SessionSummary, listSessionViews } from "./sessions.ts";
import type { TrendSeries } from "./history.ts";

export async function createProject(
  store: SqlStore,
  workspaceId: string,
  input: { name: string; slug?: string; brief?: string; repoPath?: string },
): Promise<Project> {
  const name = (input.name ?? "").trim();
  if (!name) throw new OpsError(400, "Project name is required.");
  if (name.length > 120) throw new OpsError(400, "Project name is too long (max 120).");
  const brief = (input.brief ?? "").trim();
  if (brief.length > 8000) throw new OpsError(400, "Brief is too long (max 8000).");
  const repoPath = (input.repoPath ?? "").trim();
  if (repoPath.length > 500) throw new OpsError(400, "repoPath is too long (max 500).");

  let slug: string;
  if (input.slug) {
    slug = input.slug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) {
      throw new OpsError(400, "Slug must be 1-40 chars: lowercase letters, digits and dashes.");
    }
    if (await store.getProject(workspaceId, slug)) {
      throw new OpsError(409, `Slug "${slug}" is already in use.`);
    }
  } else {
    slug = await uniqueSlug(store, workspaceId, name);
  }

  const now = nowIso();
  const project: Project = {
    id: uid("prj"),
    workspaceId,
    slug,
    name,
    brief,
    repoPath,
    status: "planning",
    createdAt: now,
    updatedAt: now,
  };
  await store.createProject(project);
  await store.addEvent({
    projectId: project.id,
    type: "project_created",
    actor: "user",
    message: `Project "${name}" created`,
    createdAt: now,
  });
  return project;
}

export async function uniqueSlug(store: SqlStore, workspaceId: string, name: string): Promise<string> {
  const base =
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "project";
  let candidate = base;
  for (let i = 2; i <= 99; i += 1) {
    const existing = await store.getProject(workspaceId, candidate);
    if (!existing) return candidate;
    candidate = `${base}-${i}`;
  }
  throw new OpsError(409, "Could not generate a unique slug.");
}

export async function resolveProject(
  store: SqlStore,
  workspaceId: string,
  slug?: string,
): Promise<Project> {
  if (slug && slug.trim()) {
    const project = await store.getProject(workspaceId, slug.trim().toLowerCase());
    if (!project) {
      throw new OpsError(404, `Project "${slug}" not found. Call list_projects to see available slugs.`);
    }
    return project;
  }
  const projects = await store.listProjects(workspaceId);
  if (projects.length === 0) {
    throw new OpsError(
      404,
      "No projects exist yet. Call create_project with a name and brief first (or create one in the dashboard).",
    );
  }
  if (projects.length === 1) return projects[0];
  throw new OpsError(
    400,
    `Multiple projects exist; pass "project". Available: ${projects.map((p) => p.slug).join(", ")}`,
  );
}

export async function updateProjectMeta(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  input: { name?: string; brief?: string; repoPath?: string },
): Promise<Project> {
  const project = await resolveProject(store, workspaceId, slug);
  const patch: { name?: string; brief?: string; repoPath?: string; updatedAt: string } = {
    updatedAt: nowIso(),
  };
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name || name.length > 120) throw new OpsError(400, "Name must be 1-120 characters.");
    patch.name = name;
  }
  if (input.brief !== undefined) {
    const brief = input.brief.trim();
    if (brief.length > 8000) throw new OpsError(400, "Brief is too long (max 8000).");
    patch.brief = brief;
  }
  if (input.repoPath !== undefined) {
    const repoPath = input.repoPath.trim();
    if (repoPath.length > 500) throw new OpsError(400, "repoPath is too long (max 500).");
    patch.repoPath = repoPath;
  }
  await store.updateProject(project.id, patch);
  await event(store, project.id, {
    type: "project_updated",
    actor: "user",
    message: "Project details updated",
  });
  return { ...project, ...patch };
}

export async function deleteProject(
  store: SqlStore,
  workspaceId: string,
  slug: string,
): Promise<void> {
  const project = await resolveProject(store, workspaceId, slug);
  await store.transaction(async () => {
    await store.deleteProject(project.id);
  });
}

export interface GoalWithProgress extends Goal {
  progress: Progress;
  taskCount: number;
}

export interface ProjectDetail {
  project: Project;
  progress: Progress;
  goals: GoalWithProgress[];
  tasks: Task[];
  pendingDecisions: Decision[];
  decisions: Decision[];
  events: Event[];
  nextActions: Array<{ taskId: string; title: string; status: Task["status"] }>;
  nextStep: string;
}

export async function getProjectDetail(
  store: SqlStore,
  workspaceId: string,
  slug: string,
): Promise<ProjectDetail> {
  const project = await resolveProject(store, workspaceId, slug);
  const [goals, tasks, decisions, events] = await Promise.all([
    store.listGoals(project.id),
    store.listTasks(project.id),
    store.listDecisions(project.id),
    store.listEvents(project.id, 80),
  ]);
  const progress = computeProgress(tasks);
  const pendingDecisions = decisions.filter((d) => d.status === "pending");
  return {
    project,
    progress,
    goals: goals.map((g) => {
      const own = tasks.filter((t) => t.goalId === g.id);
      return { ...g, progress: computeProgress(own), taskCount: own.length };
    }),
    tasks,
    pendingDecisions,
    decisions,
    events,
    nextActions: tasks
      .filter((t) => t.status === "todo" && unmetDependencies(t, tasks).length === 0)
      .slice(0, 12)
      .map((t) => ({ taskId: t.id, title: t.title, status: t.status })),
    nextStep: nextStepFor(project, progress, pendingDecisions.length),
  };
}

export interface ProjectSummary {
  project: Project;
  progress: Progress;
  pendingDecisions: number;
  lastActivityAt: string | null;
  /** Compact per-goal progress for project cards (present in overview results). */
  goals?: GoalBrief[];
  /** Resampled claimed/verified series for sparklines (present in overview results). */
  trend?: TrendSeries;
}

export interface GoalBrief {
  id: string;
  title: string;
  percent: number;
  verifiedPercent: number;
  taskCount: number;
}

export async function listProjectSummaries(
  store: SqlStore,
  workspaceId: string,
): Promise<ProjectSummary[]> {
  const projects = await store.listProjects(workspaceId);
  const summaries: ProjectSummary[] = [];
  for (const project of projects) {
    const [tasks, decisions, events] = await Promise.all([
      store.listTasks(project.id),
      store.listDecisions(project.id),
      store.listEvents(project.id, 1),
    ]);
    summaries.push({
      project,
      progress: computeProgress(tasks),
      pendingDecisions: decisions.filter((d) => d.status === "pending").length,
      lastActivityAt: events[0]?.createdAt ?? null,
    });
  }
  return summaries;
}

export async function refreshStatus(store: SqlStore, project: Project): Promise<Project> {
  const tasks = await store.listTasks(project.id);
  const status = deriveProjectStatus(tasks);
  const updatedAt = nowIso();
  await store.updateProject(project.id, { status, updatedAt });
  return { ...project, status, updatedAt };
}

export async function event(
  store: SqlStore,
  projectId: string,
  input: {
    taskId?: string | null;
    type: string;
    actor?: Event["actor"];
    message: string;
    data?: Record<string, unknown>;
  },
): Promise<Event> {
  return store.addEvent({
    projectId,
    taskId: input.taskId ?? null,
    type: input.type,
    actor: input.actor ?? "agent",
    message: input.message,
    data: input.data ?? {},
    createdAt: nowIso(),
  });
}

export interface ProgressBoardGoal {
  id: string;
  title: string;
  description: string;
  progress: Progress;
  taskCount: number;
  doneCount: number;
}

export interface ProgressBoardProject {
  project: Project;
  progress: Progress;
  goals: ProgressBoardGoal[];
  sessions: SessionView[];
  pendingDecisions: number;
  lastActivityAt: string | null;
}

export interface ProgressBoard {
  generatedAt: string;
  totals: {
    projects: number;
    totalWeight: number;
    completedWeight: number;
    verifiedWeight: number;
    percent: number;
    verifiedPercent: number;
  };
  projects: ProgressBoardProject[];
  sessionSummary: SessionSummary;
}

/** Data for the Progresses page: every project's overall and per-goal progress, plus sessions. */

export async function getProgressBoard(
  store: SqlStore,
  workspaceId: string,
): Promise<ProgressBoard> {
  const projects = await store.listProjects(workspaceId);
  const sessionData = await listSessionViews(store, workspaceId);
  const items: ProgressBoardProject[] = [];
  let totalWeight = 0;
  let completedWeight = 0;
  let verifiedWeight = 0;

  for (const project of projects) {
    const [tasks, goals, decisions, events] = await Promise.all([
      store.listTasks(project.id),
      store.listGoals(project.id),
      store.listDecisions(project.id),
      store.listEvents(project.id, 1),
    ]);
    const progress = computeProgress(tasks);
    totalWeight += progress.totalWeight;
    completedWeight += progress.completedWeight;
    verifiedWeight += progress.verifiedWeight;
    items.push({
      project,
      progress,
      goals: goals.map((g) => {
        const own = tasks.filter((t) => t.goalId === g.id);
        const p = computeProgress(own);
        return {
          id: g.id,
          title: g.title,
          description: g.description,
          progress: p,
          taskCount: own.length,
          doneCount: p.counts.done + p.counts.verified,
        };
      }),
      sessions: sessionData.sessions.filter((s) => s.projectId === project.id),
      pendingDecisions: decisions.filter((d) => d.status === "pending").length,
      lastActivityAt: events[0]?.createdAt ?? null,
    });
  }

  const order: Record<Project["status"], number> = { active: 0, planning: 1, complete: 2 };
  items.sort(
    (a, b) =>
      order[a.project.status] - order[b.project.status] ||
      (b.lastActivityAt ?? b.project.updatedAt).localeCompare(a.lastActivityAt ?? a.project.updatedAt),
  );

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      projects: projects.length,
      totalWeight: Math.round(totalWeight * 10) / 10,
      completedWeight: Math.round(completedWeight * 10) / 10,
      verifiedWeight: Math.round(verifiedWeight * 10) / 10,
      percent: roundPct(completedWeight, totalWeight),
      verifiedPercent: roundPct(verifiedWeight, totalWeight),
    },
    projects: items,
    sessionSummary: sessionData.summary,
  };
}
