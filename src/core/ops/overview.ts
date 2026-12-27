import { computeProgress } from "../progress.ts";
import type { Decision, Event, HistoryPoint, ProgressCounts } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { OpsError, clampDays, DAY_MS, roundPct } from "./base.ts";
import { getProjectHistory, getPortfolioHistory, historyToTrend } from "./history.ts";
import type { GoalBrief, ProjectSummary } from "./projects.ts";
import { type SessionsPayload, listSessionViews } from "./sessions.ts";

export interface OverviewEvent extends Event {
  project: { slug: string; name: string };
}

export interface OverviewDecision extends Decision {
  project: { slug: string; name: string };
}

export interface BlockedTaskInfo {
  taskId: string;
  title: string;
  reason: string;
  weight: number;
  estimate: string;
  project: { slug: string; name: string };
}

export interface ActivityDay {
  /** UTC date, YYYY-MM-DD */
  date: string;
  total: number;
  completions: number;
  verifications: number;
}

export interface OverviewTotals {
  projects: number;
  active: number;
  planning: number;
  complete: number;
  totalWeight: number;
  completedWeight: number;
  verifiedWeight: number;
  percent: number;
  verifiedPercent: number;
  counts: ProgressCounts;
  pendingDecisions: number;
  blockedTasks: number;
  activeSessions: number;
  rateLimitedSessions: number;
}

export interface WorkspaceOverview {
  workspace: { id: string; name: string };
  projects: ProjectSummary[];
  totals: OverviewTotals;
  pendingDecisions: OverviewDecision[];
  blockedTasks: BlockedTaskInfo[];
  recentActivity: OverviewEvent[];
  activityByDay: ActivityDay[];
  history: HistoryPoint[];
  sessions: SessionsPayload;
  windowDays: number;
  generatedAt: string;
}

/** Everything the overview / home screen needs, in one call. */

export async function getOverview(
  store: SqlStore,
  workspaceId: string,
  daysRaw: number = 14,
): Promise<WorkspaceOverview> {
  const workspace = await store.getWorkspaceById(workspaceId);
  if (!workspace) throw new OpsError(404, "Workspace not found.");
  const days = clampDays(daysRaw);
  const now = Date.now();
  const projects = await store.listProjects(workspaceId);
  const summaries: ProjectSummary[] = [];
  const pendingDecisions: OverviewDecision[] = [];
  const blockedTasks: BlockedTaskInfo[] = [];
  const allEvents: OverviewEvent[] = [];
  const counts: ProgressCounts = {
    todo: 0,
    in_progress: 0,
    blocked: 0,
    done: 0,
    verified: 0,
    cancelled: 0,
  };
  let totalWeight = 0;
  let completedWeight = 0;
  let verifiedWeight = 0;

  for (const project of projects) {
    const [tasks, decisions, events, goals, projectHistory] = await Promise.all([
      store.listTasks(project.id),
      store.listDecisions(project.id),
      store.listEvents(project.id, 120),
      store.listGoals(project.id),
      getProjectHistory(store, project.id, days, now),
    ]);
    const progress = computeProgress(tasks);
    const pending = decisions.filter((d) => d.status === "pending");
    const goalBriefs: GoalBrief[] = goals.map((g) => {
      const own = tasks.filter((t) => t.goalId === g.id);
      const gp = computeProgress(own);
      return {
        id: g.id,
        title: g.title,
        percent: gp.percent,
        verifiedPercent: gp.verifiedPercent,
        taskCount: own.length,
      };
    });
    summaries.push({
      project,
      progress,
      pendingDecisions: pending.length,
      lastActivityAt: events[0]?.createdAt ?? null,
      goals: goalBriefs,
      trend: historyToTrend(projectHistory, 16, project.createdAt) ?? undefined,
    });
    totalWeight += progress.totalWeight;
    completedWeight += progress.completedWeight;
    verifiedWeight += progress.verifiedWeight;
    counts.todo += progress.counts.todo;
    counts.in_progress += progress.counts.in_progress;
    counts.blocked += progress.counts.blocked;
    counts.done += progress.counts.done;
    counts.verified += progress.counts.verified;
    counts.cancelled += progress.counts.cancelled;
    const ref = { slug: project.slug, name: project.name };
    for (const d of pending) pendingDecisions.push({ ...d, project: ref });
    for (const t of tasks) {
      if (t.status === "blocked") {
        blockedTasks.push({
          taskId: t.id,
          title: t.title,
          reason: t.note,
          weight: t.weight,
          estimate: t.estimate,
          project: ref,
        });
      }
    }
    for (const e of events) allEvents.push({ ...e, project: ref });
  }

  pendingDecisions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  blockedTasks.sort((a, b) => a.project.slug.localeCompare(b.project.slug));
  allEvents.sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id || a.project.slug.localeCompare(b.project.slug),
  );

  // Daily activity buckets (UTC) for the last `days` days.
  const dayKeys: string[] = [];
  const today = new Date(now);
  const utcMidnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  for (let i = days - 1; i >= 0; i -= 1) {
    dayKeys.push(new Date(utcMidnight - i * DAY_MS).toISOString().slice(0, 10));
  }
  const sinceIso = new Date(utcMidnight - (days - 1) * DAY_MS).toISOString();
  const dayCounts = await store.eventCountsByDay(workspaceId, sinceIso);
  const dayMap = new Map(dayCounts.map((d) => [d.date, d]));
  const activityByDay: ActivityDay[] = dayKeys.map(
    (date) => dayMap.get(date) ?? { date, total: 0, completions: 0, verifications: 0 },
  );

  const history = await getPortfolioHistory(store, projects, days, now);
  const sessions = await listSessionViews(store, workspaceId);

  return {
    workspace: { id: workspace.id, name: workspace.name },
    projects: summaries,
    totals: {
      projects: projects.length,
      active: summaries.filter((s) => s.project.status === "active").length,
      planning: summaries.filter((s) => s.project.status === "planning").length,
      complete: summaries.filter((s) => s.project.status === "complete").length,
      totalWeight: Math.round(totalWeight * 10) / 10,
      completedWeight: Math.round(completedWeight * 10) / 10,
      verifiedWeight: Math.round(verifiedWeight * 10) / 10,
      percent: roundPct(completedWeight, totalWeight),
      verifiedPercent: roundPct(verifiedWeight, totalWeight),
      counts,
      pendingDecisions: pendingDecisions.length,
      blockedTasks: blockedTasks.length,
      activeSessions: sessions.summary.active,
      rateLimitedSessions: sessions.summary.rateLimited,
    },
    pendingDecisions,
    blockedTasks,
    recentActivity: allEvents.slice(0, 14),
    activityByDay,
    history,
    sessions,
    windowDays: days,
    generatedAt: new Date(now).toISOString(),
  };
}

