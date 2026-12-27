import type { AgentMessage, AgentMessageReply } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { OpsError, nowIso, uid } from "./base.ts";
import { event, resolveProject } from "./projects.ts";

export interface AgentMessageView extends AgentMessage {
  project: { slug: string; name: string } | null;
  sessionAgent: string | null;
  replies: AgentMessageReply[];
}

async function viewsFor(store: SqlStore, list: AgentMessage[]): Promise<AgentMessageView[]> {
  if (list.length === 0) return [];
  const workspaceId = list[0].workspaceId;
  const [projects, sessions, replies] = await Promise.all([
    store.listProjects(workspaceId),
    store.listSessionsForWorkspace(workspaceId, 400),
    store.listRepliesForMessages(list.map((m) => m.id)),
  ]);
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const repliesByMessage = new Map<string, AgentMessageReply[]>();
  for (const r of replies) {
    const arr = repliesByMessage.get(r.messageId) ?? [];
    arr.push(r);
    repliesByMessage.set(r.messageId, arr);
  }
  return list.map((m) => {
    const project = m.projectId ? projectById.get(m.projectId) : null;
    const session = m.sessionId ? sessionById.get(m.sessionId) : null;
    return {
      ...m,
      project: project ? { slug: project.slug, name: project.name } : null,
      sessionAgent: session?.agent ?? null,
      replies: repliesByMessage.get(m.id) ?? [],
    };
  });
}

/** Queue a user prompt/instruction for the agents (workspace-wide, a project, or one session). */
export async function sendAgentPrompt(
  store: SqlStore,
  workspaceId: string,
  input: { body: string; project?: string | null; sessionId?: string | null; source?: string },
): Promise<AgentMessageView> {
  const body = (input.body ?? "").trim();
  if (!body) throw new OpsError(400, "Prompt text is required.");
  if (body.length > 4000) throw new OpsError(400, "Prompt is too long (max 4000 characters).");

  let projectId: string | null = null;
  if (input.project && input.project.trim()) {
    const project = await resolveProject(store, workspaceId, input.project.trim());
    projectId = project.id;
  }
  let sessionId: string | null = null;
  if (input.sessionId && input.sessionId.trim()) {
    const sessions = await store.listSessionsForWorkspace(workspaceId, 400);
    const session = sessions.find((s) => s.id === input.sessionId!.trim());
    if (!session) throw new OpsError(404, "Session not found in this workspace.");
    sessionId = session.id;
    if (!projectId && session.projectId) projectId = session.projectId;
  }

  const message = await store.createMessage({
    id: uid("msg"),
    workspaceId,
    projectId,
    sessionId,
    body,
    source: (input.source ?? "dashboard").slice(0, 20),
    status: "pending",
    ackNote: "",
    createdAt: nowIso(),
    deliveredAt: null,
    doneAt: null,
  });
  if (projectId) {
    const preview = body.length > 180 ? `${body.slice(0, 180)}…` : body;
    await event(store, projectId, {
      type: "user_prompt",
      actor: "user",
      message: `Prompt sent (${message.source}): ${preview}`,
      data: { messageId: message.id, sessionId },
    });
  }
  return (await viewsFor(store, [message]))[0];
}

export async function listAgentMessages(
  store: SqlStore,
  workspaceId: string,
  limitRaw: number = 30,
): Promise<AgentMessageView[]> {
  const limit = Math.max(1, Math.min(100, Math.floor(Number(limitRaw) || 30)));
  const messages = await store.listMessages(workspaceId, limit);
  return viewsFor(store, messages);
}

