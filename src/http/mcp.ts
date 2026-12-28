import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { OpsError, ackAgentMessage, addGoal, addTask, blockTask, checkDecision, claimNextTask, compactAudit, completeTask, createProject, endSession, getAgentInbox, getAuditView, getProjectDetail, getTeamView, handoffTask, heartbeatSession, joinTeam, linkSubagent, listProjectSummaries, listSessionViews, postUpdate, registerSession, reopenTask, replyToAgentMessage, reportRateLimit, requestAudit, requestDecision, resolveProject, startTask, submitAudit, submitPlan, verifyTask, waitForAgentInbox, waitForDecision, type SessionView } from "../core/ops.ts";
import { planGoalSchema, planTaskSchema, completeTaskSchema, evidenceSchema } from "../core/schemas.ts";
import type { SqlStore } from "../store/sql-store.ts";

export interface McpContext {
  store: SqlStore;
  workspaceId: string;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const SERVER_INFO = { name: "command-center", version: "1.0.0" };

export const MCP_INSTRUCTIONS = [
  "You are connected to Command Center, the source of truth for this project's goals, tasks and progress.",
  "The platform — never you — computes completion percentages from task states. Do not invent or report percentages.",
  "At the start of every session call get_project (omit project when the workspace has only one project). If the workspace has no project yet, call create_project with a name, brief and repoPath (the absolute path of your working directory) written from the codebase or the user's request, then continue with submit_plan.",
  'If project.status is "planning": read the brief and codebase, then call submit_plan with concrete goals and tasks. Each task needs a title, description, acceptance criteria, a relative weight (1 = small, 5 = large) and a rough estimate. Give tasks that must run in order a "key" and list prerequisites in "dependsOn" (task keys). Reference goals by their key. If status is "active", follow nextStep instead of resubmitting the plan.',
  "Workflow: call start_task before working on a task. Call complete_task only when the acceptance criteria are actually met, and include concrete evidence (commit hash, test command/result, file path, URL). If you discover extra work, add_task. If you are blocked, call block_task with the reason. If you need the user's permission or a decision, call request_permission and then stop or work on something else; only the user can resolve it — call wait_for_decision with its decisionId (returns the moment the user answers, up to 120s) or check_decision later to read the answer.",
  "Call post_update for notable findings. Re-read get_project after user responses. Never mark work done that is not done, and never claim evidence you did not produce.",
  "User prompts from the dashboard or paired phone: the user can send you instructions at any time. Call get_inbox (pass project and your sessionId) at the start of every turn and before you stop; when you have nothing else to do and the user may send instructions, call wait_for_inbox (long-polls up to 120s and returns the moment a prompt arrives). Follow the prompt, then call ack_message with the messageId and a short note so the user sees it was handled — also report real progress with the normal task tools. Use reply_message on the messageId for interim progress notes or follow-up questions without closing the prompt (the user sees the thread on the dashboard and phone); ack_message after the work is done.",
  "Sessions & parallel agents: call register_session at session start (agent name/model, project, current taskId) and keep the returned sessionId. Call heartbeat_session when you start or switch tasks, when you resume, and at least every few minutes while working — including while you are running long shell commands, tests or builds (send status 'working') — so the user sees you as actively working instead of just connected. Call list_sessions before picking a task so parallel sessions do not duplicate each other's work. If an API rate limit or quota pauses you, call report_rate_limit (resetAt or retryAfterMinutes, window such as '5-hour window', and a short message) and stop cleanly; call heartbeat_session with status 'working' when you resume. Call end_session when you finish.",
  "Team mode (several agents on one project): call join_team with project, sessionId and an optional role to join the project's team, and team_status to see the roster, coordinator, who owns which task and the ready task pool. Never start a task manually when a team exists: take work atomically with claim_next_task (it long-polls up to waitSeconds, default 0, max 120, and returns a runnable task or claimed:false). If a prompt says you are the team coordinator for a new user goal, break it into concrete tasks with add_task (goal = goalId) — do NOT call submit_plan when tasks/work already exist — tell the team with post_update, then claim_next_task yourself. Complete tasks with complete_task and real evidence. Use handoff_task to pass an in-progress task to a teammate (or omit toSessionId to return it to the pool). add_goal lets you record a new user goal as a separate goal (title, description, priority, targetDate, optional checklist tasks); never duplicate tasks already owned by another session.",
  "Honest AI audit: claimed completion is not proof. When the user or a prompt asks for an honest audit (or you are about to declare a project complete), inspect the real repository/files/tests yourself and call submit_audit with one item per active task: verdict (verified | done | partial | not_done | blocked), an honest percentDone 0-100 against the task's acceptance criteria, findings (what you actually checked and what is missing) and evidence references. The platform computes weighted audited % from your per-task numbers and shows Audited % vs Claimed %. get_audit returns the latest audit, gaps and staleness; request_audit asks another live session (or the team coordinator) to audit. Never inflate an audit — the user relies on it to know what is truly done.",
  "Sub-agents: when you spawn or work with helper agents, link them with link_subagent (existing childSessionId, or agent name to register a new tracked child session, optional project/taskId/role/note). Sub-agents inherit your project and appear nested with subagent counts on the Agents page and Team panel; keep them fresh with heartbeat_session(sessionId, …) and complete their tasks with evidence. Register a sub-agent process directly by passing parentSessionId (and role) to register_session (the stdio wrapper also reads CC_PARENT_SESSION_ID / CC_AGENT_ROLE).",
].join("\n");

const projectArg = z
  .string()
  .max(60)
  .optional()
  .describe("Project slug. Optional when the workspace has exactly one project.");

const schemas = {
  list_projects: z.object({}),
  create_project: z.object({
    name: z.string().min(2).max(120).describe("Project name."),
    brief: z
      .string()
      .max(8000)
      .default("")
      .describe(
        "What the project is, who it is for, must-have features, constraints/stack and definition of done — written from the codebase and the user's request.",
      ),
    slug: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
      .optional()
      .describe("Optional URL-safe slug (lowercase letters, digits, dashes). Generated from the name if omitted."),
    repoPath: z
      .string()
      .max(500)
      .optional()
      .describe(
        "Absolute local path of the repository this project tracks. The local engine uses it to verify commit/file evidence before the user marks tasks verified.",
      ),
  }),
  get_project: z.object({ project: projectArg }),
  get_progress: z.object({ project: projectArg }),
  submit_plan: z.object({
    project: projectArg,
    goals: z.array(planGoalSchema).min(1).max(20),
    tasks: z.array(planTaskSchema).min(1).max(100),
  }),
  add_task: z.object({
    project: projectArg,
    title: z.string().min(2).max(160),
    description: z.string().max(4000).default(""),
    goal: z.string().max(60).optional().describe("Goal id or goal title."),
    acceptance: z.array(z.string().min(1).max(400)).max(12).default([]),
    weight: z.number().positive().max(100).default(1),
    estimate: z.string().max(80).default(""),
  }),
  start_task: z.object({
    project: projectArg,
    taskId: z.string().min(1).max(60),
    owner: z.string().max(60).optional().describe("Optional agent/session label."),
  }),
  complete_task: z.object({
    project: projectArg,
    taskId: z.string().min(1).max(60),
    summary: z.string().min(1).max(1500).describe("What was done and where."),
    evidence: z.array(evidenceSchema).min(1).max(12),
  }),
  verify_task: z.object({
    project: projectArg,
    taskId: z.string().min(1).max(60),
    note: z.string().max(600).optional(),
  }),
  block_task: z.object({
    project: projectArg,
    taskId: z.string().min(1).max(60),
    reason: z.string().min(3).max(800),
  }),
  reopen_task: z.object({
    project: projectArg,
    taskId: z.string().min(1).max(60),
    reason: z.string().max(800).optional(),
  }),
  post_update: z.object({
    project: projectArg,
    message: z.string().min(1).max(2000),
    taskId: z.string().max(60).optional(),
  }),
  request_permission: z.object({
    project: projectArg,
    prompt: z.string().min(3).max(1500).describe("What exactly you need approved/answered, and why."),
    kind: z.enum(["permission", "decision", "question"]).default("permission"),
    taskId: z.string().max(60).optional(),
  }),
  check_decision: z.object({
    decisionId: z.string().min(1).max(60),
  }),
  wait_for_decision: z.object({
    decisionId: z.string().min(1).max(60).describe("The id returned by request_permission."),
    timeoutSeconds: z
      .number()
      .min(0)
      .max(120)
      .optional()
      .describe("How long to wait for the user (default 60, max 120). Returns as soon as they answer."),
  }),
  get_inbox: z.object({
    project: z.string().min(1).max(80).optional().describe("Project slug to scope the inbox (workspace-wide prompts always apply)."),
    sessionId: z.string().min(1).max(80).optional().describe("Your sessionId — also receives prompts sent to that session."),
  }),
  wait_for_inbox: z.object({
    project: z.string().min(1).max(80).optional().describe("Project slug to scope the inbox."),
    sessionId: z.string().min(1).max(80).optional().describe("Your sessionId."),
    timeoutSeconds: z
      .number()
      .min(0)
      .max(120)
      .optional()
      .describe("How long to wait for a prompt (default 60, max 120). Returns the moment one arrives."),
  }),
  ack_message: z.object({
    messageId: z.string().min(1).max(80).describe("The id of the prompt from get_inbox / wait_for_inbox."),
    note: z.string().max(500).optional().describe("Short note shown to the user (what you did about it)."),
  }),
  reply_message: z.object({
    messageId: z.string().min(1).max(80).describe("The id of the prompt from get_inbox / wait_for_inbox."),
    body: z.string().min(1).max(2000).describe("Progress note, partial result or follow-up question shown in the prompt thread."),
  }),
  add_goal: z.object({
    project: projectArg,
    title: z.string().min(2).max(160).describe("Short goal title, e.g. 'Ship team onboarding'."),
    description: z.string().max(2000).default("").describe("What done looks like, constraints, acceptance criteria."),
    priority: z.enum(["low", "normal", "high"]).optional().describe("Goal priority (default normal)."),
    targetDate: z.string().max(10).optional().describe("Optional target date YYYY-MM-DD."),
    checklist: z
      .array(z.string().min(2).max(160))
      .max(30)
      .optional()
      .describe("Optional to-do checklist: each line becomes a real todo task for this goal immediately."),
  }),
  join_team: z.object({
    project: projectArg,
    sessionId: z.string().min(1).max(80).optional().describe("Your sessionId (the wrapper fills this automatically)."),
    role: z.string().max(40).optional().describe("Optional team role label, e.g. 'builder', 'reviewer', 'tester'. The first member becomes coordinator unless a role/coordinator exists."),
  }),
  team_status: z.object({
    project: projectArg,
  }),
  claim_next_task: z.object({
    project: projectArg,
    sessionId: z.string().min(1).max(80).optional().describe("Your sessionId (the wrapper fills this automatically)."),
    waitSeconds: z
      .number()
      .min(0)
      .max(120)
      .optional()
      .describe("Long-poll up to this many seconds for a runnable task to appear (default 0 = return immediately). Use ~90 when a coordinator is still planning."),
    goalId: z.string().max(60).optional().describe("Optional goal id filter — only claim tasks belonging to that goal."),
  }),
  handoff_task: z.object({
    project: projectArg,
    taskId: z.string().min(1).max(60).describe("The in-progress task to hand off or release."),
    sessionId: z.string().min(1).max(80).optional().describe("Your sessionId (the wrapper fills this automatically)."),
    toSessionId: z.string().min(1).max(80).optional().describe("Teammate sessionId to take over the task. Omit to return the task to the shared pool."),
    note: z.string().max(500).optional().describe("Why the handoff / what is left to do."),
  }),
  register_session: z.object({
    agent: z
      .string()
      .min(1)
      .max(80)
      .describe("Agent name and model, e.g. 'Claude Code / claude-sonnet-4.5' or 'OpenCode / gpt-5.2-codex'."),
    project: projectArg,
    taskId: z.string().max(60).optional().describe("Task you are working on now, if known."),
    note: z.string().max(600).optional().describe("What you are about to do."),
    parentSessionId: z
      .string()
      .max(80)
      .optional()
      .describe("Parent session id when this session is a sub-agent (the stdio wrapper also reads CC_PARENT_SESSION_ID)."),
    role: z.string().max(40).optional().describe("Optional session role, e.g. 'subagent', 'reviewer', 'researcher'."),
  }),
  heartbeat_session: z.object({
    sessionId: z.string().min(1).max(60),
    status: z
      .enum(["working", "idle", "waiting", "rate_limited", "stopped"])
      .optional()
      .describe(
        "Current state. Omit to keep the previous status. Send 'working' when you resume after a rate limit; 'stopped' ends the session.",
      ),
    project: z.string().max(60).optional().describe("Project slug to switch the session to."),
    taskId: z.string().max(60).optional().describe("Task id you are working on now."),
    note: z.string().max(600).optional().describe("Short status note shown on the dashboard."),
    rateLimitResetAt: z
      .string()
      .max(60)
      .optional()
      .describe("With status rate_limited: ISO 8601 time when the limit resets."),
    rateLimitWindow: z
      .string()
      .max(60)
      .optional()
      .describe("With status rate_limited: quota window, e.g. '5-hour window' or '24-hour window'."),
  }),
  report_rate_limit: z.object({
    sessionId: z.string().max(60).optional().describe("Your sessionId from register_session (recommended)."),
    project: projectArg,
    agent: z.string().max(80).optional().describe("Agent name/model if you have no sessionId yet."),
    resetAt: z.string().max(60).optional().describe("ISO 8601 time when the limit resets, if known."),
    retryAfterMinutes: z
      .number()
      .positive()
      .max(43200)
      .optional()
      .describe("Minutes until the limit resets, if you know that instead of a timestamp."),
    window: z.string().max(60).optional().describe("Quota window, e.g. '5-hour window', '24-hour window'."),
    message: z
      .string()
      .max(600)
      .optional()
      .describe("Short note for the user about what stopped and what will resume."),
  }),
  end_session: z.object({
    sessionId: z.string().min(1).max(60),
    summary: z.string().max(600).optional().describe("Final note: what this session finished or left behind."),
  }),
  list_sessions: z.object({
    project: projectArg,
    includeStopped: z.boolean().optional().describe("Also return ended sessions."),
  }),
  submit_audit: z.object({
    project: projectArg,
    summary: z.string().min(3).max(2000).describe("Short honest summary of what you inspected and what you found."),
    sessionId: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("Your sessionId as auditor (the stdio wrapper fills this automatically; omit for 'AI auditor')."),
    items: z
      .array(
        z.object({
          taskId: z.string().min(1).max(60).describe("Task id from get_project."),
          verdict: z
            .enum(["verified", "done", "partial", "not_done", "blocked"])
            .describe("verified/done = genuinely complete (forced 100%); partial = some real progress; not_done = nothing real (forced 0%); blocked = cannot proceed."),
          percentDone: z
            .number()
            .min(0)
            .max(100)
            .describe("Honest completion of this task in reality, 0-100, judged against its acceptance criteria (done/verified are forced to 100, not_done to 0)."),
          findings: z.string().max(2000).default("").describe("What you actually checked, what exists, what is missing or fake."),
          evidence: z.array(z.string().min(1).max(300)).max(12).default([]).describe("Concrete references you verified: file path, test command/result, line, URL."),
        }),
      )
      .min(1)
      .max(300)
      .describe("One item for EVERY non-cancelled task in the project."),
  }),
  get_audit: z.object({
    project: projectArg,
    historyLimit: z.number().min(1).max(20).optional().describe("How many previous audits to list (default 8)."),
  }),
  request_audit: z.object({
    project: projectArg,
    auditorSessionId: z
      .string()
      .max(80)
      .optional()
      .describe("Optional live session to run the audit. Omit to auto-pick: team coordinator → idle member → working member → any live session."),
  }),
  link_subagent: z.object({
    parentSessionId: z
      .string()
      .max(80)
      .optional()
      .describe("Parent session (the stdio wrapper fills this with your session automatically)."),
    childSessionId: z
      .string()
      .max(80)
      .optional()
      .describe("An existing live session to link as your sub-agent. Omit to create a new tracked sub-agent session (then agent is required)."),
    agent: z.string().max(80).optional().describe("Name of a new tracked sub-agent session, e.g. 'Claude Code subagent / Explore'."),
    project: projectArg,
    taskId: z.string().max(60).optional().describe("Optional task the sub-agent works on (todo tasks are claimed/started for it)."),
    role: z.string().max(40).optional().describe("Sub-agent role label, e.g. 'subagent', 'reviewer', 'tester', 'researcher'."),
    note: z.string().max(600).optional().describe("What the sub-agent is doing."),
  }),
} as const;

type ToolName = keyof typeof schemas;

function jsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const out = zodToJsonSchema(schema, { $refStrategy: "none" }) as Record<string, unknown>;
  delete out.$schema;
  return out;
}

