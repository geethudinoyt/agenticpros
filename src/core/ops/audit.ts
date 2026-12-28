import { computeProgress } from "../progress.ts";
import type { AuditItem, AuditVerdict, Goal, ProgressAudit, Project, Task } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { OpsError, nowIso, uid } from "./base.ts";
import { event, resolveProject } from "./projects.ts";
import { getTeamView } from "./team.ts";
import { sendAgentPrompt } from "./messages.ts";

const VERDICTS: AuditVerdict[] = ["verified", "done", "partial", "not_done", "blocked"];

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export interface AuditItemView extends AuditItem {
  currentStatus: Task["status"] | "removed";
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
  project: { slug: string; name: string };
  latest: (Omit<ProgressAudit, "items"> & { items: AuditItemView[] }) | null;
  history: AuditSummaryView[];
  current: {
    claimedPercent: number;
    verifiedPercent: number;
    auditedPercent: number | null;
    deltaVsClaimed: number | null;
    totalWeight: number;
    completedWeight: number;
    counts: { todo: number; in_progress: number; blocked: number; done: number; verified: number; cancelled: number };
  };
  stale: boolean;
  staleReasons: string[];
  changedTaskIds: string[];
  needsAudit: boolean;
}

function summarizeAudit(a: ProgressAudit): AuditSummaryView {
  return {
    id: a.id,
    auditedPercent: a.auditedPercent,
    claimedPercent: a.claimedPercent,
    verifiedPercent: a.verifiedPercent,
    tasksTotal: a.tasksTotal,
    tasksDone: a.tasksDone,
    overclaimedCount: a.overclaimedCount,
    auditorAgent: a.auditorAgent,
    createdAt: a.createdAt,
    summary: a.summary,
  };
}

/** Latest audit + honest-vs-claimed comparison + whether the audit is stale after later task changes. */
export async function getAuditView(
  store: SqlStore,
  workspaceId: string,
  slug: string | undefined,
  historyLimit = 8,
): Promise<AuditView> {
  const project = await resolveProject(store, workspaceId, slug);
  const [tasks, goals, audits] = await Promise.all([
    store.listTasks(project.id),
    store.listGoals(project.id),
    store.listAudits(project.id, Math.max(1, Math.min(20, Math.floor(Number(historyLimit) || 8)))),
  ]);
  const progress = computeProgress(tasks);
  const latestRaw = audits[0] ?? null;
  const activeTasks = tasks.filter((t) => t.status !== "cancelled");
  const taskById = new Map(tasks.map((t) => [t.id, t]));

  let latest: AuditView["latest"] = null;
  let staleReasons: string[] = [];
  const changedTaskIds: string[] = [];

  if (latestRaw) {
    const auditedIds = new Set(latestRaw.items.map((i) => i.taskId));
    for (const t of tasks) {
      const audited = auditedIds.has(t.id);
      if (!audited || t.updatedAt > latestRaw.createdAt) changedTaskIds.push(t.id);
    }
    if (changedTaskIds.length > 0) {
      staleReasons.push(`${changedTaskIds.length} task${changedTaskIds.length === 1 ? "" : "s"} changed or added since the audit`);
    }
    const removed = latestRaw.items.filter((i) => !taskById.has(i.taskId));
    if (removed.length > 0) staleReasons.push(`${removed.length} audited task${removed.length === 1 ? "" : "s"} were removed`);
    const newGoals = goals.filter((g) => g.createdAt > latestRaw.createdAt);
    if (newGoals.length > 0) staleReasons.push(`${newGoals.length} new goal${newGoals.length === 1 ? "" : "s"} added since the audit`);
    latest = {
      ...latestRaw,
      items: latestRaw.items.map((item) => {
        const current = taskById.get(item.taskId);
        return {
          ...item,
          currentStatus: current ? current.status : "removed",
          statusChanged: !current || current.status !== item.statusAtAudit,
          changedAfterAudit: !current || current.updatedAt > latestRaw.createdAt,
        };
      }),
    };
  } else if (activeTasks.length > 0) {
    staleReasons = ["No audit has been run for this project yet"];
  }

  return {
    project: { slug: project.slug, name: project.name },
    latest,
    history: audits.map(summarizeAudit),
    current: {
      claimedPercent: progress.percent,
      verifiedPercent: progress.verifiedPercent,
      auditedPercent: latestRaw ? latestRaw.auditedPercent : null,
      deltaVsClaimed: latestRaw ? round1(latestRaw.auditedPercent - progress.percent) : null,
      totalWeight: progress.totalWeight,
      completedWeight: progress.completedWeight,
      counts: progress.counts,
    },
    stale: staleReasons.length > 0,
    staleReasons,
    changedTaskIds,
    needsAudit: !latestRaw || staleReasons.length > 0,
  };
}

