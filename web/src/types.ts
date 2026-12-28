export type TaskStatus =
  | "todo"
  | "in_progress"
  | "blocked"
  | "done"
  | "verified"
  | "cancelled";

export interface Evidence {
  type: string;
  ref: string;
  note?: string;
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
  percent: number;
  verifiedPercent: number;
  totalWeight: number;
  completedWeight: number;
  verifiedWeight: number;
  totalTasks: number;
  remaining: number;
  counts: ProgressCounts;
  complete: boolean;
}

export type ProjectStatus = "planning" | "active" | "complete";

export interface Project {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  brief: string;
  repoPath: string;
  status: ProjectStatus;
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
  source?: "plan" | "user";
  priority?: "low" | "normal" | "high";
  targetDate?: string;
  createdAt: string;
}

export interface GoalWithProgress extends Goal {
  progress: Progress;
  taskCount: number;
}

export interface Task {
  id: string;
  projectId: string;
  goalId: string | null;
  title: string;
  description: string;
  acceptance: string[];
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
  kind: "permission" | "decision" | "question";
  prompt: string;
  status: "pending" | "approved" | "denied" | "answered";
  response: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ActivityEvent {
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
  t: string;
  percent: number;
  verifiedPercent: number;
}

export type SessionStatus = "working" | "idle" | "waiting" | "rate_limited" | "stopped";

export interface SessionView {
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
  project: ProjectRef | null;
  taskTitle: string | null;
  goalTitle: string | null;
  isStale: boolean;
  rateLimitActive: boolean;
  rateLimitExpired: boolean;
  parentSessionId: string | null;
  parentAgent: string | null;
  role: string;
  subagentCount: number;
}

export interface SessionSummary {
  total: number;
  active: number;
  stale: number;
  working: number;
  idle: number;
  waiting: number;
  rateLimited: number;
  subAgents: number;
}

export interface SessionsPayload {
  summary: SessionSummary;
  sessions: SessionView[];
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

export interface LocalSessionInfo {
  local: true;
  token: string;
  workspace: { id: string; name: string; createdAt: string };
  apiBase: string;
  mcpUrl: string;
  pid?: number;
}

export interface ActivityPage {
  events: ActivityItem[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface SearchResults {
  projects: Array<{ slug: string; name: string; status: ProjectStatus; percent: number }>;
  tasks: Array<{ id: string; title: string; status: TaskStatus; project: ProjectRef }>;
}

export interface PhonePairInfo {
  code: string;
  expiresAt: string;
  urls: string[];
  lanUrls?: string[];
  tailscaleUrls?: string[];
  publicUrls?: string[];
  publicUrl?: string;
  port: number;
  ips: string[];
  tailscaleIps?: string[];
}

export interface AgentMessageView {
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
  project: ProjectRef | null;
  sessionAgent: string | null;
  replies: Array<{ id: string; body: string; createdAt: string }>;
}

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
  project: ProjectRef | null;
  taskTitle: string | null;
}

export interface TeamPoolTask {
  id: string;
  title: string;
  goalId: string | null;
  goalTitle: string | null;
  weight: number;
  ready: boolean;
  waitingOn: string[];
  owner: string;
}

export interface TeamView {
  project: { slug: string; name: string; status: ProjectStatus };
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

export type AuditVerdict = "verified" | "done" | "partial" | "not_done" | "blocked";

export interface AuditItemView {
  taskId: string;
  title: string;
  statusAtAudit: TaskStatus;
  weight: number;
  verdict: AuditVerdict;
  percentDone: number;
  findings: string;
  evidence: string[];
  currentStatus: TaskStatus | "removed";
  statusChanged: boolean;
  changedAfterAudit: boolean;
}

export interface AuditSummaryView {
  id: string;
  auditedPercent: number;
  claimedPercent: number;
  verifiedPercent: number;
  tasksTotal: number;
  tasksDone: number;
  overclaimedCount: number;
  auditorAgent: string;
  createdAt: string;
  summary: string;
}

export interface AuditView {
  project: ProjectRef;
  latest:
    | (Omit<AuditSummaryView, "id"> & {
        id: string;
        workspaceId: string;
        projectId: string;
        auditorSessionId: string | null;
        items: AuditItemView[];
      })
    | null;
  history: AuditSummaryView[];
  current: {
    claimedPercent: number;
    verifiedPercent: number;
    auditedPercent: number | null;
    deltaVsClaimed: number | null;
    totalWeight: number;
    completedWeight: number;
    counts: ProgressCounts;
  };
  stale: boolean;
  staleReasons: string[];
  changedTaskIds: string[];
  needsAudit: boolean;
}

export interface WorkspaceAuditSummary {
  auditedPercent: number | null;
  projectsAudited: number;
  projectsTotal: number;
  staleProjects: number;
  tasksDone: number;
  tasksTotal: number;
  overclaimed: number;
  lastAuditAt: string | null;
  lastAuditor: string | null;
}

export interface AddGoalResponse {
  goal: Goal;
  checklistTasks?: number;
  dispatched: number;
  coordinatorSessionId: string | null;
  coordinatorAgent: string | null;
  autoGathered: boolean;
  team: TeamView;
}

export interface ProjectDetail {
  project: Project;
  progress: Progress;
  goals: GoalWithProgress[];
  tasks: Task[];
  pendingDecisions: Decision[];
  decisions: Decision[];
  events: ActivityEvent[];
  nextActions: Array<{ taskId: string; title: string; status: TaskStatus }>;
  nextStep: string;
  history: HistoryPoint[];
  sessions: SessionView[];
  team: TeamView;
  audit: AuditView;
}

export interface TrendSeries {
  claimed: number[];
  verified: number[];
}

export interface GoalBrief {
  id: string;
  title: string;
  percent: number;
  verifiedPercent: number;
  taskCount: number;
}

export interface ProjectSummary {
  project: Project;
  progress: Progress;
  pendingDecisions: number;
  lastActivityAt: string | null;
  goals?: GoalBrief[];
  trend?: TrendSeries;
}

export interface ProjectRef {
  slug: string;
  name: string;
}

export interface OverviewDecision extends Decision {
  project: ProjectRef;
}

export interface OverviewEvent extends ActivityEvent {
  project: ProjectRef;
}

export interface BlockedTaskInfo {
  taskId: string;
  title: string;
  reason: string;
  weight: number;
  estimate: string;
  project: ProjectRef;
}

export interface ActivityDay {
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
  audit: WorkspaceAuditSummary;
  pendingDecisions: OverviewDecision[];
  blockedTasks: BlockedTaskInfo[];
  recentActivity: OverviewEvent[];
  activityByDay: ActivityDay[];
  history: HistoryPoint[];
  sessions: SessionsPayload;
  windowDays: number;
  generatedAt: string;
}

export interface ActivityItem extends ActivityEvent {
  project: ProjectRef;
  taskTitle: string | null;
}
