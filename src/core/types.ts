export type TaskStatus =
  | "todo"
  | "in_progress"
  | "blocked"
  | "done"
  | "verified"
  | "cancelled";

export const TASK_STATUSES: TaskStatus[] = [
  "todo",
  "in_progress",
  "blocked",
  "done",
  "verified",
  "cancelled",
];

export type DecisionKind = "permission" | "decision" | "question";
export type DecisionStatus = "pending" | "approved" | "denied" | "answered";

export interface Evidence {
  /** e.g. "commit", "test", "file", "url", "note" */
  type: string;
  /** commit hash, file path, URL, command name... */
  ref: string;
  note?: string;
}

export interface Workspace {
  id: string;
  name: string;
  createdAt: string;
}

export interface Project {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  brief: string;
  /** Absolute local path of the repository this project tracks (used for evidence checks). */
  repoPath: string;
  status: "planning" | "active" | "complete";
  createdAt: string;
  updatedAt: string;
}

export interface Goal {
  id: string;
  projectId: string;
  title: string;
  description: string;
  weight: number;
  position: number;
  /** "user" for goals added directly from the dashboard/phone; "plan" for goals created by submit_plan. */
  source: "plan" | "user";
  priority: "low" | "normal" | "high";
  /** Optional target date (YYYY-MM-DD, empty when unset). */
  targetDate: string;
  createdAt: string;
}

export interface Task {
  id: string;
  projectId: string;
  goalId: string | null;
  title: string;
  description: string;
  acceptance: string[];
  /** Ids of tasks that must finish before this task can start. */
  dependsOn: string[];
  weight: number;
  estimate: string;
  status: TaskStatus;
  owner: string;
  evidence: Evidence[];
  note: string;
  position: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface Decision {
  id: string;
  projectId: string;
  taskId: string | null;
  kind: DecisionKind;
  prompt: string;
  status: DecisionStatus;
  response: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface Event {
  id: number;
  projectId: string;
  taskId: string | null;
  type: string;
  actor: "agent" | "user" | "system";
  message: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface HistoryPoint {
  /** ISO timestamp */
  t: string;
  percent: number;
  verifiedPercent: number;
}

export interface ProgressSnapshot {
  id: number;
  projectId: string;
  percent: number;
  verifiedPercent: number;
  totalWeight: number;
  completedWeight: number;
  verifiedWeight: number;
  createdAt: string;
}

/** A prompt/instruction the user sent to agents from the dashboard or a paired phone. */
export interface AgentMessage {
  id: string;
  workspaceId: string;
  projectId: string | null;
  sessionId: string | null;
  body: string;
  source: string;
  status: "pending" | "delivered" | "done";
  ackNote: string;
  createdAt: string;
  deliveredAt: string | null;
  doneAt: string | null;
}

export interface AgentMessageReply {
  id: string;
  messageId: string;
  workspaceId: string;
  body: string;
  createdAt: string;
}

export type SessionStatus = "working" | "idle" | "waiting" | "rate_limited" | "stopped";

export interface AgentSession {
  id: string;
  workspaceId: string;
  projectId: string | null;
  taskId: string | null;
  agent: string;
  status: SessionStatus;
  statusMessage: string;
  rateLimitUntil: string | null;
  rateLimitWindow: string;
  startedAt: string;
  lastSeenAt: string;
  endedAt: string | null;
  /** Set when a session is a sub-agent spawned / linked by another session. */
  parentSessionId: string | null;
  /** Free-form session role, e.g. "subagent", "reviewer", "researcher". */
  role: string;
}

export type AuditVerdict = "verified" | "done" | "partial" | "not_done" | "blocked";

export interface AuditItem {
  taskId: string;
  title: string;
  /** Task status when the audit was taken. */
  statusAtAudit: Task["status"];
  weight: number;
  verdict: AuditVerdict;
  /** Honest completion of this task according to the auditing agent's own inspection (0-100). */
  percentDone: number;
  findings: string;
  evidence: string[];
}

export interface ProgressAudit {
  id: string;
  workspaceId: string;
  projectId: string;
  auditorSessionId: string | null;
  auditorAgent: string;
  summary: string;
  claimedPercent: number;
  verifiedPercent: number;
  auditedPercent: number;
  tasksTotal: number;
  tasksDone: number;
  overclaimedCount: number;
  items: AuditItem[];
  createdAt: string;
}

export interface ProgressCounts {
  todo: number;
  in_progress: number;
  blocked: number;
  done: number;
  verified: number;
  cancelled: number;
}

export interface Progress {
  /** Weighted % of tasks claimed done (done + verified). */
  percent: number;
  /** Weighted % of tasks independently verified. */
  verifiedPercent: number;
  totalWeight: number;
  completedWeight: number;
  verifiedWeight: number;
  totalTasks: number;
  remaining: number;
  counts: ProgressCounts;
  complete: boolean;
}
