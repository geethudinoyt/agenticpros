import type { AgentSession, Event, Goal, Project, Task } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { OpsError, nowIso, uid, unmetDependencies } from "./base.ts";
import { event, getProjectDetail, refreshStatus, resolveProject } from "./projects.ts";
import { sendAgentPrompt } from "./messages.ts";
import { heartbeatSession, registerSession, SESSION_STALE_MS } from "./sessions.ts";

/* --------------------------------- types ---------------------------------- */

export interface TeamMemberView {
  sessionId: string;
  agent: string;
  status: string;
  role: string;
  isCoordinator: boolean;
  isStale: boolean;
  rateLimitActive: boolean;
  rateLimitUntil: string | null;
  rateLimitWindow: string;
  taskId: string | null;
  taskTitle: string | null;
  goalTitle: string | null;
  statusMessage: string;
  lastSeenAt: string;
  startedAt: string;
  /** Session-level role (e.g. "subagent"), separate from the team role above. */
  sessionRole: string;
  parentSessionId: string | null;
  parentAgent: string | null;
  subagentCount: number;
  isSubagent: boolean;
}

export interface OtherSessionView {
  sessionId: string;
  agent: string;
  status: string;
  isStale: boolean;
  statusMessage: string;
  project: { slug: string; name: string } | null;
  taskTitle: string | null;
}

export interface TeamPoolTask {
  id: string;
  title: string;
  goalId: string | null;
  goalTitle: string | null;
  weight: number;
  /** True when every dependency is finished so an agent can claim it now. */
  ready: boolean;
  waitingOn: string[];
  owner: string;
}

export interface TeamView {
  project: { slug: string; name: string; status: Project["status"] };
  teamMode: boolean;
  coordinatorSessionId: string | null;
  coordinatorAgent: string | null;
  members: TeamMemberView[];
  otherSessions: OtherSessionView[];
  readyTasks: TeamPoolTask[];
  taskStats: {
    todo: number;
    ready: number;
    inProgress: number;
    blocked: number;
    done: number;
    verified: number;
    cancelled: number;
  };
  summary: {
    members: number;
    working: number;
    waiting: number;
    idle: number;
    rateLimited: number;
    stale: number;
    subAgents: number;
  };
}

export interface ClaimedTaskResult {
  claimed: boolean;
  alreadyClaimed?: boolean;
  project: { slug: string; name: string };
  task?: {
    id: string;
    title: string;
    description: string;
    acceptance: string[];
    goalId: string | null;
    goalTitle: string | null;
    dependsOn: string[];
    weight: number;
    estimate: string;
    owner: string;
  };
  sessionId?: string;
  agent?: string;
  nextStep?: string;
  reason?: string;
  message?: string;
  waitedSeconds?: number;
}

export interface HandoffResult {
  task: Task;
  released: boolean;
  toSessionId?: string;
  toAgent?: string;
  team: TeamView;
}

export interface AddGoalResult {
  goal: Goal;
  /** Tasks created directly from the goal's checklist (0 when none were provided). */
  checklistTasks: number;
  dispatched: number;
  coordinatorSessionId: string | null;
  coordinatorAgent: string | null;
  autoGathered: boolean;
  team: TeamView;
}

/* -------------------------------- helpers --------------------------------- */

async function liveSessions(store: SqlStore, workspaceId: string): Promise<AgentSession[]> {
  const all = await store.listSessionsForWorkspace(workspaceId, 400);
  return all.filter((s) => s.status !== "stopped");
}

async function requireLiveSession(store: SqlStore, workspaceId: string, sessionIdRaw: string): Promise<AgentSession> {
  const sessionId = (sessionIdRaw ?? "").trim();
  if (!sessionId) throw new OpsError(400, "sessionId is required. Call register_session first.");
  const all = await store.listSessionsForWorkspace(workspaceId, 400);
  const session = all.find((s) => s.id === sessionId);
  if (!session) throw new OpsError(404, `Session "${sessionId}" not found. Call register_session first.`);
  if (session.status === "stopped") {
    throw new OpsError(409, "This session has ended. Call register_session to start a new one.");
  }
  return session;
}

function isStale(session: AgentSession, now: number): boolean {
  const seen = new Date(session.lastSeenAt).getTime();
  return session.status !== "stopped" && Number.isFinite(seen) && now - seen > SESSION_STALE_MS;
}

function priorityRank(session: AgentSession): number {
  switch (session.status) {
    case "working":
      return 0;
    case "waiting":
      return 1;
    case "idle":
      return 2;
    case "rate_limited":
      return 3;
    default:
      return 4;
  }
}

function pickCoordinator(members: AgentSession[]): AgentSession | null {
  const sorted = [...members].sort(
    (a, b) => priorityRank(a) - priorityRank(b) || b.lastSeenAt.localeCompare(a.lastSeenAt),
  );
  return sorted[0] ?? null;
}

/**
 * Move a live session into `project`, releasing any in-progress task it held on its old project
 * back to that project's todo pool (so another agent can pick it up) and clearing old team rows.
 */
async function moveSessionToProject(
  store: SqlStore,
  session: AgentSession,
  project: Project,
  actor: Event["actor"],
): Promise<boolean> {
  if (session.projectId === project.id) return false;
  if (session.projectId && session.taskId) {
    const oldTask = await store.getTask(session.projectId, session.taskId);
    if (oldTask && oldTask.status === "in_progress") {
      await store.updateTask(oldTask.id, { status: "todo", owner: "", updatedAt: nowIso() });
      await event(store, session.projectId, {
        taskId: oldTask.id,
        type: "task_reopened",
        actor,
        message: `Returned to pool: "${oldTask.title}" (${session.agent} moved to ${project.name})`,
        data: { sessionId: session.id, releasedByMove: true, movedTo: project.slug },
      });
      const oldProject = await store.getProjectById(session.projectId);
      if (oldProject) await refreshStatus(store, oldProject);
    }
  }
  await store.updateSession(session.id, { projectId: project.id, taskId: null });
  await store.deleteTeamMembersForSession(session.id);
  return true;
}

/** Make sure `coordinatorId` is marked coordinator and any previous coordinator becomes a member. */
async function applyCoordinator(
  store: SqlStore,
  projectId: string,
  previousId: string,
  nextId: string,
  at: string,
  members: Array<{ sessionId: string; role: string; joinedAt: string }>,
): Promise<void> {
  if (previousId && previousId !== nextId) {
    const prev = members.find((m) => m.sessionId === previousId);
    if (prev) await store.setTeamMember(projectId, previousId, prev.role === "coordinator" ? "member" : prev.role || "member", at);
  }
  if (nextId) await store.setTeamMember(projectId, nextId, "coordinator", at);
}

/* --------------------------------- views ---------------------------------- */