function schemaBuilder(schema: z.ZodTypeAny): Record<string, unknown> {
  return jsonSchema(schema);
}

const TOOL_META: Array<{
  name: ToolName;
  description: string;
}> = [
  {
    name: "list_projects",
    description:
      "List all projects in the workspace with computed progress (percent, verifiedPercent), remaining task count and pending decisions. Start here if you don't know the project slug.",
  },
  {
    name: "create_project",
    description:
      "Create a new project in this workspace with a name, brief, optional slug and optional repoPath (absolute local path of the working directory, so the local engine can verify evidence later). Use it only when the workspace has no project that fits the codebase or the user's request; then call submit_plan to populate it. The brief is what future sessions will read, so make it specific and end with a definition of done.",
  },
  {
    name: "get_project",
    description:
      "Read the project brief, status, goals, tasks with ids/acceptance criteria, pending decisions, recent activity, computed progress and nextStep. Call this first in every session.",
  },
  {
    name: "get_progress",
    description:
      "Compact computed progress for one project: weighted percent claimed done, verified percent, counts, remaining tasks and nextStep.",
  },
  {
    name: "submit_plan",
    description:
      "Submit the initial plan while project.status is 'planning'. Goals have a local key and title; each task references a goal key and includes description, acceptance criteria, weight (relative size, 1-5) and estimate. Tasks may include a key and dependsOn (keys of tasks that must finish first); the server rejects unknown references and cycles, blocks start_task until dependencies are done, and leaves dependent tasks out of nextActions. The platform turns this into tracked tasks and computes all progress. Only allowed before work starts; use add_task for later additions.",
  },
  {
    name: "add_task",
    description:
      "Add a newly discovered task to an existing project. Provide title, description, acceptance criteria, weight and optional goal id/title.",
  },
  {
    name: "start_task",
    description: "Mark a todo task as in_progress before you begin working on it.",
  },
  {
    name: "complete_task",
    description:
      "Mark a task as done (claimed, not yet verified). Only call when acceptance criteria are met. Requires a summary and at least one concrete evidence item (commit, test, file, url, note). The platform records it as claimed done and moves progress; a separate verify_task marks it verified.",
  },
  {
    name: "verify_task",
    description:
      "Mark a done (claimed) task as verified after checking its evidence and result. Only valid for tasks in 'done' status.",
  },
  {
    name: "block_task",
    description: "Mark a todo or in_progress task as blocked and record the reason.",
  },
  {
    name: "reopen_task",
    description:
      "Move a blocked, done, verified or in_progress task back to todo (e.g. after user feedback or a failed check).",
  },
  {
    name: "post_update",
    description:
      "Post a short progress note, finding or decision to the project activity feed. This does not change task status.",
  },
  {
    name: "request_permission",
    description:
      "Ask the user for permission, a decision, or an answer to a question. Creates a pending request shown on the dashboard. An agent can NEVER resolve its own request; call check_decision to see whether the user answered.",
  },
  {
    name: "check_decision",
    description:
      "Check whether the user has resolved a request created by request_permission. Returns status (pending/approved/denied/answered) and response.",
  },
  {
    name: "wait_for_decision",
    description:
      "Long-poll a request created by request_permission: returns the moment the user clicks Approve / Deny / Send answer in the dashboard or paired phone (up to timeoutSeconds, default 60, max 120), so you can continue immediately. If status is still 'pending' when it returns, keep doing other work or stop and tell the user what you asked.",
  },
  {
    name: "get_inbox",
    description:
      "Read user prompts/instructions sent from the dashboard or paired phone (pending ones are marked delivered). Pass project and your sessionId (the wrapper fills sessionId automatically). Workspace-wide prompts always apply. Call at the start of every turn and before you stop.",
  },
  {
    name: "wait_for_inbox",
    description:
      "Long-poll for a user prompt: returns the moment the user sends an instruction from the dashboard or phone (up to timeoutSeconds, default 60, max 120). Use when you are idle/waiting between steps.",
  },
  {
    name: "ack_message",
    description:
      "Mark a user prompt from get_inbox / wait_for_inbox as handled, with an optional short note shown to the user on the dashboard and phone.",
  },
  {
    name: "reply_message",
    description:
      "Post a structured reply/update on a user prompt (thread note) without marking it handled — use it for interim progress, a partial result or a follow-up question; the user sees it immediately in the prompt thread and as an activity event. Call ack_message when the prompt is fully handled.",
  },
  {
    name: "register_session",
    description:
      "Register this agent session so the user and other parallel sessions can see who is working on what. Call once at session start with your agent name/model and optional project/taskId/note. Returns a sessionId — reuse it in heartbeat_session, report_rate_limit and end_session. Call list_sessions before picking a task so two sessions do not duplicate work.",
  },
  {
    name: "heartbeat_session",
    description:
      "Heartbeat your session: keeps it live, updates status (working/idle/waiting/rate_limited), current project/task and note. Call when you start or switch tasks, when you resume after a rate limit, and at least every few minutes while working. status 'stopped' ends the session; sending 'working' clears rate-limit fields.",
  },
  {
    name: "report_rate_limit",
    description:
      "Report that an API rate limit or usage quota has paused your work. The dashboard shows 'progress paused — rate limited' with the reset time and quota window, so the user and other sessions know why nothing moves. Provide sessionId (or agent + project), resetAt (ISO 8601) or retryAfterMinutes, window (e.g. '5-hour window', '24-hour window') and a short message. When the limit resets, call heartbeat_session with status 'working'.",
  },
  {
    name: "end_session",
    description: "End your session when you finish; the summary becomes a final note on the session.",
  },
  {
    name: "list_sessions",
    description:
      "List agent sessions in the workspace: who is working, on which project and task, status and any rate limits. Use it to coordinate with other parallel sessions.",
  },
  {
    name: "add_goal",
    description:
      "Add a new goal to a project without submitting a plan. Use this to record a goal the user asked for (or that you discovered) before creating tasks for it with add_task (goal = goal id). Works alongside existing goals/tasks.",
  },
  {
    name: "join_team",
    description:
      "Join this project's agent team: moves your session onto the project, sets your role (optional) and returns the project brief, nextStep, open tasks and team roster. The first member becomes coordinator; if a prompt tells you that you are the coordinator, keep that role. Call once when a prompt asks you to work with a team on a project.",
  },
  {
    name: "team_status",
    description:
      "See a project's team: coordinator, members (agent, status, role, current task), other live sessions on other projects, the ready task pool (unclaimed todo tasks whose dependencies are done) and task counts. Use it before claiming work so you never duplicate a task another session owns.",
  },
  {
    name: "claim_next_task",
    description:
      "Atomically claim the next runnable task on a project for your session: picks a todo task whose dependencies are done (unowned first, then plan order), marks it in_progress with you as owner, links it to your session and returns its description + acceptance criteria. Long-polls up to waitSeconds (max 120) when no task is ready yet (e.g. while the coordinator is splitting a new goal). Returns claimed:false with a reason if nothing is available. When finished, call claim_next_task again for more work.",
  },
  {
    name: "handoff_task",
    description:
      "Hand off an in-progress task to a teammate session (toSessionId; they get a prompt with the task + note and become owner), or omit toSessionId to return the task to the shared todo pool. Use when you are blocked, a better-suited teammate is free, or priorities changed. The receiving session must not already be working on another task.",
  },
  {
    name: "request_audit",
    description:
      "Ask a live agent to run an honest AI audit of a project: queues a detailed audit prompt to the auditor (or auto-picks coordinator → idle member → working member → any live session) asking it to inspect the real files/tests and call submit_audit. Use when the user asks how much is REALLY done, or before trusting claimed completion.",
  },
  {
    name: "submit_audit",
    description:
      "Submit the result of an honest AI audit: summary + one item per active task with verdict (verified/done/partial/not_done/blocked), honest percentDone 0-100 against acceptance criteria, findings (what you actually checked / what is missing) and evidence references. The platform computes weighted Audited % from your per-task assessments and compares it with Claimed % — never inflate.",
  },
  {
    name: "get_audit",
    description:
      "Read the latest honest AI audit for a project: audited % vs claimed/verified %, how many tasks are really complete, over-claimed tasks, per-task verdicts/findings, audit history, and whether the audit is stale because tasks/goals changed since. Also embedded as `audit` in get_project.",
  },
  {
    name: "link_subagent",
    description:
      "Track a helper agent under your session: pass an existing live childSessionId to link it, or pass agent (and optional project/taskId/role/note) to register a new tracked sub-agent session. Optionally assign a todo/in-progress task (todo tasks are atomically claimed and started for the child). Sub-agents appear nested on the Agents page and Team panel with counts; use heartbeat_session(sessionId) to keep a tracked child live.",
  },
];

