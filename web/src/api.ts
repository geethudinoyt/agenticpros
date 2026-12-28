import type {
  ActivityPage,
  AddGoalResponse,
  AgentMessageView,
  Decision,
  LocalSessionInfo,
  PhonePairInfo,
  ProgressBoard,
  ProjectDetail,
  ProjectSummary,
  SearchResults,
  TeamView,
  WorkspaceOverview,
} from "./types";

/**
 * Resolve the API base: ?api= override > saved cc_api > VITE_API_URL >
 * same origin when served by the engine itself (/app/) > default local engine.
 */
function resolveApiBase(): string {
  try {
    const q = new URLSearchParams(window.location.search).get("api");
    if (q) {
      const clean = q.trim().replace(/\/+$/, "");
      if (clean) {
        localStorage.setItem("cc_api", clean);
        return clean;
      }
    }
    const saved = localStorage.getItem("cc_api");
    if (saved) return saved.replace(/\/+$/, "");
  } catch {
    /* ignore */
  }
  const env = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
  if (env) return env.replace(/\/+$/, "");
  try {
    // The engine serves this build at http://<host>:<PORT>/app/ — talk to that same engine,
    // whatever PORT it runs on, instead of assuming 8787.
    if (window.location.pathname.startsWith("/app")) return window.location.origin;
  } catch {
    /* ignore */
  }
  return "http://127.0.0.1:8787";
}

export const API_BASE = resolveApiBase();

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  token: string,
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, `Cannot reach the Command Center API at ${API_BASE}. Is the local engine running?`);
  }
  let payload: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    if (payload && typeof payload === "object" && "error" in payload) {
      const e = (payload as { error?: unknown }).error;
      if (typeof e === "string" && e) msg = e;
    }
    throw new ApiError(res.status, msg);
  }
  return payload as T;
}

export type LocalSessionResult =
  | { status: "ok"; data: LocalSessionInfo }
  | { status: "offline" }
  | { status: "forbidden" }
  | { status: "error"; message: string };

