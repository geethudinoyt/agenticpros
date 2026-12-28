import type { AgentSession, Project, SessionStatus, Task } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { OpsError, nowIso, uid } from "./base.ts";
import { resolveProject, event } from "./projects.ts";

export const SESSION_STALE_MS = 5 * 60_000;

export interface SessionView extends AgentSession {
  project: { slug: string; name: string } | null;
  taskTitle: string | null;
  goalTitle: string | null;
  isStale: boolean;
  rateLimitActive: boolean;
  rateLimitExpired: boolean;
  /** Number of live sub-agent sessions linked to this session. */
  subagentCount: number;
  /** Agent label of the parent session when this session is a sub-agent. */
  parentAgent: string | null;
}

export interface SessionSummary {
  total: number;
  active: number;
  stale: number;
  working: number;
  idle: number;
  waiting: number;
  rateLimited: number;
  /** Live sessions that are linked as sub-agents of another session. */
  subAgents: number;
}

export interface SessionsPayload {
  summary: SessionSummary;
  sessions: SessionView[];
}

export function toSessionView(
  session: AgentSession,
  project: Project | null,
  taskTitle: string | null,
  goalTitle: string | null,
  now: number,
  subagentCount = 0,
  parentAgent: string | null = null,
): SessionView {
  const lastSeen = new Date(session.lastSeenAt).getTime();
  const isStale =
    session.status !== "stopped" && Number.isFinite(lastSeen) && now - lastSeen > SESSION_STALE_MS;
  const untilMs = session.rateLimitUntil ? new Date(session.rateLimitUntil).getTime() : null;
  const rateLimited = session.status === "rate_limited";
  const rateLimitActive =
    rateLimited && (untilMs === null || !Number.isFinite(untilMs) || untilMs > now);
  const rateLimitExpired = rateLimited && untilMs !== null && Number.isFinite(untilMs) && untilMs <= now;
  return {
    ...session,
    project: project ? { slug: project.slug, name: project.name } : null,
    taskTitle,
    goalTitle,
    isStale,
    rateLimitActive,
    rateLimitExpired,
    subagentCount,
    parentAgent,
  };
}

export function summarizeSessions(sessions: SessionView[]): SessionSummary {
  const live = sessions.filter((s) => s.status !== "stopped");
  const fresh = live.filter((s) => !s.isStale);
  return {
    total: live.length,
    active: fresh.length,
    stale: live.length - fresh.length,
    working: fresh.filter((s) => s.status === "working").length,
    idle: fresh.filter((s) => s.status === "idle").length,
    waiting: fresh.filter((s) => s.status === "waiting").length,
    rateLimited: live.filter((s) => s.status === "rate_limited" && s.rateLimitActive).length,
    subAgents: live.filter((s) => Boolean(s.parentSessionId)).length,
  };
}