function parseArgs<T extends z.ZodTypeAny>(schema: T, args: unknown): z.infer<T> {
  try {
    return schema.parse(args ?? {});
  } catch (err) {
    if (err && typeof err === "object" && "issues" in err) {
      const issues = (err as { issues: Array<{ path: Array<string | number>; message: string }> })
        .issues;
      const msg = issues
        .slice(0, 8)
        .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
        .join("; ");
      throw new OpsError(400, `Invalid arguments: ${msg}`);
    }
    throw err;
  }
}

function compactEvent(e: {
  id: number;
  type: string;
  actor: string;
  message: string;
  taskId: string | null;
  createdAt: string;
}) {
  return {
    id: e.id,
    type: e.type,
    actor: e.actor,
    message: e.message,
    taskId: e.taskId,
    createdAt: e.createdAt,
  };
}

function compactSession(s: SessionView) {
  return {
    sessionId: s.id,
    agent: s.agent,
    status: s.status,
    project: s.project?.slug ?? null,
    taskId: s.taskId,
    taskTitle: s.taskTitle,
    goalTitle: s.goalTitle,
    note: s.statusMessage,
    rateLimitUntil: s.rateLimitUntil,
    rateLimitWindow: s.rateLimitWindow,
    rateLimitActive: s.rateLimitActive,
    rateLimitExpired: s.rateLimitExpired,
    isStale: s.isStale,
    lastSeenAt: s.lastSeenAt,
    parentSessionId: s.parentSessionId,
    parentAgent: s.parentAgent,
    isSubagent: Boolean(s.parentSessionId),
    subagentCount: s.subagentCount,
    role: s.role,
  };
}