export interface WorkspaceActivityEvent extends Event {
  project: { slug: string; name: string };
  taskTitle: string | null;
}

/** Cross-project activity feed for the Activity table. */

export async function getWorkspaceActivity(
  store: SqlStore,
  workspaceId: string,
  opts: { project?: string; q?: string; limit?: number; offset?: number } = {},
): Promise<{
  events: WorkspaceActivityEvent[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}> {
  const rawLimit = Number(opts.limit ?? 150);
  const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.floor(rawLimit))) : 150;
  const rawOffset = Number(opts.offset ?? 0);
  const offset = Number.isFinite(rawOffset) ? Math.min(10000, Math.max(0, Math.floor(rawOffset))) : 0;
  const slug = opts.project?.trim().toLowerCase();
  const projects = (await store.listProjects(workspaceId)).filter(
    (p) => !slug || p.slug === slug,
  );
  const perProject = Math.min(5000, offset + limit + 50);

  const lists = await Promise.all(
    projects.map(async (project) => {
      const [events, tasks] = await Promise.all([
        store.listEvents(project.id, perProject),
        store.listTasks(project.id),
      ]);
      const titles = new Map(tasks.map((t) => [t.id, t.title]));
      return events.map((e) => ({
        ...e,
        project: { slug: project.slug, name: project.name },
        taskTitle: e.taskId ? (titles.get(e.taskId) ?? null) : null,
      }));
    }),
  );

  const needle = (opts.q ?? "").trim().toLowerCase();
  const all = lists
    .flat()
    .filter((e) => {
      if (!needle) return true;
      return (
        e.message.toLowerCase().includes(needle) ||
        e.type.toLowerCase().includes(needle) ||
        e.actor.toLowerCase().includes(needle) ||
        e.project.name.toLowerCase().includes(needle) ||
        (e.taskTitle ?? "").toLowerCase().includes(needle) ||
        e.taskId?.toLowerCase().includes(needle)
      );
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  const events = all.slice(offset, offset + limit);
  return { events, total: all.length, offset, limit, hasMore: offset + events.length < all.length };
}
