import type {
  AgentMessage,
  AgentMessageReply,
  AgentSession,
  Decision,
  DecisionKind,
  DecisionStatus,
  Event,
  Evidence,
  Goal,
  ProgressAudit,
  ProgressSnapshot,
  Project,
  SessionStatus,
  Task,
  TaskStatus,
  Workspace,
} from "../core/types.ts";
import { MIGRATIONS } from "./schema.ts";
import type { SqlDriver } from "./driver.ts";

type Row = Record<string, unknown>;

function str(v: unknown): string {
  return v == null ? "" : String(v);
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || raw.trim() === "") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapWorkspace(r: Row): Workspace {
  return { id: str(r.id), name: str(r.name), createdAt: str(r.created_at) };
}

function mapSnapshot(r: Row): ProgressSnapshot {
  return {
    id: num(r.id),
    projectId: str(r.project_id),
    percent: num(r.percent),
    verifiedPercent: num(r.verified_percent),
    totalWeight: num(r.total_weight),
    completedWeight: num(r.completed_weight),
    verifiedWeight: num(r.verified_weight),
    createdAt: str(r.created_at),
  };
}

function mapProject(r: Row): Project {
  return {
    id: str(r.id),
    workspaceId: str(r.workspace_id),
    slug: str(r.slug),
    name: str(r.name),
    brief: str(r.brief),
    repoPath: str(r.repo_path),
    status: (str(r.status) || "planning") as Project["status"],
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

function mapGoal(r: Row): Goal {
  return {
    id: str(r.id),
    projectId: str(r.project_id),
    title: str(r.title),
    description: str(r.description),
    weight: num(r.weight, 1),
    position: num(r.position, 0),
    source: str(r.source) === "user" ? "user" : "plan",
    priority: str(r.priority) === "high" ? "high" : str(r.priority) === "low" ? "low" : "normal",
    targetDate: str(r.target_date),
    createdAt: str(r.created_at),
  };
}

function mapTask(r: Row): Task {
  return {
    id: str(r.id),
    projectId: str(r.project_id),
    goalId: r.goal_id == null ? null : str(r.goal_id),
    title: str(r.title),
    description: str(r.description),
    acceptance: parseJson<string[]>(r.acceptance, []),
    dependsOn: parseJson<string[]>(r.depends_on, []),
    weight: num(r.weight, 1),
    estimate: str(r.estimate),
    status: (str(r.status) || "todo") as TaskStatus,
    owner: str(r.owner),
    evidence: parseJson<Evidence[]>(r.evidence, []),
    note: str(r.note),
    position: num(r.position, 0),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
    completedAt: r.completed_at == null ? null : str(r.completed_at),
  };
}

function mapSession(r: Row): AgentSession {
  return {
    id: str(r.id),
    workspaceId: str(r.workspace_id),
    projectId: r.project_id == null ? null : str(r.project_id),
    taskId: r.task_id == null ? null : str(r.task_id),
    agent: str(r.agent),
    status: (str(r.status) || "working") as SessionStatus,
    statusMessage: str(r.status_message),
    rateLimitUntil: r.rate_limit_until == null ? null : str(r.rate_limit_until),
    rateLimitWindow: str(r.rate_limit_window),
    startedAt: str(r.started_at),
    lastSeenAt: str(r.last_seen_at),
    endedAt: r.ended_at == null ? null : str(r.ended_at),
    parentSessionId: r.parent_session_id == null || str(r.parent_session_id) === "" ? null : str(r.parent_session_id),
    role: str(r.role),
  };
}

function mapProgressAudit(r: Row): ProgressAudit {
  return {
    id: str(r.id),
    workspaceId: str(r.workspace_id),
    projectId: str(r.project_id),
    auditorSessionId: r.auditor_session_id == null || str(r.auditor_session_id) === "" ? null : str(r.auditor_session_id),
    auditorAgent: str(r.auditor_agent),
    summary: str(r.summary),
    claimedPercent: num(r.claimed_percent),
    verifiedPercent: num(r.verified_percent),
    auditedPercent: num(r.audited_percent),
    tasksTotal: num(r.tasks_total),
    tasksDone: num(r.tasks_done),
    overclaimedCount: num(r.overclaimed_count),
    items: parseJson<ProgressAudit["items"]>(r.items, []),
    createdAt: str(r.created_at),
  };
}

function mapAgentMessage(r: Row): AgentMessage {
  return {
    id: str(r.id),
    workspaceId: str(r.workspace_id),
    projectId: r.project_id == null ? null : str(r.project_id),
    sessionId: r.session_id == null ? null : str(r.session_id),
    body: str(r.body),
    source: str(r.source),
    status: str(r.status) as AgentMessage["status"],
    ackNote: str(r.ack_note),
    createdAt: str(r.created_at),
    deliveredAt: r.delivered_at == null ? null : str(r.delivered_at),
    doneAt: r.done_at == null ? null : str(r.done_at),
  };
}

function mapAgentMessageReply(r: Row): AgentMessageReply {
  return {
    id: str(r.id),
    messageId: str(r.message_id),
    workspaceId: str(r.workspace_id),
    body: str(r.body),
    createdAt: str(r.created_at),
  };
}

function mapDecision(r: Row): Decision {
  return {
    id: str(r.id),
    projectId: str(r.project_id),
    taskId: r.task_id == null ? null : str(r.task_id),
    kind: str(r.kind) as DecisionKind,
    prompt: str(r.prompt),
    status: (str(r.status) || "pending") as DecisionStatus,
    response: str(r.response),
    createdAt: str(r.created_at),
    resolvedAt: r.resolved_at == null ? null : str(r.resolved_at),
  };
}

function mapEvent(r: Row): Event {
  return {
    id: num(r.id),
    projectId: str(r.project_id),
    taskId: r.task_id == null ? null : str(r.task_id),
    type: str(r.type),
    actor: (str(r.actor) || "agent") as Event["actor"],
    message: str(r.message),
    data: parseJson<Record<string, unknown>>(r.data, {}),
    createdAt: str(r.created_at),
  };
}

export interface TaskPatch {
  goalId?: string | null;
  title?: string;
  description?: string;
  acceptance?: string[];
  dependsOn?: string[];
  weight?: number;
  estimate?: string;
  status?: TaskStatus;
  owner?: string;
  evidence?: Evidence[];
  note?: string;
  position?: number;
  updatedAt?: string;
  completedAt?: string | null;
}

export class SqlStore {
  constructor(readonly driver: SqlDriver) {}

  async migrate(): Promise<void> {
    await this.driver.run(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`,
    );
    for (const migration of MIGRATIONS) {
      const applied = await this.driver.get<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version = ?`,
        [migration.version],
      );
      if (applied) continue;
      await this.driver.transaction(async () => {
        for (const stmt of migration.statements) {
          await this.driver.run(stmt);
        }
        await this.driver.run(
          `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`,
          [migration.version, migration.name, new Date().toISOString()],
        );
      });
    }
  }

  /** Run `fn` inside a driver transaction (BEGIN / COMMIT / ROLLBACK). */
  transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.driver.transaction(fn);
  }

  async createWorkspace(w: Workspace): Promise<Workspace> {
    await this.driver.run(
      `INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)`,
      [w.id, w.name, w.createdAt],
    );
    return w;
  }

  async createSession(s: AgentSession): Promise<AgentSession> {
    await this.driver.run(
      `INSERT INTO agent_sessions (id, workspace_id, project_id, task_id, agent, status, status_message, rate_limit_until, rate_limit_window, started_at, last_seen_at, ended_at, parent_session_id, role)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        s.id,
        s.workspaceId,
        s.projectId,
        s.taskId,
        s.agent,
        s.status,
        s.statusMessage,
        s.rateLimitUntil,
        s.rateLimitWindow,
        s.startedAt,
        s.lastSeenAt,
        s.endedAt,
        s.parentSessionId,
        s.role,
      ],
    );
    return s;
  }

  async getSession(id: string): Promise<AgentSession | null> {
    const row = await this.driver.get<Row>(`SELECT * FROM agent_sessions WHERE id = ?`, [id]);
    return row ? mapSession(row) : null;
  }

  async listSessionsForWorkspace(workspaceId: string, limit = 120): Promise<AgentSession[]> {
    const rows = await this.driver.all<Row>(
      `SELECT * FROM agent_sessions WHERE workspace_id = ? ORDER BY last_seen_at DESC, started_at DESC LIMIT ?`,
      [workspaceId, limit],
    );
    return rows.map(mapSession);
  }

  async updateSession(
    id: string,
    patch: {
      projectId?: string | null;
      taskId?: string | null;
      agent?: string;
      status?: SessionStatus;
      statusMessage?: string;
      rateLimitUntil?: string | null;
      rateLimitWindow?: string;
      lastSeenAt?: string;
      endedAt?: string | null;
      parentSessionId?: string | null;
      role?: string;
    },
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    const add = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      params.push(value);
    };
    if (patch.projectId !== undefined) add("project_id", patch.projectId);
    if (patch.taskId !== undefined) add("task_id", patch.taskId);
    if (patch.agent !== undefined) add("agent", patch.agent);
    if (patch.status !== undefined) add("status", patch.status);
    if (patch.statusMessage !== undefined) add("status_message", patch.statusMessage);
    if (patch.rateLimitUntil !== undefined) add("rate_limit_until", patch.rateLimitUntil);
    if (patch.rateLimitWindow !== undefined) add("rate_limit_window", patch.rateLimitWindow);
    if (patch.lastSeenAt !== undefined) add("last_seen_at", patch.lastSeenAt);
    if (patch.endedAt !== undefined) add("ended_at", patch.endedAt);
    if (patch.parentSessionId !== undefined) add("parent_session_id", patch.parentSessionId);
    if (patch.role !== undefined) add("role", patch.role);
    if (sets.length === 0) return;
    params.push(id);
    await this.driver.run(`UPDATE agent_sessions SET ${sets.join(", ")} WHERE id = ?`, params);
  }

  async createApiKey(input: {
    id: string;
    workspaceId: string;
    name: string;
    tokenHash: string;
    createdAt: string;
  }): Promise<void> {
    await this.driver.run(
      `INSERT INTO api_keys (id, workspace_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)`,
      [input.id, input.workspaceId, input.name, input.tokenHash, input.createdAt],
    );
  }

  async getWorkspaceById(id: string): Promise<Workspace | null> {
    const row = await this.driver.get<Row>(`SELECT * FROM workspaces WHERE id = ?`, [id]);
    return row ? mapWorkspace(row) : null;
  }

  async createSnapshot(s: Omit<ProgressSnapshot, "id">): Promise<void> {
    await this.driver.run(
      `INSERT INTO progress_snapshots (project_id, percent, verified_percent, total_weight, completed_weight, verified_weight, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        s.projectId,
        s.percent,
        s.verifiedPercent,
        s.totalWeight,
        s.completedWeight,
        s.verifiedWeight,
        s.createdAt,
      ],
    );
  }

  /** Ascending by time (then insertion order); used to build progress history. */
  async listSnapshots(projectId: string): Promise<ProgressSnapshot[]> {
    const rows = await this.driver.all<Row>(
      `SELECT * FROM progress_snapshots WHERE project_id = ? ORDER BY created_at ASC, id ASC`,
      [projectId],
    );
    return rows.map(mapSnapshot);
  }

  async findWorkspaceByTokenHash(hash: string): Promise<Workspace | null> {
    const row = await this.driver.get<Row>(
      `SELECT w.* FROM api_keys k JOIN workspaces w ON w.id = k.workspace_id WHERE k.token_hash = ?`,
      [hash],
    );
    return row ? mapWorkspace(row) : null;
  }

  async createProject(p: Project): Promise<Project> {
    await this.driver.run(
      `INSERT INTO projects (id, workspace_id, slug, name, brief, repo_path, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.id, p.workspaceId, p.slug, p.name, p.brief, p.repoPath, p.status, p.createdAt, p.updatedAt],
    );
    return p;
  }

  async getProject(workspaceId: string, slug: string): Promise<Project | null> {
    const row = await this.driver.get<Row>(
      `SELECT * FROM projects WHERE workspace_id = ? AND slug = ?`,
      [workspaceId, slug],
    );
    return row ? mapProject(row) : null;
  }

  async getProjectById(id: string): Promise<Project | null> {
    const row = await this.driver.get<Row>(`SELECT * FROM projects WHERE id = ?`, [id]);
    return row ? mapProject(row) : null;
  }

  async listProjects(workspaceId: string): Promise<Project[]> {
    const rows = await this.driver.all<Row>(
      `SELECT * FROM projects WHERE workspace_id = ? ORDER BY created_at ASC`,
      [workspaceId],
    );
    return rows.map(mapProject);
  }

  async updateProject(
    id: string,
    patch: {
      name?: string;
      brief?: string;
      repoPath?: string;
      status?: Project["status"];
      updatedAt?: string;
    },
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.name !== undefined) {
      sets.push("name = ?");
      params.push(patch.name);
    }
    if (patch.brief !== undefined) {
      sets.push("brief = ?");
      params.push(patch.brief);
    }
    if (patch.repoPath !== undefined) {
      sets.push("repo_path = ?");
      params.push(patch.repoPath);
    }
    if (patch.status !== undefined) {
      sets.push("status = ?");
      params.push(patch.status);
    }
    if (patch.updatedAt !== undefined) {
      sets.push("updated_at = ?");
      params.push(patch.updatedAt);
    }
    if (sets.length === 0) return;
    params.push(id);
    await this.driver.run(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`, params);
  }

  async replaceGoalsAndTasks(
    projectId: string,
    goals: Goal[],
    tasks: Task[],
  ): Promise<void> {
    await this.driver.run(`DELETE FROM goals WHERE project_id = ?`, [projectId]);
    await this.driver.run(`DELETE FROM tasks WHERE project_id = ?`, [projectId]);
    for (const g of goals) {
      await this.driver.run(
        `INSERT INTO goals (id, project_id, title, description, weight, position, source, priority, target_date, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [g.id, g.projectId, g.title, g.description, g.weight, g.position, g.source, g.priority, g.targetDate, g.createdAt],
      );
    }
    for (const t of tasks) {
      await this.driver.run(
        `INSERT INTO tasks (id, project_id, goal_id, title, description, acceptance, depends_on, weight, estimate, status, owner, evidence, note, position, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          t.id,
          t.projectId,
          t.goalId,
          t.title,
          t.description,
          JSON.stringify(t.acceptance),
          JSON.stringify(t.dependsOn),
          t.weight,
          t.estimate,
          t.status,
          t.owner,
          JSON.stringify(t.evidence),
          t.note,
          t.position,
          t.createdAt,
          t.updatedAt,
          t.completedAt,
        ],
      );
    }
  }

  async insertTask(t: Task): Promise<Task> {
    await this.driver.run(
      `INSERT INTO tasks (id, project_id, goal_id, title, description, acceptance, depends_on, weight, estimate, status, owner, evidence, note, position, created_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        t.id,
        t.projectId,
        t.goalId,
        t.title,
        t.description,
        JSON.stringify(t.acceptance),
        JSON.stringify(t.dependsOn),
        t.weight,
        t.estimate,
        t.status,
        t.owner,
        JSON.stringify(t.evidence),
        t.note,
        t.position,
        t.createdAt,
        t.updatedAt,
        t.completedAt,
      ],
    );
    return t;
  }

  async listGoals(projectId: string): Promise<Goal[]> {
    const rows = await this.driver.all<Row>(
      `SELECT * FROM goals WHERE project_id = ? ORDER BY position ASC, created_at ASC`,
      [projectId],
    );
    return rows.map(mapGoal);
  }

  async insertGoal(g: Goal): Promise<Goal> {
    await this.driver.run(
      `INSERT INTO goals (id, project_id, title, description, weight, position, source, priority, target_date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [g.id, g.projectId, g.title, g.description, g.weight, g.position, g.source, g.priority, g.targetDate, g.createdAt],
    );
    return g;
  }

  async listAudits(projectId: string, limit = 10): Promise<ProgressAudit[]> {
    const rows = await this.driver.all<Row>(
      `SELECT * FROM project_audits WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      [projectId, limit],
    );
    return rows.map(mapProgressAudit);
  }

  async getAudit(id: string): Promise<ProgressAudit | null> {
    const row = await this.driver.get<Row>(`SELECT * FROM project_audits WHERE id = ?`, [id]);
    return row ? mapProgressAudit(row) : null;
  }

  async createAudit(a: ProgressAudit): Promise<ProgressAudit> {
    await this.driver.run(
      `INSERT INTO project_audits (id, workspace_id, project_id, auditor_session_id, auditor_agent, summary, claimed_percent, verified_percent, audited_percent, tasks_total, tasks_done, overclaimed_count, items, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        a.id,
        a.workspaceId,
        a.projectId,
        a.auditorSessionId,
        a.auditorAgent,
        a.summary,
        a.claimedPercent,
        a.verifiedPercent,
        a.auditedPercent,
        a.tasksTotal,
        a.tasksDone,
        a.overclaimedCount,
        JSON.stringify(a.items),
        a.createdAt,
      ],
    );
    return a;
  }

  /** Atomically take a todo task for an agent. Returns false when another session claimed it first. */
  async claimTask(taskId: string, owner: string, at: string): Promise<boolean> {
    const res = await this.driver.run(
      `UPDATE tasks SET status = 'in_progress', owner = ?, updated_at = ? WHERE id = ? AND status = 'todo'`,
      [owner, at, taskId],
    );
    return res.changes === 1;
  }

  async listTasks(projectId: string): Promise<Task[]> {
    const rows = await this.driver.all<Row>(
      `SELECT * FROM tasks WHERE project_id = ? ORDER BY position ASC, created_at ASC`,
      [projectId],
    );
    return rows.map(mapTask);
  }

  async getTask(projectId: string, taskId: string): Promise<Task | null> {
    const row = await this.driver.get<Row>(
      `SELECT * FROM tasks WHERE project_id = ? AND id = ?`,
      [projectId, taskId],
    );
    return row ? mapTask(row) : null;
  }

  async updateTask(id: string, patch: TaskPatch): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    const add = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      params.push(value);
    };
    if (patch.goalId !== undefined) add("goal_id", patch.goalId);
    if (patch.title !== undefined) add("title", patch.title);
    if (patch.description !== undefined) add("description", patch.description);
    if (patch.acceptance !== undefined) add("acceptance", JSON.stringify(patch.acceptance));
    if (patch.dependsOn !== undefined) add("depends_on", JSON.stringify(patch.dependsOn));
    if (patch.weight !== undefined) add("weight", patch.weight);
    if (patch.estimate !== undefined) add("estimate", patch.estimate);
    if (patch.status !== undefined) add("status", patch.status);
    if (patch.owner !== undefined) add("owner", patch.owner);
    if (patch.evidence !== undefined) add("evidence", JSON.stringify(patch.evidence));
    if (patch.note !== undefined) add("note", patch.note);
    if (patch.position !== undefined) add("position", patch.position);
    if (patch.updatedAt !== undefined) add("updated_at", patch.updatedAt);
    if (patch.completedAt !== undefined) add("completed_at", patch.completedAt);
    if (sets.length === 0) return;
    params.push(id);
    await this.driver.run(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`, params);
  }

  async addEvent(input: {
    projectId: string;
    taskId?: string | null;
    type: string;
    actor: Event["actor"];
    message: string;
    data?: Record<string, unknown>;
    createdAt: string;
  }): Promise<Event> {
    const res = await this.driver.run(
      `INSERT INTO events (project_id, task_id, type, actor, message, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.projectId,
        input.taskId ?? null,
        input.type,
        input.actor,
        input.message,
        JSON.stringify(input.data ?? {}),
        input.createdAt,
      ],
    );
    return {
      id: res.lastRowId ?? 0,
      projectId: input.projectId,
      taskId: input.taskId ?? null,
      type: input.type,
      actor: input.actor,
      message: input.message,
      data: input.data ?? {},
      createdAt: input.createdAt,
    };
  }

  async listEvents(projectId: string, limit = 60): Promise<Event[]> {
    const rows = await this.driver.all<Row>(
      `SELECT * FROM events WHERE project_id = ? ORDER BY id DESC LIMIT ?`,
      [projectId, limit],
    );
    return rows.map(mapEvent);
  }

  async createDecision(d: Decision): Promise<Decision> {
    await this.driver.run(
      `INSERT INTO decisions (id, project_id, task_id, kind, prompt, status, response, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [d.id, d.projectId, d.taskId, d.kind, d.prompt, d.status, d.response, d.createdAt, d.resolvedAt],
    );
    return d;
  }

  async getDecision(id: string): Promise<Decision | null> {
    const row = await this.driver.get<Row>(`SELECT * FROM decisions WHERE id = ?`, [id]);
    return row ? mapDecision(row) : null;
  }

  async listDecisions(projectId: string): Promise<Decision[]> {
    const rows = await this.driver.all<Row>(
      `SELECT * FROM decisions WHERE project_id = ? ORDER BY created_at DESC`,
      [projectId],
    );
    return rows.map(mapDecision);
  }

  async resolveDecision(
    id: string,
    status: DecisionStatus,
    response: string,
    resolvedAt: string,
  ): Promise<void> {
    await this.driver.run(
      `UPDATE decisions SET status = ?, response = ?, resolved_at = ? WHERE id = ?`,
      [status, response, resolvedAt, id],
    );
  }

  /* ------------------------------ agent messages ---------------------------- */

  async createMessage(m: AgentMessage): Promise<AgentMessage> {
    await this.driver.run(
      `INSERT INTO agent_messages (id, workspace_id, project_id, session_id, body, source, status, ack_note, created_at, delivered_at, done_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [m.id, m.workspaceId, m.projectId, m.sessionId, m.body, m.source, m.status, m.ackNote, m.createdAt, m.deliveredAt, m.doneAt],
    );
    return m;
  }

  async getMessage(id: string): Promise<AgentMessage | null> {
    const row = await this.driver.get<Row>(`SELECT * FROM agent_messages WHERE id = ?`, [id]);
    return row ? mapAgentMessage(row) : null;
  }

  async listMessages(workspaceId: string, limit = 40): Promise<AgentMessage[]> {
    const rows = await this.driver.all<Row>(
      `SELECT * FROM agent_messages WHERE workspace_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
      [workspaceId, limit],
    );
    return rows.map(mapAgentMessage);
  }

  /** Undone messages addressed to an agent: workspace-wide or matching project, plus optional session-specific ones. */
  async inboxForAgent(
    workspaceId: string,
    opts: { projectId?: string | null; sessionId?: string | null; pendingOnly?: boolean } = {},
  ): Promise<AgentMessage[]> {
    const statusClause = opts.pendingOnly ? `status = 'pending'` : `status != 'done'`;
    const rows = await this.driver.all<Row>(
      `SELECT * FROM agent_messages
       WHERE workspace_id = ? AND ${statusClause}
         AND (project_id IS NULL OR project_id = ?)
         AND (session_id IS NULL OR session_id = ?)
       ORDER BY created_at ASC, rowid ASC`,
      [workspaceId, opts.projectId ?? "", opts.sessionId ?? ""],
    );
    return rows.map(mapAgentMessage);
  }

  async markMessagesDelivered(ids: string[], at: string): Promise<void> {
    for (const id of ids) {
      await this.driver.run(
        `UPDATE agent_messages SET status = 'delivered', delivered_at = COALESCE(delivered_at, ?) WHERE id = ? AND status = 'pending'`,
        [at, id],
      );
    }
  }

  async ackMessage(id: string, note: string, at: string): Promise<void> {
    await this.driver.run(
      `UPDATE agent_messages SET status = 'done', ack_note = ?, done_at = ?, delivered_at = COALESCE(delivered_at, ?) WHERE id = ?`,
      [note, at, at, id],
    );
  }

  async addMessageReply(reply: AgentMessageReply): Promise<AgentMessageReply> {
    await this.driver.run(
      `INSERT INTO agent_message_replies (id, message_id, workspace_id, body, created_at) VALUES (?, ?, ?, ?, ?)`,
      [reply.id, reply.messageId, reply.workspaceId, reply.body, reply.createdAt],
    );
    return reply;
  }

  /** Replies for a set of prompts, oldest first within each prompt. */
  async listRepliesForMessages(messageIds: string[]): Promise<AgentMessageReply[]> {
    if (messageIds.length === 0) return [];
    const marks = messageIds.map(() => "?").join(", ");
    const rows = await this.driver.all<Row>(
      `SELECT * FROM agent_message_replies WHERE message_id IN (${marks}) ORDER BY created_at ASC, rowid ASC`,
      messageIds,
    );
    return rows.map(mapAgentMessageReply);
  }

  /* --------------------------------- teams ---------------------------------- */

  async getTeamSettings(
    projectId: string,
  ): Promise<{ teamMode: boolean; coordinatorSessionId: string; updatedAt: string } | null> {
    const row = await this.driver.get<Row>(`SELECT * FROM project_team_settings WHERE project_id = ?`, [projectId]);
    if (!row) return null;
    return {
      teamMode: num(row.team_mode) === 1,
      coordinatorSessionId: str(row.coordinator_session_id),
      updatedAt: str(row.updated_at),
    };
  }

  async setTeamSettings(
    projectId: string,
    settings: { teamMode: boolean; coordinatorSessionId: string },
    at: string,
  ): Promise<void> {
    await this.driver.run(
      `INSERT INTO project_team_settings (project_id, team_mode, coordinator_session_id, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         team_mode = excluded.team_mode,
         coordinator_session_id = excluded.coordinator_session_id,
         updated_at = excluded.updated_at`,
      [projectId, settings.teamMode ? 1 : 0, settings.coordinatorSessionId, at],
    );
  }

  async listTeamMembers(projectId: string): Promise<Array<{ sessionId: string; role: string; joinedAt: string }>> {
    const rows = await this.driver.all<Row>(
      `SELECT session_id, role, joined_at FROM project_team_members WHERE project_id = ? ORDER BY joined_at ASC`,
      [projectId],
    );
    return rows.map((r) => ({ sessionId: str(r.session_id), role: str(r.role), joinedAt: str(r.joined_at) }));
  }

  async setTeamMember(projectId: string, sessionId: string, role: string, at: string): Promise<void> {
    await this.driver.run(
      `INSERT INTO project_team_members (project_id, session_id, role, joined_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id, session_id) DO UPDATE SET role = excluded.role`,
      [projectId, sessionId, role, at],
    );
  }

  async deleteTeamMember(projectId: string, sessionId: string): Promise<void> {
    await this.driver.run(`DELETE FROM project_team_members WHERE project_id = ? AND session_id = ?`, [
      projectId,
      sessionId,
    ]);
  }

  async deleteTeamMembersForSession(sessionId: string): Promise<void> {
    await this.driver.run(`DELETE FROM project_team_members WHERE session_id = ?`, [sessionId]);
  }

  /** Cheap fingerprint of everything the dashboard shows, for SSE refreshes. */
  async workspaceRevision(workspaceId: string): Promise<string> {
    const row = await this.driver.get<Record<string, unknown>>(
      `SELECT
        COALESCE((SELECT MAX(e.id) FROM events e JOIN projects p ON p.id = e.project_id WHERE p.workspace_id = ?), 0) AS max_event,
        (SELECT COUNT(*) FROM agent_sessions s WHERE s.workspace_id = ?) AS session_count,
        COALESCE((SELECT MAX(s.last_seen_at || '|' || s.status || '|' || COALESCE(s.project_id, '') || '|' || COALESCE(s.task_id, '') || '|' || COALESCE(s.rate_limit_until, '') || '|' || s.status_message) FROM agent_sessions s WHERE s.workspace_id = ?), '') AS session_max,
        (SELECT COUNT(*) FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.workspace_id = ?) AS task_count,
        COALESCE((SELECT MAX(t.updated_at || '|' || t.status) FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.workspace_id = ?), '') AS task_max,
        (SELECT COUNT(*) FROM decisions d JOIN projects p ON p.id = d.project_id WHERE p.workspace_id = ?) AS decision_count,
        COALESCE((SELECT MAX(d.status || '|' || COALESCE(d.resolved_at, '')) FROM decisions d JOIN projects p ON p.id = d.project_id WHERE p.workspace_id = ?), '') AS decision_max,
        (SELECT COUNT(*) FROM projects p WHERE p.workspace_id = ?) AS project_count,
        (SELECT COUNT(*) FROM agent_messages m WHERE m.workspace_id = ?) AS message_count,
        COALESCE((SELECT MAX(m.status || '|' || COALESCE(m.done_at, '') || '|' || m.ack_note) FROM agent_messages m WHERE m.workspace_id = ?), '') AS message_max,
        (SELECT COUNT(*) FROM agent_message_replies r WHERE r.workspace_id = ?) AS reply_count,
        COALESCE((SELECT MAX(r.created_at || '|' || r.body) FROM agent_message_replies r WHERE r.workspace_id = ?), '') AS reply_max`,
      [
        workspaceId,
        workspaceId,
        workspaceId,
        workspaceId,
        workspaceId,
        workspaceId,
        workspaceId,
        workspaceId,
        workspaceId,
        workspaceId,
        workspaceId,
        workspaceId,
      ],
    );
    if (!row) return "0";
    return [
      row.max_event,
      row.session_count,
      row.session_max,
      row.task_count,
      row.task_max,
      row.decision_count,
      row.decision_max,
      row.project_count,
      row.message_count,
      row.message_max,
      row.reply_count,
      row.reply_max,
    ].join(":");
  }

  /** Event counts per UTC day for a workspace since an ISO timestamp. */
  async eventCountsByDay(
    workspaceId: string,
    sinceIso: string,
  ): Promise<Array<{ date: string; total: number; completions: number; verifications: number }>> {
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT substr(e.created_at, 1, 10) AS date,
              COUNT(*) AS total,
              SUM(CASE WHEN e.type = 'task_completed' THEN 1 ELSE 0 END) AS completions,
              SUM(CASE WHEN e.type = 'task_verified' THEN 1 ELSE 0 END) AS verifications
       FROM events e JOIN projects p ON p.id = e.project_id
       WHERE p.workspace_id = ? AND e.created_at >= ?
       GROUP BY substr(e.created_at, 1, 10)`,
      [workspaceId, sinceIso],
    );
    return rows.map((r) => ({
      date: str(r.date),
      total: num(r.total),
      completions: num(r.completions),
      verifications: num(r.verifications),
    }));
  }

  /** Delete old events, snapshots and stopped sessions. Returns counts removed. */
  async pruneOldData(cutoffs: {
    eventsBefore: string;
    snapshotsBefore: string;
    sessionsBefore: string;
  }): Promise<{ events: number; snapshots: number; sessions: number }> {
    const ev = await this.driver.run(`DELETE FROM events WHERE created_at < ?`, [cutoffs.eventsBefore]);
    const sn = await this.driver.run(`DELETE FROM progress_snapshots WHERE created_at < ?`, [
      cutoffs.snapshotsBefore,
    ]);
    const se = await this.driver.run(
      `DELETE FROM agent_sessions WHERE status = 'stopped' AND COALESCE(ended_at, last_seen_at) < ?`,
      [cutoffs.sessionsBefore],
    );
    return { events: ev.changes, snapshots: sn.changes, sessions: se.changes };
  }

  async deleteProject(id: string): Promise<void> {
    for (const table of [
      "goals",
      "tasks",
      "events",
      "decisions",
      "progress_snapshots",
      "agent_sessions",
      "project_team_settings",
      "project_team_members",
      "project_audits",
    ]) {
      await this.driver.run(`DELETE FROM ${table} WHERE project_id = ?`, [id]);
    }
    await this.driver.run(`DELETE FROM projects WHERE id = ?`, [id]);
  }
}

export type { Event as EventRow };