export async function listSessionViews(
  store: SqlStore,
  workspaceId: string,
  opts: { projectSlug?: string; includeStopped?: boolean; limit?: number } = {},
): Promise<SessionsPayload> {
  const now = Date.now();
  const [raw, projects] = await Promise.all([
    store.listSessionsForWorkspace(workspaceId),
    store.listProjects(workspaceId),
  ]);
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const taskInfo = new Map<string, Map<string, { title: string; goalTitle: string | null }>>();
  async function taskDetails(
    projectId: string | null,
    taskId: string | null,
  ): Promise<{ title: string; goalTitle: string | null } | null> {
    if (!projectId || !taskId) return null;
    let map = taskInfo.get(projectId);
    if (!map) {
      const [tasks, goals] = await Promise.all([
        store.listTasks(projectId),
        store.listGoals(projectId),
      ]);
      const goalTitles = new Map(goals.map((g) => [g.id, g.title]));
      map = new Map(
        tasks.map((t) => [
          t.id,
          { title: t.title, goalTitle: t.goalId ? (goalTitles.get(t.goalId) ?? null) : null },
        ]),
      );
      taskInfo.set(projectId, map);
    }
    return map.get(taskId) ?? null;
  }
  const views: SessionView[] = [];
  const rawById = new Map(raw.map((s) => [s.id, s]));
  const childCounts = new Map<string, number>();
  for (const s of raw) {
    if (s.status !== "stopped" && s.parentSessionId) {
      childCounts.set(s.parentSessionId, (childCounts.get(s.parentSessionId) ?? 0) + 1);
    }
  }
  for (const session of raw) {
    const project = session.projectId ? (projectById.get(session.projectId) ?? null) : null;
    if (opts.projectSlug && project?.slug !== opts.projectSlug) continue;
    if (!opts.includeStopped && session.status === "stopped") continue;
    const info = await taskDetails(session.projectId, session.taskId);
    const parent = session.parentSessionId ? rawById.get(session.parentSessionId) : null;
    views.push(
      toSessionView(
        session,
        project,
        info?.title ?? null,
        info?.goalTitle ?? null,
        now,
        childCounts.get(session.id) ?? 0,
        parent?.agent ?? null,
      ),
    );
  }
  const rank = (s: SessionView) =>
    s.status === "rate_limited" ? 0 : s.status === "working" ? 1 : s.status === "waiting" ? 2 : s.status === "idle" ? 3 : 4;
  const sorted = views.sort((a, b) => rank(a) - rank(b) || b.lastSeenAt.localeCompare(a.lastSeenAt));
  const limited = typeof opts.limit === "number" ? sorted.slice(0, opts.limit) : sorted;
  return { summary: summarizeSessions(sorted), sessions: limited };
}

export function parseResetAt(raw: string | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  const clean = raw.trim();
  if (!clean) return null;
  const d = new Date(clean);
  if (!Number.isFinite(d.getTime())) {
    throw new OpsError(400, "resetAt must be an ISO 8601 timestamp (e.g. 2026-12-27T18:30:00Z).");
  }
  return d.toISOString();
}

export async function registerSession(
  store: SqlStore,
  workspaceId: string,
  input: { agent: string; project?: string; taskId?: string; note?: string; parentSessionId?: string; role?: string },
): Promise<SessionView> {
  const agent = (input.agent ?? "").trim();
  if (!agent) throw new OpsError(400, "agent is required (e.g. 'Claude Code / claude-sonnet-4.5').");
  if (agent.length > 80) throw new OpsError(400, "agent is too long (max 80 chars).");
  let parent: AgentSession | null = null;
  if (input.parentSessionId && input.parentSessionId.trim()) {
    parent = await store.getSession(input.parentSessionId.trim());
    if (!parent || parent.workspaceId !== workspaceId) {
      throw new OpsError(404, `Parent session "${input.parentSessionId}" not found. Call register_session for the parent first.`);
    }
    if (parent.status === "stopped") {
      throw new OpsError(409, "The parent session has ended; start a new parent session before registering sub-agents.");
    }
  }
  let project: Project | null = null;
  let task: Task | null = null;
  if (input.project || input.taskId) {
    project = await resolveProject(store, workspaceId, input.project);
    if (input.taskId) {
      task = await store.getTask(project.id, input.taskId);
      if (!task) {
        throw new OpsError(404, `Task "${input.taskId}" not found in project "${project.slug}".`);
      }
    }
  } else if (parent?.projectId) {
    project = await store.getProjectById(parent.projectId);
  }
  const now = nowIso();
  const role = (input.role ?? "").trim().slice(0, 40) || (parent ? "subagent" : "");
  const session: AgentSession = {
    id: uid("sess"),
    workspaceId,
    projectId: project?.id ?? null,
    taskId: task?.id ?? null,
    agent,
    status: "working",
    statusMessage: (input.note ?? "").trim().slice(0, 600),
    rateLimitUntil: null,
    rateLimitWindow: "",
    startedAt: now,
    lastSeenAt: now,
    endedAt: null,
    parentSessionId: parent?.id ?? null,
    role,
  };
  await store.createSession(session);
  const goalTitle =
    task?.goalId && project
      ? ((await store.listGoals(project.id)).find((g) => g.id === task.goalId)?.title ?? null)
      : null;
  if (parent && project) {
    await event(store, project.id, {
      type: "subagent_registered",
      actor: "agent",
      message: `${agent} joined as ${role || "subagent"} of ${parent.agent}`,
      data: { sessionId: session.id, parentSessionId: parent.id, role },
    });
  }
  return toSessionView(session, project, task?.title ?? null, goalTitle, Date.now(), 0, parent?.agent ?? null);
}