/** Build the audit prompt + target selection and queue it in the chosen agent's inbox. */
export async function requestAudit(
  store: SqlStore,
  workspaceId: string,
  slug: string | undefined,
  input: { sessionId?: string | null; requestedBy?: "user" | "agent" } = {},
): Promise<{ project: { slug: string; name: string }; sessionId: string; agent: string; messageId: string; auditTaskCount: number }> {
  const project = await resolveProject(store, workspaceId, slug);
  const [sessions, tasks] = await Promise.all([
    store.listSessionsForWorkspace(workspaceId, 400),
    store.listTasks(project.id),
  ]);
  const live = sessions.filter((s) => s.status !== "stopped");
  if (live.length === 0) {
    throw new OpsError(
      409,
      "No live agent session is connected to run the audit. Connect an agent with the Command Center MCP (or open a session) first — its own AI will inspect the project.",
    );
  }
  let target = input.sessionId ? live.find((s) => s.id === input.sessionId!.trim()) ?? null : null;
  if (input.sessionId && !target) {
    throw new OpsError(404, `Session "${input.sessionId}" not found or already ended.`);
  }
  if (target && target.status === "rate_limited") {
    throw new OpsError(409, `${target.agent} is paused by a rate limit. Pick another live session or wait for the limit to reset.`);
  }
  if (!target) {
    const available = live.filter((s) => s.status !== "rate_limited");
    if (available.length === 0) {
      throw new OpsError(409, "Every live agent session is paused by a rate limit. Wait for one to resume, then request the audit again.");
    }
    const team = await getTeamView(store, workspaceId, project.slug);
    const onProject = available.filter((s) => s.projectId === project.id);
    const coordinator = team.coordinatorSessionId ? available.find((s) => s.id === team.coordinatorSessionId) : null;
    const idleOnProject = onProject.find((s) => s.status === "idle" || s.status === "waiting");
    const workingOnProject = onProject.find((s) => s.status === "working");
    target = coordinator ?? idleOnProject ?? workingOnProject ?? onProject[0] ?? available[0];
  }
  const activeCount = tasks.filter((t) => t.status !== "cancelled").length;
  if (activeCount === 0) {
    throw new OpsError(409, "This project has no active tasks to audit yet. Add a plan or goal with tasks first.");
  }
  const body = [
    `Honest AI audit requested for project "${project.name}" (slug "${project.slug}").`,
    `The user wants to know how much of this project is ACTUALLY done in reality — do not trust claimed status, summaries or other agents' notes. Use your own inspection to verify.`,
    `1. Call get_project with project "${project.slug}" and get_audit to see all goals, tasks, acceptance criteria, evidence and the previous audit.`,
    `2. Inspect the real artifacts yourself: read the repository files, run tests/builds where practical, look for stubs, TODOs, missing wiring, empty functions, failing checks and compare each task's acceptance criteria against what actually exists. Be skeptical and concrete.`,
    `3. Call submit_audit with project "${project.slug}", a short honest summary, and one item for EVERY non-cancelled task (${activeCount} task${activeCount === 1 ? "" : "s"}): { taskId, verdict: "verified" | "done" | "partial" | "not_done" | "blocked", percentDone: 0-100, findings: "what you actually checked and what is missing", evidence: ["file path / test command / output reference"] }.`,
    `   - 100 only when the task is genuinely complete and verified; use partial percentages (for example 30, 50, 70) when only part exists; 0 when nothing real exists.`,
    `   - If a task is marked done or verified but is not really complete, submit the honest lower percentage — the platform will show the gap between Audited % and Claimed %.`,
    `4. Keep the audit read-only: do not mark tasks done or delete work while auditing. After submit_audit, reply with a short honest summary of what is really done, what is missing and the biggest risks.`,
  ].join("\n");
  const message = await sendAgentPrompt(store, workspaceId, {
    body,
    project: project.slug,
    sessionId: target.id,
    source: "audit",
  });
  await event(store, project.id, {
    type: "audit_requested",
    actor: input.requestedBy ?? "user",
    message: `Honest AI audit requested → ${target.agent}`,
    data: { sessionId: target.id, messageId: message.id, tasks: activeCount },
  });
  return {
    project: { slug: project.slug, name: project.name },
    sessionId: target.id,
    agent: target.agent,
    messageId: message.id,
    auditTaskCount: activeCount,
  };
}

