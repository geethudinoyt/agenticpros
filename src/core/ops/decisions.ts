import { requestDecisionSchema } from "../schemas.ts";
import type { Decision, DecisionKind, DecisionStatus } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { OpsError, zodMessage, uid, nowIso } from "./base.ts";
import { resolveProject, event } from "./projects.ts";
import { requireTask } from "./tasks.ts";

export interface DecisionRequest {
  kind?: DecisionKind;
  prompt: string;
  taskId?: string;
}

export async function requestDecision(
  store: SqlStore,
  workspaceId: string,
  slug: string,
  raw: DecisionRequest,
): Promise<Decision> {
  const project = await resolveProject(store, workspaceId, slug);
  let input: ReturnType<typeof requestDecisionSchema.parse>;
  try {
    input = requestDecisionSchema.parse(raw);
  } catch (err) {
    throw new OpsError(400, `Invalid request: ${zodMessage(err)}`);
  }
  if (input.taskId) await requireTask(store, project, input.taskId);
  const decision: Decision = {
    id: uid("dec"),
    projectId: project.id,
    taskId: input.taskId ?? null,
    kind: input.kind,
    prompt: input.prompt.trim(),
    status: "pending",
    response: "",
    createdAt: nowIso(),
    resolvedAt: null,
  };
  await store.createDecision(decision);
  await event(store, project.id, {
    taskId: decision.taskId,
    type: "decision_requested",
    message: `${decision.kind === "permission" ? "Permission requested" : decision.kind === "question" ? "Question" : "Decision needed"}: ${decision.prompt}`,
    data: { decisionId: decision.id, kind: decision.kind },
  });
  return decision;
}

export async function checkDecision(
  store: SqlStore,
  workspaceId: string,
  decisionId: string,
): Promise<Decision> {
  const decision = await store.getDecision(decisionId);
  if (!decision) throw new OpsError(404, `Decision "${decisionId}" not found.`);
  const project = await store.getProjectById(decision.projectId);
  if (!project || project.workspaceId !== workspaceId) {
    throw new OpsError(404, `Decision "${decisionId}" not found.`);
  }
  return decision;
}

/**
 * Wait until the user resolves a decision (or the timeout elapses), so an agent
 * can call request_permission then wait_for_decision and continue immediately
 * when the human clicks Approve / Deny / Send answer in the dashboard or phone.
 */

export async function waitForDecision(
  store: SqlStore,
  workspaceId: string,
  decisionId: string,
  timeoutSecondsRaw?: number,
): Promise<Decision> {
  const raw = Number(timeoutSecondsRaw ?? 60);
  const seconds = Number.isFinite(raw) ? Math.min(120, Math.max(0, raw)) : 60;
  const deadline = Date.now() + seconds * 1000;
  let decision = await checkDecision(store, workspaceId, decisionId);
  while (decision.status === "pending" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    decision = await checkDecision(store, workspaceId, decisionId);
  }
  return decision;
}

export async function resolveDecision(
  store: SqlStore,
  workspaceId: string,
  decisionId: string,
  input: { status: "approved" | "denied" | "answered"; response?: string },
): Promise<Decision> {
  const decision = await checkDecision(store, workspaceId, decisionId);
  if (decision.status !== "pending") {
    throw new OpsError(409, "This request has already been resolved.");
  }
  const allowed = ["approved", "denied", "answered"] as const;
  if (!allowed.includes(input.status)) {
    throw new OpsError(400, "status must be approved, denied or answered.");
  }
  const response = (input.response ?? "").trim();
  const resolvedAt = nowIso();
  await store.resolveDecision(decision.id, input.status as DecisionStatus, response, resolvedAt);
  const label =
    input.status === "approved" ? "Approved" : input.status === "denied" ? "Denied" : "Answered";
  await event(store, decision.projectId, {
    taskId: decision.taskId,
    type: "decision_resolved",
    actor: "user",
    message: `${label}: ${decision.prompt}${response ? ` → ${response}` : ""}`,
    data: { decisionId: decision.id, status: input.status },
  });
  return { ...decision, status: input.status, response, resolvedAt };
}