/** Agent-side: read (and mark delivered) prompts addressed to this agent. Un-acked prompts repeat as reminders. */
export async function getAgentInbox(
  store: SqlStore,
  workspaceId: string,
  opts: { project?: string | null; sessionId?: string | null; pendingOnly?: boolean } = {},
): Promise<{ messages: AgentMessageView[]; count: number }> {
  let projectId: string | null = null;
  if (opts.project && opts.project.trim()) {
    const project = await resolveProject(store, workspaceId, opts.project.trim());
    projectId = project.id;
  }
  let sessionId: string | null = null;
  if (opts.sessionId && opts.sessionId.trim()) {
    const sessions = await store.listSessionsForWorkspace(workspaceId, 400);
    const session = sessions.find((s) => s.id === opts.sessionId!.trim());
    if (session) {
      sessionId = session.id;
      if (!projectId && session.projectId) projectId = session.projectId;
    }
  }
  const pending = await store.inboxForAgent(workspaceId, {
    projectId,
    sessionId,
    pendingOnly: Boolean(opts.pendingOnly),
  });
  if (pending.length === 0) return { messages: [], count: 0 };
  await store.markMessagesDelivered(
    pending.map((m) => m.id),
    nowIso(),
  );
  const fresh = (await Promise.all(pending.map((m) => store.getMessage(m.id)))).filter(
    (m): m is AgentMessage => Boolean(m),
  );
  const views = await viewsFor(store, fresh);
  return { messages: views, count: views.length };
}

/** Long-poll up to timeoutSeconds for a new user prompt; returns the moment one arrives. */
export async function waitForAgentInbox(
  store: SqlStore,
  workspaceId: string,
  opts: { project?: string | null; sessionId?: string | null; timeoutSeconds?: number } = {},
): Promise<{ messages: AgentMessageView[]; count: number }> {
  const raw = Number(opts.timeoutSeconds ?? 60);
  const seconds = Number.isFinite(raw) ? Math.min(120, Math.max(0, raw)) : 60;
  const deadline = Date.now() + seconds * 1000;
  let res = await getAgentInbox(store, workspaceId, { ...opts, pendingOnly: true });
  while (res.count === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    res = await getAgentInbox(store, workspaceId, { ...opts, pendingOnly: true });
  }
  return res;
}

/**
 * Agent-side: post a structured progress note / follow-up question on a prompt without closing it.
 * The reply appears in the prompt thread on the dashboard and phone; ack_message later marks it done.
 */
export async function replyToAgentMessage(
  store: SqlStore,
  workspaceId: string,
  input: { messageId: string; body: string },
): Promise<AgentMessageReply> {
  const id = (input.messageId ?? "").trim();
  const msg = id ? await store.getMessage(id) : null;
  if (!msg || msg.workspaceId !== workspaceId) throw new OpsError(404, `Message "${input.messageId}" not found.`);
  const body = (input.body ?? "").trim();
  if (!body) throw new OpsError(400, "Reply text is required.");
  if (body.length > 2000) throw new OpsError(400, "Reply is too long (max 2000 characters).");
  const reply: AgentMessageReply = {
    id: uid("rep"),
    messageId: msg.id,
    workspaceId,
    body,
    createdAt: nowIso(),
  };
  await store.addMessageReply(reply);
  if (msg.projectId) {
    const preview = body.length > 180 ? `${body.slice(0, 180)}…` : body;
    await event(store, msg.projectId, {
      type: "user_prompt_reply",
      actor: "agent",
      message: `Agent replied: ${preview}`,
      data: { messageId: msg.id, replyId: reply.id },
    });
  }
  return reply;
}

/** Agent-side: mark a prompt as handled with an optional note for the user. */
export async function ackAgentMessage(
  store: SqlStore,
  workspaceId: string,
  messageId: string,
  noteRaw?: string,
): Promise<AgentMessageView> {
  const id = (messageId ?? "").trim();
  const msg = id ? await store.getMessage(id) : null;
  if (!msg || msg.workspaceId !== workspaceId) throw new OpsError(404, `Message "${messageId}" not found.`);
  const note = (noteRaw ?? "").trim().slice(0, 500);
  if (msg.status !== "done") {
    await store.ackMessage(msg.id, note, nowIso());
    if (msg.projectId) {
      await event(store, msg.projectId, {
        type: "user_prompt_ack",
        actor: "agent",
        message: `Agent acknowledged prompt${note ? `: ${note}` : ""}`,
        data: { messageId: msg.id },
      });
    }
  }
  const fresh = (await store.getMessage(msg.id)) as AgentMessage;
  return (await viewsFor(store, [fresh]))[0];
}
