/** Ordered runtime migrations (SQLite, applied in place on startup). */
export interface Migration {
  version: string;
  name: string;
  statements: string[];
}

const INITIAL_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    brief TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'planning',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(workspace_id, slug)
  )`,
  `CREATE TABLE IF NOT EXISTS goals (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    weight REAL NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    goal_id TEXT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    acceptance TEXT NOT NULL DEFAULT '[]',
    weight REAL NOT NULL DEFAULT 1,
    estimate TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo',
    owner TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '[]',
    note TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    task_id TEXT,
    type TEXT NOT NULL,
    actor TEXT NOT NULL DEFAULT 'agent',
    message TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS decisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT,
    kind TEXT NOT NULL,
    prompt TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    response TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    resolved_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS progress_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    percent REAL NOT NULL,
    verified_percent REAL NOT NULL,
    total_weight REAL NOT NULL,
    completed_weight REAL NOT NULL,
    verified_weight REAL NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS agent_sessions (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    project_id TEXT,
    task_id TEXT,
    agent TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'working',
    status_message TEXT NOT NULL DEFAULT '',
    rate_limit_until TEXT,
    rate_limit_window TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    ended_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id)`,
  `CREATE INDEX IF NOT EXISTS idx_goals_project ON goals(project_id)`,
  `CREATE INDEX IF NOT EXISTS idx_events_project ON events(project_id, id)`,
  `CREATE INDEX IF NOT EXISTS idx_decisions_project ON decisions(project_id)`,
  `CREATE INDEX IF NOT EXISTS idx_snapshots_project ON progress_snapshots(project_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON agent_sessions(workspace_id, last_seen_at)`,
];

const MESSAGE_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS agent_messages (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    project_id TEXT,
    session_id TEXT,
    body TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'phone',
    status TEXT NOT NULL DEFAULT 'pending',
    ack_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    delivered_at TEXT,
    done_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_workspace ON agent_messages(workspace_id, created_at)`,
];

const MESSAGE_REPLY_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS agent_message_replies (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_message_replies_message ON agent_message_replies(message_id, created_at)`,
];

const TEAM_STATEMENTS: string[] = [
  `ALTER TABLE goals ADD COLUMN source TEXT NOT NULL DEFAULT 'plan'`,
  `CREATE TABLE IF NOT EXISTS project_team_settings (
    project_id TEXT PRIMARY KEY,
    team_mode INTEGER NOT NULL DEFAULT 0,
    coordinator_session_id TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS project_team_members (
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    joined_at TEXT NOT NULL,
    PRIMARY KEY (project_id, session_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_team_members_project ON project_team_members(project_id)`,
];

const AUDIT_STATEMENTS: string[] = [
  `ALTER TABLE goals ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'`,
  `ALTER TABLE goals ADD COLUMN target_date TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agent_sessions ADD COLUMN parent_session_id TEXT`,
  `ALTER TABLE agent_sessions ADD COLUMN role TEXT NOT NULL DEFAULT ''`,
  `CREATE TABLE IF NOT EXISTS project_audits (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    auditor_session_id TEXT,
    auditor_agent TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    claimed_percent REAL NOT NULL DEFAULT 0,
    verified_percent REAL NOT NULL DEFAULT 0,
    audited_percent REAL NOT NULL DEFAULT 0,
    tasks_total INTEGER NOT NULL DEFAULT 0,
    tasks_done INTEGER NOT NULL DEFAULT 0,
    overclaimed_count INTEGER NOT NULL DEFAULT 0,
    items TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audits_project ON project_audits(project_id, created_at)`,
];

export const MIGRATIONS: Migration[] = [
  { version: "0001", name: "initial", statements: INITIAL_STATEMENTS },
  {
    version: "0002",
    name: "project_repo_path",
    statements: [`ALTER TABLE projects ADD COLUMN repo_path TEXT NOT NULL DEFAULT ''`],
  },
  {
    version: "0003",
    name: "task_dependencies",
    statements: [`ALTER TABLE tasks ADD COLUMN depends_on TEXT NOT NULL DEFAULT '[]'`],
  },
  {
    version: "0004",
    name: "agent_messages",
    statements: MESSAGE_STATEMENTS,
  },
  {
    version: "0005",
    name: "agent_message_replies",
    statements: MESSAGE_REPLY_STATEMENTS,
  },
  {
    version: "0006",
    name: "project_teams",
    statements: TEAM_STATEMENTS,
  },
  {
    version: "0007",
    name: "audits_goals_subagents",
    statements: AUDIT_STATEMENTS,
  },
];

/**
 * Final fresh-install schema (what all migrations add up to), used by the
 * startup migration path. Runtime code uses MIGRATIONS; there is no manual SQL step.
 */
export const SCHEMA_STATEMENTS: string[] = [
  ...INITIAL_STATEMENTS.map((s) =>
    s.startsWith("CREATE TABLE IF NOT EXISTS projects")
      ? s.replace(
          "created_at TEXT NOT NULL,\n    updated_at TEXT NOT NULL,",
          "repo_path TEXT NOT NULL DEFAULT '',\n    created_at TEXT NOT NULL,\n    updated_at TEXT NOT NULL,",
        )
      : s.startsWith("CREATE TABLE IF NOT EXISTS tasks")
        ? s.replace(
            "completed_at TEXT\n  )",
            "completed_at TEXT,\n    depends_on TEXT NOT NULL DEFAULT '[]'\n  )",
          )
        : s,
  ),
  ...MESSAGE_STATEMENTS,
  ...MESSAGE_REPLY_STATEMENTS,
  ...TEAM_STATEMENTS,
  ...AUDIT_STATEMENTS,
];

export const SCHEMA_SQL = SCHEMA_STATEMENTS.map((s) => `${s};`).join("\n\n");