async function agentView(ctx: McpContext, projectSlug: string | undefined) {
  const project = await resolveProject(ctx.store, ctx.workspaceId, projectSlug);
  const [detail, sessionData, team, audit] = await Promise.all([
    getProjectDetail(ctx.store, ctx.workspaceId, project.slug),
    listSessionViews(ctx.store, ctx.workspaceId),
    getTeamView(ctx.store, ctx.workspaceId, project.slug),
    compactAudit(ctx.store, ctx.workspaceId, project),
  ]);
  return {
    project: detail.project,
    progress: detail.progress,
    nextStep: detail.nextStep,
    team,
    audit,
    goals: detail.goals.map((g) => ({
      id: g.id,
      title: g.title,
      description: g.description,
      taskCount: g.taskCount,
      progress: g.progress,
    })),
    tasks: detail.tasks,
    nextActions: detail.nextActions,
    pendingDecisions: detail.pendingDecisions,
    recentDecisions: detail.decisions
      .filter((d) => d.status !== "pending")
      .slice(0, 8)
      .map((d) => ({
        id: d.id,
        kind: d.kind,
        prompt: d.prompt,
        status: d.status,
        response: d.response,
        resolvedAt: d.resolvedAt,
      })),
    recentActivity: detail.events.slice(0, 25).map(compactEvent),
    sessions: {
      summary: sessionData.summary,
      items: sessionData.sessions.slice(0, 20).map(compactSession),
    },
  };
}