export interface RawAuditItem {
  taskId?: string;
  verdict?: string;
  percentDone?: number;
  findings?: string;
  evidence?: string[];
}

export interface SubmitAuditInput {
  summary?: string;
  auditorSessionId?: string | null;
  items?: RawAuditItem[];
}

export interface SubmitAuditResult {
  audit: ProgressAudit;
  view: AuditView;
}

/**
 * Record an honest AI audit: the auditing agent's own verdict + percent (0-100) for each active task.
 * The platform computes weighted audited % from those numbers — it never accepts a self-reported total.
 */
export async function submitAudit(
  store: SqlStore,
  workspaceId: string,
  slug: string | undefined,
  input: SubmitAuditInput,
): Promise<SubmitAuditResult> {
  const project = await resolveProject(store, workspaceId, slug);
  const tasks = await store.listTasks(project.id);
  const active = tasks.filter((t) => t.status !== "cancelled");
  if (active.length === 0) throw new OpsError(409, "This project has no active tasks to audit yet.");
  const activeById = new Map(active.map((t) => [t.id, t]));
  const summary = (input.summary ?? "").trim().slice(0, 2000);
  if (summary.length < 3) throw new OpsError(400, "summary is required — explain what you checked and what you found.");
  const rawItems = Array.isArray(input.items) ? input.items : [];
  if (rawItems.length === 0) throw new OpsError(400, "items is required: one audit item for every active task.");

  const byTask = new Map<string, RawAuditItem>();
  for (const raw of rawItems) {
    const taskId = String(raw?.taskId ?? "").trim();
    if (!taskId) throw new OpsError(400, "Every audit item needs a taskId.");
    if (byTask.has(taskId)) throw new OpsError(400, `Duplicate audit item for task "${taskId}".`);
    if (!activeById.has(taskId)) {
      const cancelled = tasks.find((t) => t.id === taskId);
      throw new OpsError(400, cancelled ? `Task "${taskId}" is cancelled and does not need an audit item.` : `Unknown taskId "${taskId}" in project "${project.slug}".`);
    }
    byTask.set(taskId, raw);
  }
  const missing = active.filter((t) => !byTask.has(t.id));
  if (missing.length > 0) {
    throw new OpsError(
      400,
      `Audit must cover every active task (${active.length}). Missing ${missing.length}: ${missing.slice(0, 5).map((t) => `"${t.title}" (${t.id})`).join(", ")}${missing.length > 5 ? "…" : ""}`,
    );
  }

  let auditorSessionId: string | null = null;
  let auditorAgent = "AI auditor";
  if (input.auditorSessionId && input.auditorSessionId.trim()) {
    const session = await store.getSession(input.auditorSessionId.trim());
    if (!session || session.workspaceId !== workspaceId) {
      throw new OpsError(404, `Auditor session "${input.auditorSessionId}" not found.`);
    }
    auditorSessionId = session.id;
    auditorAgent = session.agent;
  }

  const items: AuditItem[] = active.map((t) => {
    const raw = byTask.get(t.id)!;
    const verdictRaw = String(raw?.verdict ?? "").trim() as AuditVerdict;
    if (!VERDICTS.includes(verdictRaw)) {
      throw new OpsError(400, `Invalid verdict "${raw?.verdict}" for task "${t.title}" (${t.id}). Use verified, done, partial, not_done or blocked.`);
    }
    let pct = Number(raw?.percentDone);
    if (!Number.isFinite(pct)) throw new OpsError(400, `percentDone must be a number 0-100 for task "${t.title}" (${t.id}).`);
    pct = Math.max(0, Math.min(100, pct));
    if (verdictRaw === "verified" || verdictRaw === "done") pct = 100;
    if (verdictRaw === "not_done") pct = 0;
    const findings = String(raw?.findings ?? "").trim().slice(0, 2000);
    const evidence = (Array.isArray(raw?.evidence) ? raw!.evidence : [])
      .map((e) => String(e ?? "").trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 12);
    return {
      taskId: t.id,
      title: t.title,
      statusAtAudit: t.status,
      weight: t.weight,
      verdict: verdictRaw,
      percentDone: round1(pct),
      findings,
      evidence,
    };
  });

  const progress = computeProgress(tasks);
  const totalWeight = items.reduce((sum, i) => sum + i.weight, 0);
  const doneWeight = items.reduce((sum, i) => sum + i.weight * (i.percentDone / 100), 0);
  const auditedPercent = totalWeight > 0 ? round1((doneWeight / totalWeight) * 100) : round1(items.reduce((s, i) => s + i.percentDone, 0) / items.length);
  const tasksDone = items.filter((i) => i.percentDone >= 99.5).length;
  const overclaimedCount = items.filter((i) => {
    const task = activeById.get(i.taskId)!;
    return (task.status === "done" || task.status === "verified") && i.percentDone < 99.5;
  }).length;

  const now = nowIso();
  const audit: ProgressAudit = {
    id: uid("audit"),
    workspaceId,
    projectId: project.id,
    auditorSessionId,
    auditorAgent,
    summary,
    claimedPercent: progress.percent,
    verifiedPercent: progress.verifiedPercent,
    auditedPercent,
    tasksTotal: items.length,
    tasksDone,
    overclaimedCount,
    items,
    createdAt: now,
  };
  await store.createAudit(audit);
  await store.updateProject(project.id, { updatedAt: now });
  await event(store, project.id, {
    type: "audit_submitted",
    actor: "agent",
    message: `AI audit by ${auditorAgent}: ${auditedPercent}% honestly done — claimed ${progress.percent}%${overclaimedCount > 0 ? ` · ${overclaimedCount} task${overclaimedCount === 1 ? "" : "s"} over-claimed` : ""} (${tasksDone}/${items.length} tasks really complete)`,
    data: {
      auditId: audit.id,
      auditedPercent,
      claimedPercent: progress.percent,
      verifiedPercent: progress.verifiedPercent,
      tasksTotal: items.length,
      tasksDone,
      overclaimedCount,
      findings: items.filter((i) => i.percentDone < 100 && i.findings).slice(0, 6).map((i) => ({ taskId: i.taskId, percentDone: i.percentDone, findings: i.findings })),
    },
  });
  return { audit, view: await getAuditView(store, workspaceId, project.slug) };
}