export async function getTeamView(
  store: SqlStore,
  workspaceId: string,
  slug: string | undefined,
): Promise<TeamView> {
  const project = await resolveProject(store, workspaceId, slug);
  const now = Date.now();
  const [sessionsAll, settings, memberRows, tasks, goals, projects] = await Promise.all([
    store.listSessionsForWorkspace(workspaceId, 400),
    store.getTeamSettings(project.id),
    store.listTeamMembers(project.id),
    store.listTasks(project.id),
    store.listGoals(project.id),
    store.listProjects(workspaceId),
  ]);
  const live = sessionsAll.filter((s) => s.status !== "stopped");
  const liveById = new Map(live.map((s) => [s.id, s]));
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const goalById = new Map(goals.map((g) => [g.id, g]));
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const roleBySession = new Map(memberRows.map((m) => [m.sessionId, m.role]));

  const rawCoordinator = settings?.coordinatorSessionId ?? "";
  const coordinatorSession = rawCoordinator && liveById.get(rawCoordinator)?.projectId === project.id
    ? liveById.get(rawCoordinator)!
    : null;
  const coordinatorSessionId = coordinatorSession?.id ?? null;

  const membersRaw = live
    .filter((s) => s.projectId === project.id)
    .sort(
      (a, b) =>
        Number(b.id === coordinatorSessionId) - Number(a.id === coordinatorSessionId) ||
        priorityRank(a) - priorityRank(b) ||
        b.lastSeenAt.localeCompare(a.lastSeenAt),
    );

  const allSessionsById = new Map(sessionsAll.map((s) => [s.id, s]));
  const memberIds = new Set(membersRaw.map((s) => s.id));
  const childCounts = new Map<string, number>();
  for (const s of membersRaw) {
    if (s.parentSessionId && memberIds.has(s.parentSessionId)) {
      childCounts.set(s.parentSessionId, (childCounts.get(s.parentSessionId) ?? 0) + 1);
    }
  }
  const members: TeamMemberView[] = membersRaw.map((s) => {
    const task = s.taskId ? taskById.get(s.taskId) : null;
    const goal = s.projectId === project.id ? (goals.find((g) => g.id === task?.goalId) ?? null) : null;
    const role = roleBySession.get(s.id) || (s.id === coordinatorSessionId ? "coordinator" : "member");
    const until = s.rateLimitUntil ? new Date(s.rateLimitUntil).getTime() : NaN;
    const rateLimited = s.status === "rate_limited";
    const parent = s.parentSessionId ? allSessionsById.get(s.parentSessionId) : null;
    return {
      sessionId: s.id,
      agent: s.agent,
      status: s.status,
      role: s.id === coordinatorSessionId ? "coordinator" : role === "coordinator" ? "member" : role,
      isCoordinator: s.id === coordinatorSessionId,
      isStale: isStale(s, now),
      rateLimitActive: rateLimited && (Number.isNaN(until) || until > now),
      rateLimitUntil: s.rateLimitUntil,
      rateLimitWindow: s.rateLimitWindow,
      taskId: task?.id ?? null,
      taskTitle: task?.title ?? null,
      goalTitle: goal?.title ?? null,
      statusMessage: s.statusMessage,
      lastSeenAt: s.lastSeenAt,
      startedAt: s.startedAt,
      sessionRole: s.role,
      parentSessionId: s.parentSessionId,
      parentAgent: parent?.agent ?? null,
      subagentCount: childCounts.get(s.id) ?? 0,
      isSubagent: Boolean(s.parentSessionId),
    };
  });

  const otherProjectIds = [
    ...new Set(live.map((s) => s.projectId).filter((p): p is string => Boolean(p) && p !== project.id)),
  ];
  const otherTaskMaps = new Map<string, Map<string, Task>>();
  await Promise.all(
    otherProjectIds.map(async (pid) => {
      const list = await store.listTasks(pid);
      otherTaskMaps.set(pid, new Map(list.map((t) => [t.id, t])));
    }),
  );
  const otherSessions: OtherSessionView[] = live
    .filter((s) => s.projectId !== project.id)
    .sort((a, b) => priorityRank(a) - priorityRank(b) || b.lastSeenAt.localeCompare(a.lastSeenAt))
    .map((s) => {
      const p = s.projectId ? projectById.get(s.projectId) : null;
      const t = s.taskId && s.projectId ? (otherTaskMaps.get(s.projectId)?.get(s.taskId) ?? null) : null;
      return {
        sessionId: s.id,
        agent: s.agent,
        status: s.status,
        isStale: isStale(s, now),
        statusMessage: s.statusMessage,
        project: p ? { slug: p.slug, name: p.name } : null,
        taskTitle: t?.title ?? null,
      };
    });

  const readyRaw = tasks.filter((t) => t.status === "todo" && unmetDependencies(t, tasks).length === 0);
  const readyTasks: TeamPoolTask[] = readyRaw.map((t) => ({
    id: t.id,
    title: t.title,
    goalId: t.goalId,
    goalTitle: t.goalId ? (goalById.get(t.goalId)?.title ?? null) : null,
    weight: t.weight,
    ready: true,
    waitingOn: [],
    owner: t.owner,
  }));

  const counts = { todo: 0, inProgress: 0, blocked: 0, done: 0, verified: 0, cancelled: 0 };
  for (const t of tasks) {
    if (t.status === "todo") counts.todo += 1;
    else if (t.status === "in_progress") counts.inProgress += 1;
    else if (t.status === "blocked") counts.blocked += 1;
    else if (t.status === "done") counts.done += 1;
    else if (t.status === "verified") counts.verified += 1;
    else if (t.status === "cancelled") counts.cancelled += 1;
  }

  return {
    project: { slug: project.slug, name: project.name, status: project.status },
    teamMode: settings?.teamMode ?? false,
    coordinatorSessionId,
    coordinatorAgent: coordinatorSession?.agent ?? null,
    members,
    otherSessions,
    readyTasks,
    taskStats: { ...counts, ready: readyTasks.length, inProgress: counts.inProgress },
    summary: {
      members: members.length,
      working: members.filter((m) => m.status === "working").length,
      waiting: members.filter((m) => m.status === "waiting").length,
      idle: members.filter((m) => m.status === "idle").length,
      rateLimited: members.filter((m) => m.status === "rate_limited").length,
      stale: members.filter((m) => m.isStale).length,
      subAgents: members.filter((m) => m.isSubagent).length,
    },
  };
}

/* ----------------------------- team management ---------------------------- */