export async function requireSession(
  store: SqlStore,
  workspaceId: string,
  sessionId: string,
): Promise<AgentSession> {
  const session = await store.getSession(sessionId);
  if (!session || session.workspaceId !== workspaceId) {
    throw new OpsError(404, `Session "${sessionId}" not found. Call register_session to create one.`);
  }
  return session;
}

export async function sessionViewFromRecord(store: SqlStore, session: AgentSession): Promise<SessionView> {
  const project = session.projectId ? await store.getProjectById(session.projectId) : null;
  const task =
    session.projectId && session.taskId ? await store.getTask(session.projectId, session.taskId) : null;
  let goalTitle: string | null = null;
  if (task?.goalId && session.projectId) {
    const goals = await store.listGoals(session.projectId);
    goalTitle = goals.find((g) => g.id === task.goalId)?.title ?? null;
  }
  const parent = session.parentSessionId ? await store.getSession(session.parentSessionId) : null;
  const children = (await store.listSessionsForWorkspace(session.workspaceId, 400)).filter(
    (s) => s.parentSessionId === session.id && s.status !== "stopped",
  );
  return toSessionView(session, project, task?.title ?? null, goalTitle, Date.now(), children.length, parent?.agent ?? null);
}

export async function heartbeatSession(
  store: SqlStore,
  workspaceId: string,
  input: {
    sessionId: string;
    status?: SessionStatus;
    project?: string;
    taskId?: string;
    note?: string;
    rateLimitResetAt?: string;
    rateLimitWindow?: string;
  },
): Promise<SessionView> {
  const existing = await requireSession(store, workspaceId, input.sessionId);
  if (existing.status === "stopped") {
    throw new OpsError(409, "This session has ended. Call register_session to start a new one.");
  }
  if (input.status === "stopped") {
    return endSession(store, workspaceId, existing.id, input.note);
  }
  const now = nowIso();
  const patch: Parameters<SqlStore["updateSession"]>[1] = { lastSeenAt: now };
  const status = input.status ?? existing.status;
  patch.status = status;
  if (input.status && input.status !== "rate_limited") {
    patch.rateLimitUntil = null;
    patch.rateLimitWindow = "";
  }
  if (input.rateLimitResetAt !== undefined) {
    const parsed = parseResetAt(input.rateLimitResetAt);
    if (parsed !== undefined) patch.rateLimitUntil = parsed;
  }
  if (input.rateLimitWindow !== undefined) {
    patch.rateLimitWindow = input.rateLimitWindow.trim().slice(0, 60);
  }
  if (input.note !== undefined) patch.statusMessage = input.note.trim().slice(0, 600);

  let projectId = existing.projectId;
  if (input.project !== undefined) {
    if (!input.project.trim()) {
      projectId = null;
      patch.projectId = null;
      patch.taskId = null;
    } else {
      const project = await resolveProject(store, workspaceId, input.project);
      projectId = project.id;
      patch.projectId = project.id;
      if (input.taskId === undefined) {
        patch.taskId = existing.projectId === project.id ? existing.taskId : null;
      }
    }
  }
  if (input.taskId !== undefined) {
    if (!input.taskId.trim()) {
      patch.taskId = null;
    } else {
      let project = projectId ? await store.getProjectById(projectId) : null;
      if (!project) project = await resolveProject(store, workspaceId, input.project);
      const task = await store.getTask(project.id, input.taskId);
      if (!task) {
        throw new OpsError(404, `Task "${input.taskId}" not found in project "${project.slug}".`);
      }
      patch.projectId = project.id;
      patch.taskId = task.id;
    }
  }
  await store.updateSession(existing.id, patch);
  const updated = (await store.getSession(existing.id))!;
  return sessionViewFromRecord(store, updated);
}

