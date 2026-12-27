import { computeProgress } from "../progress.ts";
import type { Project, Task } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { OpsError, nowIso, DAY_MS } from "./base.ts";
import { listSessionViews } from "./sessions.ts";

export interface SearchResult {
  projects: Array<{ slug: string; name: string; status: Project["status"]; percent: number }>;
  tasks: Array<{ id: string; title: string; status: Task["status"]; project: { slug: string; name: string } }>;
}

/** Lightweight workspace search for the sidebar: projects + task titles/descriptions. */

export async function searchWorkspace(
  store: SqlStore,
  workspaceId: string,
  rawQuery: string,
): Promise<SearchResult> {
  const q = (rawQuery ?? "").trim().toLowerCase();
  if (q.length < 2) return { projects: [], tasks: [] };
  const projects = await store.listProjects(workspaceId);
  const projectMatches: SearchResult["projects"] = [];
  const taskMatches: SearchResult["tasks"] = [];
  for (const project of projects) {
    const tasks = await store.listTasks(project.id);
    const progress = computeProgress(tasks);
    if (project.name.toLowerCase().includes(q) || project.slug.includes(q)) {
      projectMatches.push({
        slug: project.slug,
        name: project.name,
        status: project.status,
        percent: progress.percent,
      });
    }
    for (const t of tasks) {
      if (taskMatches.length >= 30) break;
      if (t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)) {
        taskMatches.push({
          id: t.id,
          title: t.title,
          status: t.status,
          project: { slug: project.slug, name: project.name },
        });
      }
    }
  }
  return { projects: projectMatches.slice(0, 10), tasks: taskMatches };
}

/** Full JSON export of a workspace (backup / handoff). */

export async function exportWorkspace(store: SqlStore, workspaceId: string) {
  const workspace = await store.getWorkspaceById(workspaceId);
  if (!workspace) throw new OpsError(404, "Workspace not found.");
  const projects = await store.listProjects(workspaceId);
  const data = [];
  for (const project of projects) {
    const [goals, tasks, decisions, sessions] = await Promise.all([
      store.listGoals(project.id),
      store.listTasks(project.id),
      store.listDecisions(project.id),
      listSessionViews(store, workspaceId, { projectSlug: project.slug, includeStopped: true }),
    ]);
    const events = await store.listEvents(project.id, 2000);
    data.push({
      project,
      progress: computeProgress(tasks),
      goals,
      tasks,
      decisions,
      sessions: sessions.sessions,
      events,
    });
  }
  return {
    exportedAt: nowIso(),
    workspace: { id: workspace.id, name: workspace.name, createdAt: workspace.createdAt },
    projects: data,
  };
}

/** Drop old events/snapshots/stopped sessions so the SQLite file stays small. */

export async function pruneOldData(
  store: SqlStore,
  opts: { eventsDays?: number; snapshotsDays?: number; sessionsDays?: number; now?: number } = {},
) {
  const now = opts.now ?? Date.now();
  const eventsDays = opts.eventsDays ?? 90;
  const snapshotsDays = opts.snapshotsDays ?? 180;
  const sessionsDays = opts.sessionsDays ?? 30;
  const iso = (days: number) => new Date(now - days * DAY_MS).toISOString();
  const removed = await store.pruneOldData({
    eventsBefore: iso(eventsDays),
    snapshotsBefore: iso(snapshotsDays),
    sessionsBefore: iso(sessionsDays),
  });
  return { removed, eventsDays, snapshotsDays, sessionsDays };
}
