import { randomBytes } from "node:crypto";
import { getOverview, listAgentMessages } from "./core/ops.ts";
import type { SqlStore } from "./store/sql-store.ts";

export interface PhoneDevice {
  token: string;
  workspaceId: string;
  name: string;
  createdAt: string;
}

const devices = new Map<string, PhoneDevice>();
const codes = new Map<string, { workspaceId: string; expiresAt: number }>();
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function cleanCode(raw: string): string {
  return (raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Create a single-use pairing code (valid 10 minutes) for the dashboard's "Pair phone" dialog. */
export function createPairCode(workspaceId: string): { code: string; expiresAt: string } {
  const now = Date.now();
  for (const [k, v] of codes) if (v.expiresAt < now) codes.delete(k);
  const bytes = randomBytes(6);
  let code = "";
  for (let i = 0; i < 6; i += 1) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  const expiresAt = now + 10 * 60_000;
  codes.set(code, { workspaceId, expiresAt });
  return { code, expiresAt: new Date(expiresAt).toISOString() };
}

/** Exchange a pairing code for a long-lived (until engine restart) phone token. */
export function claimPairCode(rawCode: string, name?: string): PhoneDevice | null {
  const code = cleanCode(rawCode);
  const entry = codes.get(code);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    codes.delete(code);
    return null;
  }
  codes.delete(code);
  const device: PhoneDevice = {
    token: `ph_${randomBytes(20).toString("hex")}`,
    workspaceId: entry.workspaceId,
    name: (name ?? "").trim().slice(0, 60) || "Phone",
    createdAt: new Date().toISOString(),
  };
  devices.set(device.token, device);
  return device;
}

export function phoneDeviceFromToken(raw: string | null | undefined): PhoneDevice | null {
  if (!raw) return null;
  const token = raw.trim().replace(/^Bearer\s+/i, "");
  return devices.get(token) ?? null;
}

export interface PhoneState {
  workspace: string;
  generatedAt: string;
  summary: {
    percent: number;
    verifiedPercent: number;
    projects: number;
    complete: number;
    pending: number;
    rateLimited: number;
  };
  projects: Array<{
    slug: string;
    name: string;
    status: string;
    percent: number;
    verifiedPercent: number;
    remaining: number;
    totalTasks: number;
  }>;
  pendingDecisions: Array<{
    id: string;
    kind: string;
    prompt: string;
    project: { slug: string; name: string } | null;
    taskId: string | null;
    createdAt: string;
  }>;
  rateLimited: Array<{
    agent: string;
    projectName: string | null;
    taskTitle: string | null;
    resetAt: string | null;
    window: string;
    expired: boolean;
    stale: boolean;
    message: string;
  }>;
  sessions: Array<{
    id: string;
    agent: string;
    status: string;
    projectName: string | null;
    taskTitle: string | null;
    goalTitle: string | null;
    lastSeenAt: string;
    isStale: boolean;
  }>;
  messages: Array<{
    id: string;
    body: string;
    status: string;
    source: string;
    ackNote: string;
    createdAt: string;
    projectName: string | null;
    sessionAgent: string | null;
    replies: Array<{ id: string; body: string; createdAt: string }>;
  }>;
  activity: Array<{ type: string; message: string; project: string; createdAt: string }>;
}

/** Compact, read-only snapshot of the workspace for the paired phone page. */
export async function buildPhoneState(store: SqlStore, workspaceId: string): Promise<PhoneState> {
  const [ov, allMessages] = await Promise.all([
    getOverview(store, workspaceId, 14),
    listAgentMessages(store, workspaceId, 25),
  ]);
  return {
    workspace: ov.workspace.name,
    generatedAt: new Date().toISOString(),
    summary: {
      percent: ov.totals.percent,
      verifiedPercent: ov.totals.verifiedPercent,
      projects: ov.totals.projects,
      complete: ov.totals.complete,
      pending: ov.totals.pendingDecisions,
      rateLimited: ov.totals.rateLimitedSessions,
    },
    projects: ov.projects.map((s) => ({
      slug: s.project.slug,
      name: s.project.name,
      status: s.project.status,
      percent: s.progress.percent,
      verifiedPercent: s.progress.verifiedPercent,
      remaining: s.progress.remaining,
      totalTasks: s.progress.totalTasks,
    })),
    pendingDecisions: ov.pendingDecisions.map((d) => ({
      id: d.id,
      kind: d.kind,
      prompt: d.prompt,
      project: d.project,
      taskId: d.taskId,
      createdAt: d.createdAt,
    })),
    rateLimited: ov.sessions.sessions
      .filter((s) => s.status === "rate_limited")
      .map((s) => ({
        agent: s.agent,
        projectName: s.project?.name ?? null,
        taskTitle: s.taskTitle,
        resetAt: s.rateLimitUntil,
        window: s.rateLimitWindow,
        expired: s.rateLimitExpired,
        stale: s.isStale,
        message: s.statusMessage,
      })),
    sessions: ov.sessions.sessions.map((s) => ({
      id: s.id,
      agent: s.agent,
      status: s.status,
      projectName: s.project?.name ?? null,
      taskTitle: s.taskTitle,
      goalTitle: s.goalTitle,
      lastSeenAt: s.lastSeenAt,
      isStale: s.isStale,
    })),
    messages: allMessages.map((m) => ({
      id: m.id,
      body: m.body,
      status: m.status,
      source: m.source,
      ackNote: m.ackNote,
      createdAt: m.createdAt,
      projectName: m.project?.name ?? null,
      sessionAgent: m.sessionAgent,
      replies: m.replies.map((r) => ({ id: r.id, body: r.body, createdAt: r.createdAt })),
    })),
    activity: ov.recentActivity.slice(0, 8).map((e) => ({
      type: e.type,
      message: e.message,
      project: e.project.name,
      createdAt: e.createdAt,
    })),
  };
}