export async function reportRateLimit(
  store: SqlStore,
  workspaceId: string,
  input: {
    sessionId?: string;
    project?: string;
    agent?: string;
    resetAt?: string;
    retryAfterMinutes?: number;
    window?: string;
    message?: string;
  },
): Promise<SessionView> {
  let session: AgentSession;
  let project: Project | null = null;
  if (input.sessionId) {
    session = await requireSession(store, workspaceId, input.sessionId);
    if (session.status === "stopped") {
      throw new OpsError(409, "This session has ended. Call register_session to start a new one.");
    }
    if (session.projectId) project = await store.getProjectById(session.projectId);
  } else {
    if (input.project) project = await resolveProject(store, workspaceId, input.project);
    const now = nowIso();
    session = {
      id: uid("sess"),
      workspaceId,
      projectId: project?.id ?? null,
      taskId: null,
      agent: (input.agent ?? "").trim().slice(0, 80) || "Agent",
      status: "working",
      statusMessage: "",
      rateLimitUntil: null,
      rateLimitWindow: "",
      startedAt: now,
      lastSeenAt: now,
      endedAt: null,
      parentSessionId: null,
      role: "",
    };
  }
  const now = Date.now();
  let until: string | null = null;
  if (input.resetAt !== undefined) {
    until = parseResetAt(input.resetAt) ?? null;
  } else if (
    typeof input.retryAfterMinutes === "number" &&
    Number.isFinite(input.retryAfterMinutes) &&
    input.retryAfterMinutes > 0
  ) {
    until = new Date(now + Math.round(input.retryAfterMinutes * 60_000)).toISOString();
  } else if (input.sessionId) {
    until = session.rateLimitUntil;
  }
  const message = (input.message ?? "").trim().slice(0, 600);
  const windowLabel = (input.window ?? "").trim().slice(0, 60);
  const nowIsoStr = new Date(now).toISOString();
  if (!input.sessionId) {
    await store.createSession({
      ...session,
      status: "rate_limited",
      statusMessage: message,
      rateLimitUntil: until,
      rateLimitWindow: windowLabel,
      lastSeenAt: nowIsoStr,
      startedAt: nowIsoStr,
    });
  } else {
    await store.updateSession(session.id, {
      status: "rate_limited",
      statusMessage: message || session.statusMessage,
      rateLimitUntil: until,
      rateLimitWindow: windowLabel || session.rateLimitWindow,
      lastSeenAt: nowIsoStr,
    });
  }
  if (project) {
    const whenText = until ? ` until ${new Date(until).toISOString()}` : "";
    const winText = windowLabel ? ` (${windowLabel})` : "";
    const msgText = message ? ` — ${message}` : "";
    await event(store, project.id, {
      taskId: session.taskId,
      type: "rate_limit",
      actor: "agent",
      message: `Rate limited — progress paused${whenText}${winText}${msgText}`,
      data: { sessionId: session.id, agent: session.agent, rateLimitUntil: until, rateLimitWindow: windowLabel },
    });
    await store.updateProject(project.id, { updatedAt: nowIsoStr });
  }
  const updated = (await store.getSession(session.id))!;
  return sessionViewFromRecord(store, updated);
}

export async function endSession(
  store: SqlStore,
  workspaceId: string,
  sessionId: string,
  summary?: string,
): Promise<SessionView> {
  const session = await requireSession(store, workspaceId, sessionId);
  const now = nowIso();
  const patch: Parameters<SqlStore["updateSession"]>[1] = {
    status: "stopped",
    endedAt: now,
    lastSeenAt: now,
    rateLimitUntil: null,
  };
  if (summary !== undefined && summary.trim()) patch.statusMessage = summary.trim().slice(0, 600);
  await store.updateSession(session.id, patch);
  const updated = (await store.getSession(session.id))!;
  return sessionViewFromRecord(store, updated);
}