async function runTool(
  ctx: McpContext,
  name: string,
  rawArgs: unknown,
): Promise<unknown> {
  const { store, workspaceId } = ctx;
  switch (name) {
    case "list_projects": {
      parseArgs(schemas.list_projects, rawArgs);
      const summaries = await listProjectSummaries(store, workspaceId);
      return {
        projects: summaries.map((s) => ({
          slug: s.project.slug,
          name: s.project.name,
          status: s.project.status,
          brief: s.project.brief.slice(0, 400),
          percent: s.progress.percent,
          verifiedPercent: s.progress.verifiedPercent,
          remaining: s.progress.remaining,
          totalTasks: s.progress.totalTasks,
          counts: s.progress.counts,
          pendingDecisions: s.pendingDecisions,
          lastActivityAt: s.lastActivityAt,
        })),
        ...(summaries.length === 0
          ? {
              hint: "No projects yet. Call create_project with a name and a brief written from the codebase or the user's request, then call submit_plan.",
            }
          : {}),
      };
    }
    case "create_project": {
      const args = parseArgs(schemas.create_project, rawArgs);
      const project = await createProject(store, workspaceId, {
        name: args.name,
        brief: args.brief,
        slug: args.slug,
        repoPath: args.repoPath,
      });
      return {
        project: {
          id: project.id,
          slug: project.slug,
          name: project.name,
          status: project.status,
          brief: project.brief,
        },
        nextStep:
          "Project created. Explore the codebase, then call submit_plan with goals and weighted tasks (acceptance criteria, weight 1-5, rough estimate).",
      };
    }
    case "get_project": {
      const args = parseArgs(schemas.get_project, rawArgs);
      return agentView(ctx, args.project);
    }
    case "get_progress": {
      const args = parseArgs(schemas.get_progress, rawArgs);
      const project = await resolveProject(store, workspaceId, args.project);
      const detail = await getProjectDetail(store, workspaceId, project.slug);
      return {
        project: { slug: detail.project.slug, name: detail.project.name, status: detail.project.status },
        progress: detail.progress,
        pendingDecisions: detail.pendingDecisions.length,
        nextActions: detail.nextActions,
        nextStep: detail.nextStep,
      };
    }
    case "submit_plan": {
      const args = parseArgs(schemas.submit_plan, rawArgs);
      const detail = await submitPlan(store, workspaceId, args.project ?? "", {
        goals: args.goals,
        tasks: args.tasks,
      });
      return {
        project: detail.project.slug,
        status: detail.project.status,
        goals: detail.goals.map((g, i) => ({
          id: g.id,
          key: i < args.goals.length ? args.goals[i].key : undefined,
          title: g.title,
        })),
        tasks: detail.tasks.map((t) => ({ id: t.id, title: t.title, status: t.status })),
        progress: detail.progress,
        nextStep: detail.nextStep,
      };
    }
    case "add_task": {
      const args = parseArgs(schemas.add_task, rawArgs);
      const project = await resolveProject(store, workspaceId, args.project);
      const res = await addTask(store, workspaceId, project.slug, {
        title: args.title,
        description: args.description,
        goal: args.goal,
        acceptance: args.acceptance,
        weight: args.weight,
        estimate: args.estimate,
      });
      return res;
    }
    case "start_task": {
      const args = parseArgs(schemas.start_task, rawArgs);
      const project = await resolveProject(store, workspaceId, args.project);
      return startTask(store, workspaceId, project.slug, args.taskId, args.owner);
    }
    case "complete_task": {
      const args = parseArgs(schemas.complete_task, rawArgs);
      const project = await resolveProject(store, workspaceId, args.project);
      return completeTask(store, workspaceId, project.slug, args.taskId, {
        summary: args.summary,
        evidence: args.evidence,
      });
    }
    case "verify_task": {
      const args = parseArgs(schemas.verify_task, rawArgs);
      const project = await resolveProject(store, workspaceId, args.project);
      return verifyTask(store, workspaceId, project.slug, args.taskId, "agent", args.note);
    }
    case "block_task": {
      const args = parseArgs(schemas.block_task, rawArgs);
      const project = await resolveProject(store, workspaceId, args.project);
      return blockTask(store, workspaceId, project.slug, args.taskId, args.reason);
    }
    case "reopen_task": {
      const args = parseArgs(schemas.reopen_task, rawArgs);
      const project = await resolveProject(store, workspaceId, args.project);
      return reopenTask(store, workspaceId, project.slug, args.taskId, args.reason);
    }
    case "post_update": {
      const args = parseArgs(schemas.post_update, rawArgs);
      const project = await resolveProject(store, workspaceId, args.project);
      return postUpdate(store, workspaceId, project.slug, args.message, args.taskId);
    }
    case "request_permission": {
      const args = parseArgs(schemas.request_permission, rawArgs);
      const project = await resolveProject(store, workspaceId, args.project);
      return requestDecision(store, workspaceId, project.slug, {
        kind: args.kind,
        prompt: args.prompt,
        taskId: args.taskId,
      });
    }
    case "check_decision": {
      const args = parseArgs(schemas.check_decision, rawArgs);
      return checkDecision(store, workspaceId, args.decisionId);
    }
    case "wait_for_decision": {
      const args = parseArgs(schemas.wait_for_decision, rawArgs);
      return waitForDecision(store, workspaceId, args.decisionId, args.timeoutSeconds);
    }
    case "get_inbox": {
      const args = parseArgs(schemas.get_inbox, rawArgs);
      return getAgentInbox(store, workspaceId, { project: args.project ?? null, sessionId: args.sessionId ?? null });
    }
    case "wait_for_inbox": {
      const args = parseArgs(schemas.wait_for_inbox, rawArgs);
      return waitForAgentInbox(store, workspaceId, {
        project: args.project ?? null,
        sessionId: args.sessionId ?? null,
        timeoutSeconds: args.timeoutSeconds,
      });
    }
    case "ack_message": {
      const args = parseArgs(schemas.ack_message, rawArgs);
      return ackAgentMessage(store, workspaceId, args.messageId, args.note);
    }
    case "reply_message": {
      const args = parseArgs(schemas.reply_message, rawArgs);
      return replyToAgentMessage(store, workspaceId, { messageId: args.messageId, body: args.body });
    }
    case "add_goal": {
      const args = parseArgs(schemas.add_goal, rawArgs);
      const result = await addGoal(store, workspaceId, args.project ?? "", {
        title: args.title,
        description: args.description,
        priority: args.priority,
        targetDate: args.targetDate,
        checklist: args.checklist ?? [],
        swarm: false,
        actor: "agent",
      });
      return {
        goal: result.goal,
        checklistTasks: result.checklistTasks,
        project: result.team.project,
        nextStep:
          result.checklistTasks > 0
            ? `Goal added with id "${result.goal.id}" and ${result.checklistTasks} checklist task(s) already in the todo pool. Add any missing tasks with add_task (goal: goal id); teammates can claim_next_task the checklist right away.`
            : `Goal added with id "${result.goal.id}". Add tasks for it with add_task (goal: goal id), then claim_next_task for yourself or tell teammates via post_update.`,
      };
    }
    case "join_team": {
      const args = parseArgs(schemas.join_team, rawArgs);
      return joinTeam(store, workspaceId, args.project ?? "", {
        sessionId: args.sessionId ?? "",
        role: args.role,
      });
    }
    case "team_status": {
      const args = parseArgs(schemas.team_status, rawArgs);
      return getTeamView(store, workspaceId, args.project);
    }
    case "claim_next_task": {
      const args = parseArgs(schemas.claim_next_task, rawArgs);
      return claimNextTask(store, workspaceId, args.project ?? "", {
        sessionId: args.sessionId ?? "",
        waitSeconds: args.waitSeconds,
        goalId: args.goalId ?? null,
      });
    }
    case "handoff_task": {
      const args = parseArgs(schemas.handoff_task, rawArgs);
      return handoffTask(store, workspaceId, args.project ?? "", {
        taskId: args.taskId,
        fromSessionId: args.sessionId ?? null,
        toSessionId: args.toSessionId ?? null,
        note: args.note,
      });
    }
    case "submit_audit": {
      const args = parseArgs(schemas.submit_audit, rawArgs);
      const res = await submitAudit(store, workspaceId, args.project ?? "", {
        summary: args.summary,
        auditorSessionId: args.sessionId ?? null,
        items: args.items,
      });
      const a = res.audit;
      return {
        auditId: a.id,
        auditedPercent: a.auditedPercent,
        claimedPercent: a.claimedPercent,
        verifiedPercent: a.verifiedPercent,
        deltaVsClaimed: Math.round((a.auditedPercent - a.claimedPercent) * 10) / 10,
        tasksTotal: a.tasksTotal,
        tasksDone: a.tasksDone,
        overclaimedCount: a.overclaimedCount,
        auditor: a.auditorAgent,
        summary: a.summary,
        findings: a.items
          .filter((i) => i.percentDone < 100 || i.findings)
          .map((i) => ({ taskId: i.taskId, title: i.title, verdict: i.verdict, percentDone: i.percentDone, findings: i.findings })),
        nextStep:
          a.overclaimedCount > 0
            ? `${a.overclaimedCount} task(s) were claimed done/verified but are not really complete. Report this honestly to the user; reopen or keep working on those tasks if asked.`
            : "Audit recorded. Report the honest completion to the user; the dashboard now shows Audited % vs Claimed %.",
      };
    }
    case "get_audit": {
      const args = parseArgs(schemas.get_audit, rawArgs);
      return getAuditView(store, workspaceId, args.project, args.historyLimit);
    }
    case "request_audit": {
      const args = parseArgs(schemas.request_audit, rawArgs);
      return requestAudit(store, workspaceId, args.project ?? "", {
        sessionId: args.auditorSessionId ?? null,
        requestedBy: "agent",
      });
    }
    case "link_subagent": {
      const args = parseArgs(schemas.link_subagent, rawArgs);
      return linkSubagent(store, workspaceId, {
        parentSessionId: args.parentSessionId ?? "",
        childSessionId: args.childSessionId ?? null,
        agent: args.agent,
        project: args.project ?? null,
        taskId: args.taskId ?? null,
        role: args.role,
        note: args.note,
      });
    }
    case "register_session": {
      const args = parseArgs(schemas.register_session, rawArgs);
      return registerSession(store, workspaceId, {
        agent: args.agent,
        project: args.project,
        taskId: args.taskId,
        note: args.note,
        parentSessionId: args.parentSessionId,
        role: args.role,
      });
    }
    case "heartbeat_session": {
      const args = parseArgs(schemas.heartbeat_session, rawArgs);
      return heartbeatSession(store, workspaceId, {
        sessionId: args.sessionId,
        status: args.status,
        project: args.project,
        taskId: args.taskId,
        note: args.note,
        rateLimitResetAt: args.rateLimitResetAt,
        rateLimitWindow: args.rateLimitWindow,
      });
    }
    case "report_rate_limit": {
      const args = parseArgs(schemas.report_rate_limit, rawArgs);
      return reportRateLimit(store, workspaceId, {
        sessionId: args.sessionId,
        project: args.project,
        agent: args.agent,
        resetAt: args.resetAt,
        retryAfterMinutes: args.retryAfterMinutes,
        window: args.window,
        message: args.message,
      });
    }
    case "end_session": {
      const args = parseArgs(schemas.end_session, rawArgs);
      return endSession(store, workspaceId, args.sessionId, args.summary);
    }
    case "list_sessions": {
      const args = parseArgs(schemas.list_sessions, rawArgs);
      const data = await listSessionViews(store, workspaceId, {
        projectSlug: args.project?.trim().toLowerCase() || undefined,
        includeStopped: args.includeStopped === true,
      });
      return { summary: data.summary, sessions: data.sessions.map(compactSession) };
    }
    default:
      throw new Error(`__UNKNOWN_TOOL__:${name}`);
  }
}