export const api = {
  /** Ask the local engine for this machine's workspace (no token needed). */
  async localSession(signal?: AbortSignal): Promise<LocalSessionResult> {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/api/local-session`, {
        headers: { accept: "application/json" },
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      return { status: "offline" };
    }
    if (res.status === 403) return { status: "forbidden" };
    if (res.status === 404) return { status: "error", message: "this server is not running in local-engine mode." };
    if (!res.ok) return { status: "error", message: `Local engine answered ${res.status}.` };
    try {
      const data = (await res.json()) as LocalSessionInfo;
      if (!data || typeof data.token !== "string") return { status: "error", message: "Unexpected local-session response." };
      return { status: "ok", data };
    } catch {
      return { status: "error", message: "Could not parse the local-session response." };
    }
  },

  overview: (token: string, days = 14, signal?: AbortSignal) =>
    request<WorkspaceOverview>(token, `/api/overview?days=${days}`, { signal }),

  listProjects: (token: string, signal?: AbortSignal) =>
    request<{ projects: ProjectSummary[] }>(token, "/api/projects", { signal }),

  getProject: (token: string, slug: string, signal?: AbortSignal) =>
    request<ProjectDetail>(token, `/api/projects/${encodeURIComponent(slug)}`, { signal }),

  progresses: (token: string, signal?: AbortSignal) =>
    request<ProgressBoard>(token, "/api/progresses", { signal }),

  activity: (
    token: string,
    opts: { project?: string; q?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams();
    if (opts.project) params.set("project", opts.project);
    if (opts.q) params.set("q", opts.q);
    if (opts.limit) params.set("limit", String(opts.limit));
    if (opts.offset) params.set("offset", String(opts.offset));
    const qs = params.toString();
    return request<ActivityPage>(token, `/api/activity${qs ? `?${qs}` : ""}`, { signal });
  },

  search: (token: string, q: string, signal?: AbortSignal) =>
    request<SearchResults>(token, `/api/search?q=${encodeURIComponent(q)}`, { signal }),

  pairPhone: (token: string) =>
    request<PhonePairInfo>(token, "/api/phone/pair", { method: "POST", body: {} }),

  messages: (token: string, limit = 40) => request<{ messages: AgentMessageView[] }>(token, `/api/messages?limit=${limit}`),

  sendPrompt: (token: string, input: { body: string; project?: string | null; sessionId?: string | null }) =>
    request<{ message: AgentMessageView }>(token, "/api/messages", { method: "POST", body: input }),

  teamAssign: (token: string, slug: string, sessionId: string, role?: string) =>
    request<{ team: TeamView }>(token, `/api/projects/${encodeURIComponent(slug)}/team/assign`, {
      method: "POST",
      body: { sessionId, role },
    }),

  teamRemove: (token: string, slug: string, sessionId: string) =>
    request<{ team: TeamView }>(token, `/api/projects/${encodeURIComponent(slug)}/team/remove`, {
      method: "POST",
      body: { sessionId },
    }),

  teamGather: (token: string, slug: string, onlyUnassigned = false) =>
    request<{ team: TeamView; added: number; sessionIds: string[] }>(
      token,
      `/api/projects/${encodeURIComponent(slug)}/team/gather`,
      { method: "POST", body: { onlyUnassigned } },
    ),

  teamMode: (token: string, slug: string, teamMode: boolean, coordinatorSessionId?: string | null) =>
    request<{ team: TeamView }>(token, `/api/projects/${encodeURIComponent(slug)}/team/mode`, {
      method: "POST",
      body: { teamMode, ...(coordinatorSessionId !== undefined ? { coordinatorSessionId } : {}) },
    }),

  addGoal: (
    token: string,
    slug: string,
    input: {
      title: string;
      description?: string;
      priority?: "low" | "normal" | "high";
      targetDate?: string;
      checklist?: string[];
      swarm?: boolean;
      coordinatorSessionId?: string | null;
    },
  ) =>
    request<AddGoalResponse>(token, `/api/projects/${encodeURIComponent(slug)}/goals`, {
      method: "POST",
      body: input,
    }),

  requestAudit: (token: string, slug: string, sessionId?: string | null) =>
    request<{ project: { slug: string; name: string }; sessionId: string; agent: string; messageId: string; auditTaskCount: number }>(
      token,
      `/api/projects/${encodeURIComponent(slug)}/audit/request`,
      { method: "POST", body: sessionId ? { sessionId } : {} },
    ),

  createProject: (
    token: string,
    input: { name: string; slug?: string; brief: string; repoPath?: string },
  ) =>
    request<{ project: ProjectDetail["project"] }>(token, "/api/projects", {
      method: "POST",
      body: input,
    }),

  updateProject: (
    token: string,
    slug: string,
    input: { name?: string; brief?: string; repoPath?: string },
  ) =>
    request<{ project: ProjectDetail["project"] }>(token, `/api/projects/${encodeURIComponent(slug)}`, {
      method: "PATCH",
      body: input,
    }),

  deleteProject: (token: string, slug: string) =>
    request<{ ok: true }>(token, `/api/projects/${encodeURIComponent(slug)}`, { method: "DELETE" }),

  cancelTask: (token: string, slug: string, taskId: string, reason?: string) =>
    request<{ progress: ProjectDetail["progress"] }>(
      token,
      `/api/projects/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(taskId)}/cancel`,
      { method: "POST", body: reason ? { reason } : {} },
    ),

  resolveDecision: (
    token: string,
    id: string,
    input: { status: "approved" | "denied" | "answered"; response?: string },
  ) =>
    request<{ decision: Decision }>(token, `/api/decisions/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      body: input,
    }),

  verifyTask: (token: string, slug: string, taskId: string, note?: string, force?: boolean) =>
    request<{ progress: ProjectDetail["progress"] }>(
      token,
      `/api/projects/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(taskId)}/verify`,
      { method: "POST", body: { ...(note ? { note } : {}), ...(force ? { force: true } : {}) } },
    ),
};