export async function assignTeamMember(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  input: { sessionId: string; role?: string; actor?: "user" | "agent" },
): Promise<TeamView> {
  const project = await resolveProject(store, workspaceId, slug);
  const actor = input.actor ?? "user";
  const session = await requireLiveSession(store, workspaceId, input.sessionId);
  const now = nowIso();
  const moved = await moveSessionToProject(store, session, project, actor);
  const fresh = (await store.getSession(session.id))!;
  const settings = await store.getTeamSettings(project.id);
  const memberRows = await store.listTeamMembers(project.id);
  const liveMembers = (await liveSessions(store, workspaceId)).filter((s) => s.projectId === project.id);
  const existingRole = memberRows.find((m) => m.sessionId === session.id)?.role ?? "";
  let coordinatorId =
    settings?.coordinatorSessionId && liveMembers.some((s) => s.id === settings.coordinatorSessionId)
      ? settings.coordinatorSessionId
      : "";
  const requestedRole = (input.role ?? "").trim().slice(0, 40);
  let role = requestedRole || existingRole;
  if (!coordinatorId) {
    coordinatorId = fresh.id;
    role = "coordinator";
  } else if (requestedRole === "coordinator") {
    coordinatorId = fresh.id;
    role = "coordinator";
  } else if (!role) {
    role = fresh.id === coordinatorId ? "coordinator" : "member";
  }
  if (fresh.id === coordinatorId) role = "coordinator";
  await applyCoordinator(store, project.id, settings?.coordinatorSessionId ?? "", coordinatorId, now, memberRows);
  await store.setTeamMember(project.id, fresh.id, role, now);
  await store.setTeamSettings(project.id, { teamMode: true, coordinatorSessionId: coordinatorId }, now);
  if (moved || existingRole !== role || settings?.coordinatorSessionId !== coordinatorId) {
    await event(store, project.id, {
      type: "team_joined",
      actor,
      message: `${fresh.agent} joined the team${role === "coordinator" ? " as coordinator" : ` as ${role}`}`,
      data: { sessionId: fresh.id, role, movedFromOtherProject: moved, coordinatorSessionId: coordinatorId },
    });
  }
  return getTeamView(store, workspaceId, project.slug);
}

export async function removeTeamMember(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  sessionId: string,
): Promise<TeamView> {
  const project = await resolveProject(store, workspaceId, slug);
  const session = await requireLiveSession(store, workspaceId, sessionId);
  if (session.projectId !== project.id) {
    throw new OpsError(404, `${session.agent} is not on this project's team.`);
  }
  const now = nowIso();
  const settings = await store.getTeamSettings(project.id);
  if (session.taskId) {
    const held = await store.getTask(project.id, session.taskId);
    if (held && held.status === "in_progress") {
      await store.updateTask(held.id, { status: "todo", owner: "", updatedAt: now });
      await event(store, project.id, {
        taskId: held.id,
        type: "task_reopened",
        actor: "user",
        message: `Returned to pool: "${held.title}" (${session.agent} was removed from the team)`,
        data: { sessionId: session.id, removedFromTeam: true },
      });
    }
  }
  await store.updateSession(session.id, { projectId: null, taskId: null });
  await store.deleteTeamMember(project.id, session.id);
  const remaining = (await liveSessions(store, workspaceId)).filter((s) => s.projectId === project.id);
  let coordinatorId = settings?.coordinatorSessionId ?? "";
  if (coordinatorId === session.id) {
    const next = pickCoordinator(remaining);
    coordinatorId = next?.id ?? "";
    if (next) {
      const rows = await store.listTeamMembers(project.id);
      await applyCoordinator(store, project.id, session.id, next.id, now, rows);
      await store.setTeamMember(project.id, next.id, "coordinator", now);
    }
  }
  await store.setTeamSettings(project.id, { teamMode: remaining.length > 0 ? (settings?.teamMode ?? true) : false, coordinatorSessionId: coordinatorId }, now);
  await event(store, project.id, {
    type: "team_removed",
    actor: "user",
    message: `${session.agent} was removed from the team`,
    data: { sessionId: session.id, coordinatorSessionId: coordinatorId || null },
  });
  return getTeamView(store, workspaceId, project.slug);
}

export async function gatherTeam(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  input: { onlyUnassigned?: boolean } = {},
): Promise<{ team: TeamView; added: number; sessionIds: string[] }> {
  const project = await resolveProject(store, workspaceId, slug);
  const now = nowIso();
  const live = await liveSessions(store, workspaceId);
  const targets = live.filter(
    (s) => s.projectId !== project.id && (!input.onlyUnassigned || !s.projectId),
  );
  const movedIds: string[] = [];
  for (const s of targets) {
    await moveSessionToProject(store, s, project, "user");
    await store.setTeamMember(project.id, s.id, "member", now);
    movedIds.push(s.id);
  }
  const members = (await liveSessions(store, workspaceId)).filter((s) => s.projectId === project.id);
  const settings = await store.getTeamSettings(project.id);
  let coordinatorId =
    settings?.coordinatorSessionId && members.some((s) => s.id === settings.coordinatorSessionId)
      ? settings.coordinatorSessionId
      : "";
  if (!coordinatorId) {
    const chosen = pickCoordinator(members);
    if (chosen) {
      coordinatorId = chosen.id;
      await store.setTeamMember(project.id, chosen.id, "coordinator", now);
    }
  }
  await store.setTeamSettings(
    project.id,
    { teamMode: members.length > 0, coordinatorSessionId: coordinatorId },
    now,
  );
  if (members.length > 0) {
    await event(store, project.id, {
      type: "team_gathered",
      actor: "user",
      message:
        movedIds.length > 0
          ? `Gathered ${movedIds.length} agent${movedIds.length === 1 ? "" : "s"} into this project's team`
          : "All live agents are already on this team",
      data: { added: movedIds.length, sessionIds: movedIds, coordinatorSessionId: coordinatorId || null },
    });
  }
  const team = await getTeamView(store, workspaceId, project.slug);
  return { team, added: movedIds.length, sessionIds: movedIds };
}

export async function setTeamMode(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  input: { teamMode: boolean; coordinatorSessionId?: string | null },
): Promise<TeamView> {
  const project = await resolveProject(store, workspaceId, slug);
  const now = nowIso();
  const members = (await liveSessions(store, workspaceId)).filter((s) => s.projectId === project.id);
  const settings = await store.getTeamSettings(project.id);
  let coordinatorId =
    input.coordinatorSessionId !== undefined
      ? (input.coordinatorSessionId ?? "")
      : (settings?.coordinatorSessionId ?? "");
  if (coordinatorId && !members.some((s) => s.id === coordinatorId)) {
    if (input.coordinatorSessionId !== undefined) {
      throw new OpsError(400, "coordinatorSessionId must be a live session on this project's team.");
    }
    coordinatorId = "";
  }
  if (input.teamMode && !coordinatorId && members.length > 0) {
    const chosen = pickCoordinator(members);
    if (chosen) coordinatorId = chosen.id;
  }
  if (coordinatorId) {
    const rows = await store.listTeamMembers(project.id);
    await applyCoordinator(store, project.id, settings?.coordinatorSessionId ?? "", coordinatorId, now, rows);
    await store.setTeamMember(project.id, coordinatorId, "coordinator", now);
  }
  await store.setTeamSettings(project.id, { teamMode: input.teamMode, coordinatorSessionId: coordinatorId }, now);
  const changedCoordinator = (settings?.coordinatorSessionId ?? "") !== coordinatorId;
  const coordinator = coordinatorId ? members.find((s) => s.id === coordinatorId) : null;
  await event(store, project.id, {
    type: "team_updated",
    actor: "user",
    message: `Team mode ${input.teamMode ? "enabled" : "disabled"}${coordinator && (changedCoordinator || input.coordinatorSessionId !== undefined) ? ` · coordinator ${coordinator.agent}` : ""}`,
    data: { teamMode: input.teamMode, coordinatorSessionId: coordinatorId || null },
  });
  return getTeamView(store, workspaceId, project.slug);
}