export const TOOL_DEFINITIONS = TOOL_META.map((t) => ({
  name: t.name,
  description: t.description,
  inputSchema: schemaBuilder(schemas[t.name]),
}));

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Stateless MCP (Streamable HTTP, JSON responses) message handler. */
export async function handleMcpMessage(
  ctx: McpContext,
  message: JsonRpcMessage,
): Promise<JsonRpcResponse | null> {
  const isNotification = !("id" in message) || message.id === undefined;
  const id = isNotification ? null : (message.id ?? null);
  const method = message.method;

  if (!method) {
    return isNotification ? null : rpcError(id, -32600, "Invalid Request: missing method");
  }

  if (isNotification) {
    // notifications/initialized, notifications/cancelled, etc. — nothing to do.
    return null;
  }

  switch (method) {
    case "initialize": {
      const params = (message.params ?? {}) as { protocolVersion?: string };
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: MCP_INSTRUCTIONS,
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: TOOL_DEFINITIONS } };
    case "tools/call": {
      const params = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
      if (typeof params.name !== "string") {
        return rpcError(id, -32602, "Invalid params: tool name is required");
      }
      if (!(params.name in schemas) || !TOOL_DEFINITIONS.some((t) => t.name === params.name)) {
        return rpcError(id, -32602, `Unknown tool: ${params.name}`);
      }
      try {
        const result = await runTool(ctx, params.name, params.arguments);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            isError: false,
          },
        };
      } catch (err) {
        if (err instanceof OpsError) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: `Error: ${err.message}` }],
              isError: true,
            },
          };
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.startsWith("__UNKNOWN_TOOL__:")) {
          return rpcError(id, -32602, `Unknown tool: ${msg.split(":")[1]}`);
        }
        console.error("[command-center] tool error", err);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: `Internal error: ${msg}` }],
            isError: true,
          },
        };
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

export async function handleMcpPayload(
  ctx: McpContext,
  payload: unknown,
): Promise<{ status: number; body: unknown }> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return {
        status: 200,
        body: rpcError(null, -32600, "Invalid Request: empty batch"),
      };
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of payload) {
      if (!item || typeof item !== "object") {
        responses.push(rpcError(null, -32600, "Invalid Request"));
        continue;
      }
      const res = await handleMcpMessage(ctx, item as JsonRpcMessage);
      if (res) responses.push(res);
    }
    if (responses.length === 0) return { status: 202, body: null };
    return { status: 200, body: responses };
  }
  if (!payload || typeof payload !== "object") {
    return { status: 200, body: rpcError(null, -32600, "Invalid Request") };
  }
  const res = await handleMcpMessage(ctx, payload as JsonRpcMessage);
  if (!res) return { status: 202, body: null };
  return { status: 200, body: res };
}