/** Compact audit block embedded in MCP get_project. */
export async function compactAudit(store: SqlStore, workspaceId: string, project: Project): Promise<{
  latest: AuditSummaryView | null;
  auditedPercent: number | null;
  claimedPercent: number;
  deltaVsClaimed: number | null;
  tasksDone: number;
  tasksTotal: number;
  overclaimedCount: number;
  stale: boolean;
  staleReasons: string[];
  needsAudit: boolean;
  findings: Array<{ taskId: string; title: string; verdict: string; percentDone: number; findings: string }>;
}> {
  const view = await getAuditView(store, workspaceId, project.slug, 1);
  const latest = view.latest;
  return {
    latest: latest ? summarizeAudit(latest) : null,
    auditedPercent: view.current.auditedPercent,
    claimedPercent: view.current.claimedPercent,
    deltaVsClaimed: view.current.deltaVsClaimed,
    tasksDone: latest?.tasksDone ?? 0,
    tasksTotal: latest?.tasksTotal ?? 0,
    overclaimedCount: latest?.overclaimedCount ?? 0,
    stale: view.stale,
    staleReasons: view.staleReasons,
    needsAudit: view.needsAudit,
    findings: latest
      ? latest.items
          .filter((i) => i.percentDone < 100 || i.findings)
          .map((i) => ({ taskId: i.taskId, title: i.title, verdict: i.verdict, percentDone: i.percentDone, findings: i.findings }))
      : [],
  };
}