/* ---------------------------------- goals --------------------------------- */

export async function addGoal(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  input: {
    title: string;
    description?: string;
    priority?: string;
    targetDate?: string;
    checklist?: string[];
    swarm?: boolean;
    coordinatorSessionId?: string | null;
    actor?: "user" | "agent";
  },
): Promise<AddGoalResult> {
  const project = await resolveProject(store, workspaceId, slug);
  const title = (input.title ?? "").trim();
  if (title.length < 2) throw new OpsError(400, "Goal title must be at least 2 characters.");
  if (title.length > 160) throw new OpsError(400, "Goal title is too long (max 160 characters).");
  const description = (input.description ?? "").trim().slice(0, 2000);
  const priorityRaw = (input.priority ?? "normal").trim().toLowerCase();
  const priority: Goal["priority"] = priorityRaw === "high" || priorityRaw === "low" ? priorityRaw : "normal";
  const targetDate = (input.targetDate ?? "").trim();
  if (targetDate && (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || !Number.isFinite(new Date(`${targetDate}T00:00:00Z`).getTime()))) {
    throw new OpsError(400, "targetDate must be a YYYY-MM-DD date (or empty).");
  }
  const checklist = (Array.isArray(input.checklist) ? input.checklist : [])
    .map((item) => String(item ?? "").replace(/^\s*[-*•]\s*/, "").trim())
    .filter((item) => item.length >= 2)
    .slice(0, 30)
    .map((item) => item.slice(0, 160));

  const existingGoals = await store.listGoals(project.id);
  const existingTasks = await store.listTasks(project.id);
  const now = nowIso();
  const goal: Goal = {
    id: uid("goal"),
    projectId: project.id,
    title,
    description,
    weight: 1,
    position: existingGoals.length,
    source: "user",
    priority,
    targetDate,
    createdAt: now,
  };
  await store.insertGoal(goal);
  await store.updateProject(project.id, { updatedAt: now });

  // Optional checklist: create one real todo task per line so progress counts from the start.
  const checklistTasks: Task[] = checklist.map((item, i) => ({
    id: uid("task"),
    projectId: project.id,
    goalId: goal.id,
    title: item,
    description: `Checklist task for goal "${title}"`,
    acceptance: [],
    dependsOn: [],
    weight: 1,
    estimate: "",
    status: "todo",
    owner: "",
    evidence: [],
    note: "",
    position: existingTasks.length + i,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  }));
  for (const t of checklistTasks) await store.insertTask(t);
  if (checklistTasks.length > 0) {
    await refreshStatus(store, project);
    await event(store, project.id, {
      type: "goal_checklist_added",
      actor: input.actor ?? "user",
      message: `Checklist added for goal "${title}": ${checklistTasks.length} task${checklistTasks.length === 1 ? "" : "s"}`,
      data: { goalId: goal.id, taskIds: checklistTasks.map((t) => t.id), count: checklistTasks.length },
    });
  }

  const meta = [
    priority !== "normal" ? `${priority} priority` : "",
    targetDate ? `target ${targetDate}` : "",
    checklistTasks.length > 0 ? `${checklistTasks.length} checklist task${checklistTasks.length === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  await event(store, project.id, {
    type: "goal_added",
    actor: input.actor ?? "user",
    message: `Goal added: "${title}"${meta.length ? ` (${meta.join(" · ")})` : ""}${description ? ` — ${description.slice(0, 160)}` : ""}`,
    data: {
      goalId: goal.id,
      swarm: input.swarm === true,
      priority,
      targetDate,
      checklistTasks: checklistTasks.length,
    },
  });

  if (!input.swarm) {
    return {
      goal,
      checklistTasks: checklistTasks.length,
      dispatched: 0,
      coordinatorSessionId: null,
      coordinatorAgent: null,
      autoGathered: false,
      team: await getTeamView(store, workspaceId, project.slug),
    };
  }

  // Swarm: make sure there is a team. If nobody is connected to this project yet, gather every live session.
  let live = await liveSessions(store, workspaceId);
  let members = live.filter((s) => s.projectId === project.id);
  let autoGathered = false;
  if (members.length === 0 && live.length > 0) {
    for (const s of live) {
      await moveSessionToProject(store, s, project, "user");
      await store.setTeamMember(project.id, s.id, "member", now);
    }
    live = await liveSessions(store, workspaceId);
    members = live.filter((s) => s.projectId === project.id);
    autoGathered = members.length > 0;
  }
  if (members.length === 0) {
    await store.setTeamSettings(project.id, { teamMode: true, coordinatorSessionId: "" }, now);
    return {
      goal,
      checklistTasks: checklistTasks.length,
      dispatched: 0,
      coordinatorSessionId: null,
      coordinatorAgent: null,
      autoGathered: false,
      team: await getTeamView(store, workspaceId, project.slug),
    };
  }

  const settings = await store.getTeamSettings(project.id);
  let explicitCoordinator: AgentSession | null = null;
  if (input.coordinatorSessionId) {
    const chosen = live.find((s) => s.id === input.coordinatorSessionId);
    if (!chosen) throw new OpsError(400, "coordinatorSessionId must be a live agent session.");
    if (chosen.projectId !== project.id) {
      await moveSessionToProject(store, chosen, project, "user");
      await store.setTeamMember(project.id, chosen.id, "member", now);
      live = await liveSessions(store, workspaceId);
      members = live.filter((s) => s.projectId === project.id);
    }
    explicitCoordinator = members.find((s) => s.id === chosen.id) ?? null;
  }
  const existingCoordinator =
    settings?.coordinatorSessionId && members.some((s) => s.id === settings.coordinatorSessionId)
      ? members.find((s) => s.id === settings.coordinatorSessionId)!
      : null;
  const coordinator = explicitCoordinator ?? existingCoordinator ?? pickCoordinator(members)!;
  const rows = await store.listTeamMembers(project.id);
  await applyCoordinator(store, project.id, settings?.coordinatorSessionId ?? "", coordinator.id, now, rows);
  await store.setTeamMember(project.id, coordinator.id, "coordinator", now);
  await store.setTeamSettings(project.id, { teamMode: true, coordinatorSessionId: coordinator.id }, now);

  const workers = members.filter((s) => s.id !== coordinator.id);
  const details = [
    description ? `Details: ${description}` : "",
    priority !== "normal" ? `Priority: ${priority}` : "",
    targetDate ? `Target date: ${targetDate}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const teammateNames = members.map((s) => `${s.agent}${s.id === coordinator.id ? " (coordinator)" : ""}`).join(", ");
  const checklistNote =
    checklistTasks.length > 0
      ? `The goal already includes ${checklistTasks.length} checklist task${checklistTasks.length === 1 ? "" : "s"} in the todo pool (${checklistTasks.map((t) => `${t.id} "${t.title}"`).join("; ")}). Review them with get_project and refine or add any missing tasks with add_task (goal "${goal.id}") — do not duplicate these checklist tasks.`
      : `Then break this goal into small, concrete tasks: call add_task for each task with project "${project.slug}", goal "${goal.id}" (or the goal title), title, description, acceptance criteria and weight 1-5. Include the goal id "${goal.id}" in every add_task call. Give tasks clear, non-overlapping scopes so teammates can work in parallel; point out ordering in descriptions where needed. Do NOT call submit_plan if the project already has tasks or started work — use add_task.`;

  const coordinatorBody = [
    `New goal from the user on project "${project.name}" (slug: ${project.slug}).`,
    `GOAL: "${title}"${details ? `\n${details}` : ""}`,
    `Goal id: ${goal.id}. Team (${members.length}): ${teammateNames}.`,
    `You are the team coordinator for this goal. First call get_project with project "${project.slug}" to read the brief, existing goals, tasks and team.`,
    checklistNote,
    checklistTasks.length > 0
      ? `If the checklist already covers the goal, add only missing tasks or improvements; aim for a complete, non-overlapping task set.`
      : `Aim for 2-8 tasks.`,
    `Teammates are already waiting on claim_next_task, so they will claim the tasks as soon as they are in the pool. After planning, call team_status to see the roster, post_update with a one-line plan, then call claim_next_task (project "${project.slug}", sessionId, waitSeconds 30) to take a task yourself and start working.`,
    `Use complete_task with real evidence when done, and handoff_task if a task should go to a specific teammate. When work is claimed complete, an honest AI audit can be requested at any time — keep evidence real.`,
  ]
    .filter(Boolean)
    .join("\n");

  const workerBody = [
    `New goal from the user on project "${project.name}" (slug: ${project.slug}).`,
    `GOAL: "${title}"${details ? `\n${details}` : ""}`,
    `Goal id: ${goal.id}. Team coordinator: ${coordinator.agent}. Teammates (${members.length}): ${teammateNames}.`,
    checklistTasks.length > 0
      ? `The goal already has ${checklistTasks.length} checklist task${checklistTasks.length === 1 ? "" : "s"} ready in the todo pool. Call claim_next_task with project "${project.slug}", your sessionId and waitSeconds 90 right now — it returns a task immediately.`
      : `The coordinator is splitting this goal into tasks right now. Call claim_next_task with project "${project.slug}", your sessionId and waitSeconds 90 — it long-polls and returns as soon as a runnable task exists, so you can start immediately. Do NOT wait for the user.`,
    `If it returns claimed:false, call team_status and retry claim_next_task once; if tasks are still blocked, call wait_for_inbox briefly and try again.`,
    `When you get a task: read its description and acceptance criteria (get_project has full detail), heartbeat_session at least every few minutes while working, and complete_task with concrete evidence only when the criteria are met. Then call claim_next_task again to take the next task; if nothing is left, post_update a short summary and stop. Check team_status so you never duplicate a task another teammate owns.`,
  ].join("\n");

  const dispatchedMessages = [];
  dispatchedMessages.push(
    await sendAgentPrompt(store, workspaceId, {
      body: coordinatorBody,
      project: project.slug,
      sessionId: coordinator.id,
      source: "swarm",
    }),
  );
  for (const w of workers) {
    dispatchedMessages.push(
      await sendAgentPrompt(store, workspaceId, {
        body: workerBody,
        project: project.slug,
        sessionId: w.id,
        source: "swarm",
      }),
    );
  }

  await event(store, project.id, {
    type: "team_dispatched",
    actor: "user",
    message: `Goal dispatched to the team: "${title}" → ${dispatchedMessages.length} agent${dispatchedMessages.length === 1 ? "" : "s"}, coordinator ${coordinator.agent}${autoGathered ? " (all live sessions gathered)" : ""}${checklistTasks.length > 0 ? ` · ${checklistTasks.length} checklist task${checklistTasks.length === 1 ? "" : "s"} ready` : ""}`,
    data: {
      goalId: goal.id,
      coordinatorSessionId: coordinator.id,
      dispatched: dispatchedMessages.length,
      autoGathered,
      checklistTasks: checklistTasks.length,
      sessionIds: members.map((s) => s.id),
    },
  });

  return {
    goal,
    checklistTasks: checklistTasks.length,
    dispatched: dispatchedMessages.length,
    coordinatorSessionId: coordinator.id,
    coordinatorAgent: coordinator.agent,
    autoGathered,
    team: await getTeamView(store, workspaceId, project.slug),
  };
}

/* ------------------------------ task claiming ----------------------------- */

function nextStepForTask(task: Task, goalTitle: string | null): string {
  return [
    `You claimed "${task.title}"${goalTitle ? ` (goal: ${goalTitle})` : ""} [taskId: ${task.id}].`,
    task.description ? `Description: ${task.description}` : "",
    task.acceptance.length ? `Acceptance criteria: ${task.acceptance.join("; ")}` : "",
    `Start the work now. Heartbeat while working (heartbeat_session with project and taskId), and call complete_task with concrete evidence only when the acceptance criteria are met. When finished, call claim_next_task again for more work.`,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function claimNextTask(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  input: { sessionId: string; waitSeconds?: number; goalId?: string | null },
): Promise<ClaimedTaskResult> {
  const project = await resolveProject(store, workspaceId, slug);
  const session = await requireLiveSession(store, workspaceId, input.sessionId);
  if (session.status === "rate_limited") {
    throw new OpsError(409, "This session is paused by a rate limit. Call heartbeat_session with status 'working' when the limit resets, then claim_next_task again.");
  }
  const waitRaw = Number(input.waitSeconds ?? 0);
  const waitSeconds = Number.isFinite(waitRaw) ? Math.min(120, Math.max(0, waitRaw)) : 0;
  const started = Date.now();
  const deadline = started + waitSeconds * 1000;

  // Joining the project team happens implicitly when an agent asks this project for work.
  if (session.projectId !== project.id) {
    await assignTeamMember(store, workspaceId, project.slug, { sessionId: session.id, actor: "agent" });
  } else {
    const settings = await store.getTeamSettings(project.id);
    const rows = await store.listTeamMembers(project.id);
    if (!settings) {
      const members = (await liveSessions(store, workspaceId)).filter((s) => s.projectId === project.id);
      const chosen = pickCoordinator(members) ?? session;
      await store.setTeamSettings(project.id, { teamMode: true, coordinatorSessionId: chosen.id }, nowIso());
      await store.setTeamMember(project.id, chosen.id, "coordinator", nowIso());
    } else if (!settings.coordinatorSessionId) {
      const chosen = pickCoordinator((await liveSessions(store, workspaceId)).filter((s) => s.projectId === project.id)) ?? session;
      await applyCoordinator(store, project.id, "", chosen.id, nowIso(), rows);
      await store.setTeamSettings(project.id, { teamMode: true, coordinatorSessionId: chosen.id }, nowIso());
    }
  }

  const goalIdFilter = (input.goalId ?? "").trim() || null;
  for (;;) {
    const [tasks, goals, currentSession] = await Promise.all([
      store.listTasks(project.id),
      store.listGoals(project.id),
      store.getSession(session.id),
    ]);
    if (!currentSession || currentSession.status === "stopped") {
      throw new OpsError(409, "This session has ended. Call register_session to start a new one.");
    }
    const goalById = new Map(goals.map((g) => [g.id, g]));
    const taskById = new Map(tasks.map((t) => [t.id, t]));

    // Already holding an active task on this project? Return it instead of taking a second one.
    const held = currentSession.taskId ? taskById.get(currentSession.taskId) : null;
    if (held && held.status === "in_progress" && held.owner === currentSession.agent) {
      return {
        claimed: true,
        alreadyClaimed: true,
        project: { slug: project.slug, name: project.name },
        task: {
          id: held.id,
          title: held.title,
          description: held.description,
          acceptance: held.acceptance,
          goalId: held.goalId,
          goalTitle: held.goalId ? (goalById.get(held.goalId)?.title ?? null) : null,
          dependsOn: held.dependsOn,
          weight: held.weight,
          estimate: held.estimate,
          owner: held.owner,
        },
        sessionId: currentSession.id,
        agent: currentSession.agent,
        nextStep: `You already hold "${held.title}" [taskId: ${held.id}]. Finish it and call complete_task with evidence, then call claim_next_task again for more work.`,
        waitedSeconds: Math.round((Date.now() - started) / 1000),
      };
    }

    const candidates = tasks
      .filter(
        (t) =>
          t.status === "todo" &&
          (!goalIdFilter || t.goalId === goalIdFilter) &&
          unmetDependencies(t, tasks).length === 0,
      )
      .sort((a, b) => Number(Boolean(a.owner)) - Number(Boolean(b.owner)) || a.position - b.position);

    for (const candidate of candidates) {
      const now = nowIso();
      const took = await store.claimTask(candidate.id, currentSession.agent, now);
      if (!took) continue; // another agent claimed it first
      await heartbeatSession(store, workspaceId, {
        sessionId: currentSession.id,
        project: project.slug,
        taskId: candidate.id,
        status: "working",
        note: `Claimed task: ${candidate.title}`,
      });
      await event(store, project.id, {
        taskId: candidate.id,
        type: "task_started",
        actor: "agent",
        message: `${currentSession.agent} claimed: "${candidate.title}"`,
        data: { sessionId: currentSession.id, owner: currentSession.agent, via: "claim_next_task" },
      });
      const freshProject = await store.getProjectById(project.id);
      if (freshProject) await refreshStatus(store, freshProject);
      const freshTask = (await store.getTask(project.id, candidate.id))!;
      const goalTitle = freshTask.goalId ? (goalById.get(freshTask.goalId)?.title ?? null) : null;
      return {
        claimed: true,
        project: { slug: project.slug, name: project.name },
        task: {
          id: freshTask.id,
          title: freshTask.title,
          description: freshTask.description,
          acceptance: freshTask.acceptance,
          goalId: freshTask.goalId,
          goalTitle,
          dependsOn: freshTask.dependsOn,
          weight: freshTask.weight,
          estimate: freshTask.estimate,
          owner: freshTask.owner,
        },
        sessionId: currentSession.id,
        agent: currentSession.agent,
        nextStep: nextStepForTask(freshTask, goalTitle),
        waitedSeconds: Math.round((Date.now() - started) / 1000),
      };
    }

    if (Date.now() >= deadline) {
      const waiting = tasks.filter(
        (t) => t.status === "todo" && (!goalIdFilter || t.goalId === goalIdFilter),
      );
      const blocked = waiting.filter((t) => unmetDependencies(t, tasks).length > 0);
      return {
        claimed: false,
        project: { slug: project.slug, name: project.name },
        sessionId: currentSession.id,
        agent: currentSession.agent,
        waitedSeconds: Math.round((Date.now() - started) / 1000),
        reason: tasks.length === 0 ? "no_tasks" : waiting.length === 0 ? "nothing_todo" : blocked.length > 0 ? "tasks_blocked" : "no_runnable_tasks",
        message:
          tasks.length === 0
            ? `No tasks exist yet on project "${project.slug}". If a coordinator is planning, wait for tasks to appear and call claim_next_task again; otherwise ask the user what to add (or add tasks with add_task).`
            : waiting.length === 0
              ? `No todo tasks remain on project "${project.slug}". Call team_status; if teammates still have work in progress, you can wait for their completions and call claim_next_task again, or report that you are done.`
              : blocked.length === waiting.length
                ? `All remaining todo tasks are waiting on unfinished dependencies. Call team_status / get_project to see what is blocking them, help finish the prerequisites, then claim_next_task again.`
                : `No task could be claimed right now. Call team_status to inspect the pool.`,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 650));
  }
}

/* -------------------------------- handoffs -------------------------------- */

export async function handoffTask(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  input: { taskId: string; fromSessionId?: string | null; toSessionId?: string | null; note?: string },
): Promise<HandoffResult> {
  const project = await resolveProject(store, workspaceId, slug);
  const task = await store.getTask(project.id, (input.taskId ?? "").trim());
  if (!task) throw new OpsError(404, `Task "${input.taskId}" not found in project "${project.slug}".`);
  if (task.status !== "in_progress") {
    throw new OpsError(409, `Task "${task.title}" is ${task.status}; only in-progress tasks can be handed off or released.`);
  }
  const note = (input.note ?? "").trim().slice(0, 500);
  const now = nowIso();
  const from = input.fromSessionId
    ? (await store.listSessionsForWorkspace(workspaceId, 400)).find((s) => s.id === input.fromSessionId) ?? null
    : null;
  const actor: Event["actor"] = from ? "agent" : "user";

  const clearFromSession = async (why: string) => {
    if (from && from.projectId === project.id && from.taskId === task.id) {
      await heartbeatSession(store, workspaceId, {
        sessionId: from.id,
        taskId: "",
        note: why.slice(0, 600),
      });
    }
  };

  if (!input.toSessionId) {
    // Release back to the project's shared task pool.
    await store.updateTask(task.id, { status: "todo", owner: "", updatedAt: now });
    await clearFromSession(`Released task to the pool: ${task.title}`);
    await event(store, project.id, {
      taskId: task.id,
      type: "task_released",
      actor,
      message: `Task returned to the pool: "${task.title}"${note ? ` — ${note}` : ""}`,
      data: { sessionId: from?.id ?? null, note },
    });
    const fresh = (await store.getTask(project.id, task.id))!;
    return { task: fresh, released: true, team: await getTeamView(store, workspaceId, project.slug) };
  }

  const target = await requireLiveSession(store, workspaceId, input.toSessionId);
  if (from && target.id === from.id) throw new OpsError(400, "A task cannot be handed off to the same session.");
  if (target.status === "rate_limited") {
    throw new OpsError(409, `${target.agent} is paused by a rate limit. Hand the task to another teammate or release it to the pool.`);
  }
  if (target.projectId !== project.id) {
    await assignTeamMember(store, workspaceId, project.slug, { sessionId: target.id, actor });
  }
  // Do not pile a second task onto a teammate who is already working on one.
  const targetTasks = await store.listTasks(project.id);
  const targetTask = target.taskId ? targetTasks.find((t) => t.id === target.taskId) : null;
  if (targetTask && targetTask.status === "in_progress" && targetTask.id !== task.id) {
    throw new OpsError(409, `${target.agent} is already working on "${targetTask.title}". Pick a free teammate or release the task to the pool.`);
  }
  await store.updateTask(task.id, { owner: target.agent, updatedAt: now });
  await clearFromSession(`Handed off "${task.title}" to ${target.agent}${note ? `: ${note}` : ""}`);
  await heartbeatSession(store, workspaceId, {
    sessionId: target.id,
    project: project.slug,
    taskId: task.id,
    status: "working",
    note: `Task handed off: ${task.title}`,
  });
  const fromAgent = from?.agent ?? task.owner ?? "a teammate";
  await sendAgentPrompt(store, workspaceId, {
    body: [
      `Task handed off to you by ${fromAgent}: "${task.title}" [taskId: ${task.id}].`,
      task.description ? `Description: ${task.description}` : "",
      task.acceptance.length ? `Acceptance criteria: ${task.acceptance.join("; ")}` : "",
      note ? `Handoff note: ${note}` : "",
      `You now own this task (in progress). Call get_project for full detail, keep heartbeating while you work, and complete_task with concrete evidence when the acceptance criteria are met.`,
    ]
      .filter(Boolean)
      .join("\n"),
    project: project.slug,
    sessionId: target.id,
    source: "handoff",
  });
  await event(store, project.id, {
    taskId: task.id,
    type: "task_handed_off",
    actor,
    message: `Task handed off: "${task.title}" → ${target.agent}${note ? ` — ${note}` : ""}`,
    data: { fromSessionId: from?.id ?? null, toSessionId: target.id, note },
  });
  const fresh = (await store.getTask(project.id, task.id))!;
  return {
    task: fresh,
    released: false,
    toSessionId: target.id,
    toAgent: target.agent,
    team: await getTeamView(store, workspaceId, project.slug),
  };
}

/** Extra context for MCP join_team: project brief + next step + open tasks after joining. */
export async function joinTeam(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  input: { sessionId: string; role?: string },
): Promise<{
  joined: { sessionId: string; agent: string; role: string; coordinator: boolean };
  project: { slug: string; name: string; status: Project["status"]; brief: string };
  nextStep: string;
  openTasks: Array<{ id: string; title: string; goalTitle: string | null; weight: number; ready: boolean }>;
  team: TeamView;
}> {
  const team = await assignTeamMember(store, workspaceId, slug, { sessionId: input.sessionId, role: input.role, actor: "agent" });
  const detail = await getProjectDetail(store, workspaceId, slug);
  const member = team.members.find((m) => m.sessionId === input.sessionId);
  const goalById = new Map(detail.goals.map((g) => [g.id, g.title]));
  const openTasks = detail.tasks
    .filter((t) => t.status === "todo")
    .slice(0, 20)
    .map((t) => ({
      id: t.id,
      title: t.title,
      goalTitle: t.goalId ? (goalById.get(t.goalId) ?? null) : null,
      weight: t.weight,
      ready: unmetDependencies(t, detail.tasks).length === 0,
    }));
  return {
    joined: {
      sessionId: input.sessionId,
      agent: member?.agent ?? "",
      role: member?.role ?? "member",
      coordinator: member?.isCoordinator ?? false,
    },
    project: {
      slug: detail.project.slug,
      name: detail.project.name,
      status: detail.project.status,
      brief: detail.project.brief,
    },
    nextStep: detail.nextStep,
    openTasks,
    team,
  };
}

/* ------------------------------- sub-agents -------------------------------- */

export interface LinkSubagentResult {
  parent: { sessionId: string; agent: string };
  child: {
    sessionId: string;
    agent: string;
    role: string;
    status: string;
    project: { slug: string; name: string } | null;
    taskId: string | null;
    taskTitle: string | null;
    parentSessionId: string;
  };
  linkedExisting: boolean;
  message: string;
}

/**
 * Link a live session as a sub-agent of the calling parent session, or register a brand-new tracked
 * sub-agent session (optionally assigned to a task). Cycles are rejected; linking can optionally move
 * the child onto the parent's project / task (todo tasks are atomically started for the child).
 */
export async function linkSubagent(
  store: SqlStore,
  workspaceId: string,
  input: {
    parentSessionId: string;
    childSessionId?: string | null;
    agent?: string;
    project?: string | null;
    taskId?: string | null;
    role?: string;
    note?: string;
  },
): Promise<LinkSubagentResult> {
  const parent = await requireLiveSession(store, workspaceId, input.parentSessionId);
  const roleInput = (input.role ?? "").trim().slice(0, 40);
  const now = nowIso();
  const note = (input.note ?? "").trim().slice(0, 600);

  if ((input.childSessionId ?? "").trim()) {
    const child = await requireLiveSession(store, workspaceId, input.childSessionId!);
    if (child.id === parent.id) throw new OpsError(400, "A session cannot be linked as its own sub-agent.");
    // Reject cycles: parent must not already be below child.
    let cursor: AgentSession | null = parent;
    const seen = new Set<string>();
    while (cursor?.parentSessionId && !seen.has(cursor.parentSessionId)) {
      if (cursor.parentSessionId === child.id) {
        throw new OpsError(400, `${child.agent} is already an ancestor of ${parent.agent}; linking would create a cycle.`);
      }
      seen.add(cursor.parentSessionId);
      cursor = await store.getSession(cursor.parentSessionId);
    }

    let project: Project | null = null;
    if (input.project && input.project.trim()) {
      project = await resolveProject(store, workspaceId, input.project);
    } else if (input.taskId && input.taskId.trim()) {
      project = child.projectId
        ? await store.getProjectById(child.projectId)
        : parent.projectId
          ? await store.getProjectById(parent.projectId)
          : null;
      if (!project) throw new OpsError(400, "Pass project (or give the parent/child a project) when linking a sub-agent to a task.");
    } else if (input.taskId === undefined && child.projectId) {
      project = await store.getProjectById(child.projectId);
    } else if (parent.projectId) {
      project = await store.getProjectById(parent.projectId);
    }
    if (project && child.projectId !== project.id) {
      await moveSessionToProject(store, child, project, "agent");
    }
    const role = roleInput || child.role || "subagent";
    const patch: Parameters<SqlStore["updateSession"]>[1] = {
      parentSessionId: parent.id,
      role,
    };
    if (project) patch.projectId = project.id;
    if (note) patch.statusMessage = note;

    let task: Task | null = null;
    if (input.taskId && input.taskId.trim()) {
      if (!project) throw new OpsError(400, "A project is required to link a sub-agent to a task.");
      task = await store.getTask(project.id, input.taskId.trim());
      if (!task) throw new OpsError(404, `Task "${input.taskId}" not found in project "${project.slug}".`);
      if (task.status === "done" || task.status === "verified" || task.status === "cancelled") {
        throw new OpsError(409, `Task "${task.title}" is ${task.status}; link the sub-agent to a todo/in-progress task or no task.`);
      }
      if (task.status === "blocked") {
        throw new OpsError(409, `Task "${task.title}" is blocked; resolve the blocker before assigning a sub-agent.`);
      }
      if (task.status === "todo") {
        const took = await store.claimTask(task.id, child.agent, now);
        if (took) {
          await event(store, project.id, {
            taskId: task.id,
            type: "task_started",
            actor: "agent",
            message: `${child.agent} (sub-agent of ${parent.agent}) claimed: "${task.title}"`,
            data: { sessionId: child.id, parentSessionId: parent.id, owner: child.agent, via: "link_subagent" },
          });
          await refreshStatus(store, project);
        }
      }
      patch.taskId = task.id;
      patch.projectId = project.id;
    }
    await store.updateSession(child.id, patch);
    if (project) {
      // Sub-agents share the coordinator's team membership unless they already have a team role row.
      const rows = await store.listTeamMembers(project.id);
      if (!rows.some((r) => r.sessionId === child.id)) {
        await store.setTeamMember(project.id, child.id, "member", now);
      }
      await event(store, project.id, {
        type: "subagent_linked",
        actor: "agent",
        message: `${parent.agent} linked ${child.agent} as ${role}${task ? ` on "${task.title}"` : ""}`,
        data: { sessionId: child.id, parentSessionId: parent.id, role, taskId: task?.id ?? null },
      });
    }
    const fresh = (await store.getSession(child.id))!;
    const freshTask = fresh.taskId && project ? await store.getTask(project.id, fresh.taskId) : null;
    const msg = `${child.agent} is now a ${role} of ${parent.agent}${freshTask ? ` on task "${freshTask.title}"` : ""}.`;
    return {
      parent: { sessionId: parent.id, agent: parent.agent },
      child: {
        sessionId: fresh.id,
        agent: fresh.agent,
        role: fresh.role,
        status: fresh.status,
        project: project ? { slug: project.slug, name: project.name } : null,
        taskId: freshTask?.id ?? null,
        taskTitle: freshTask?.title ?? null,
        parentSessionId: parent.id,
      },
      linkedExisting: true,
      message: msg,
    };
  }

  const agentName = (input.agent ?? "").trim();
  if (!agentName) throw new OpsError(400, "Pass either childSessionId (an existing live session) or agent (a new sub-agent session to register).");
  let projectSlug: string | undefined;
  if (input.project && input.project.trim()) projectSlug = input.project.trim();
  else if (parent.projectId) projectSlug = (await store.getProjectById(parent.projectId))?.slug;
  const role = roleInput || "subagent";
  const childView = await registerSession(store, workspaceId, {
    agent: agentName,
    project: projectSlug,
    taskId: input.taskId ?? undefined,
    note: note || `Sub-agent of ${parent.agent}`,
    parentSessionId: parent.id,
    role,
  });
  let project = childView.projectId ? await store.getProjectById(childView.projectId) : null;
  let task: Task | null = null;
  if (input.taskId && input.taskId.trim() && project) {
    task = await store.getTask(project.id, input.taskId.trim());
    if (task && task.status === "todo") {
      const took = await store.claimTask(task.id, childView.agent, now);
      if (took) {
        await heartbeatSession(store, workspaceId, {
          sessionId: childView.id,
          project: project.slug,
          taskId: task.id,
          status: "working",
          note: note || `Sub-agent of ${parent.agent}`,
        });
        await event(store, project.id, {
          taskId: task.id,
          type: "task_started",
          actor: "agent",
          message: `${childView.agent} (sub-agent of ${parent.agent}) claimed: "${task.title}"`,
          data: { sessionId: childView.id, parentSessionId: parent.id, owner: childView.agent, via: "link_subagent" },
        });
        await refreshStatus(store, project);
        task = await store.getTask(project.id, task.id);
      }
    }
  }
  if (project) {
    const rows = await store.listTeamMembers(project.id);
    if (!rows.some((r) => r.sessionId === childView.id)) {
      await store.setTeamMember(project.id, childView.id, "member", now);
    }
  }
  const fresh = (await store.getSession(childView.id))!;
  const freshTask = task ?? (fresh.taskId && project ? await store.getTask(project.id, fresh.taskId) : null);
  return {
    parent: { sessionId: parent.id, agent: parent.agent },
    child: {
      sessionId: fresh.id,
      agent: fresh.agent,
      role: fresh.role || role,
      status: fresh.status,
      project: project ? { slug: project.slug, name: project.name } : null,
      taskId: freshTask?.id ?? null,
      taskTitle: freshTask?.title ?? null,
      parentSessionId: parent.id,
    },
    linkedExisting: false,
    message: `Registered ${fresh.agent} as a ${role} of ${parent.agent}${freshTask ? ` on task "${freshTask.title}"` : ""}. Use heartbeat_session with sessionId ${fresh.id} to keep its status fresh, and complete_task when its task is done.`,
  };
}

