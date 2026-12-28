import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import type { Evidence } from "../core/types.ts";
import {
  addGoal,
  assignTeamMember,
  authenticateToken,
  cancelTask,
  gatherTeam,
  getAuditView,
  getTeamView,
  removeTeamMember,
  requestAudit,
  setTeamMode,
  submitAudit,
  createProject,
  createWorkspace,
  deleteProject,
  exportWorkspace,
  getOverview,
  getProgressBoard,
  getProjectDetail,
  getProjectHistory,
  getWorkspaceActivity,
  listAgentMessages,
  listProjectSummaries,
  listSessionViews,
  OpsError,
  replyToAgentMessage,
  resolveDecision,
  searchWorkspace,
  sendAgentPrompt,
  updateProjectMeta,
  verifyTask,
} from "../core/ops.ts";
import type { SqlStore } from "../store/sql-store.ts";
import { handleMcpPayload } from "./mcp.ts";

export interface EvidenceCheckResult {
  ok: boolean;
  checks: Array<{ type: string; ref: string; ok: boolean; skipped?: boolean; message: string }>;
}

export interface AppOptions {
  store: SqlStore;
  /** Secret required to create a new workspace via POST /api/bootstrap. */
  bootstrapSecret?: string;
  /**
   * Local-engine mode only: lets the dashboard discover and use this machine's
   * workspace without the user pasting a token.
   */
  localSession?: { token: string; allowedOrigins?: string[]; allowVercel?: boolean; pid?: number };
  /**
   * Local-engine mode only: checks evidence against the project's repoPath
   * before a human "Mark verified". Cloud Workers can't inspect the local repo.
   */
  verifyEvidence?: (repoPath: string, evidence: Evidence[]) => EvidenceCheckResult;
}

function isAllowedLocalOrigin(origin: string, extra: string[], allowVercel: boolean): boolean {
  try {
    const u = new URL(origin);
    if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) {
      return true;
    }
    if (allowVercel && u.protocol === "https:" && /\.vercel\.app$/i.test(u.hostname)) return true;
    return extra.includes(origin) || extra.includes(u.origin);
  } catch {
    return false;
  }
}

/** Constant-time string comparison for secrets. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

type AppEnv = { Variables: { workspaceId: string } };

function bearer(header: string | undefined): string {
  if (!header) return "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : "";
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new OpsError(400, "Request body must be valid JSON.");
  }
}

export function createApp(opts: AppOptions) {
  const { store, bootstrapSecret } = opts;
  const app = new Hono<AppEnv>();

  // Chrome's Private Network Access: allow public HTTPS pages (the Vercel-hosted
  // dashboard) to reach this local engine after its preflight check.
  app.use("*", async (c, next) => {
    await next();
    if (c.req.header("access-control-request-private-network") === "true") {
      c.header("Access-Control-Allow-Private-Network", "true");
    }
  });

  app.use(
    "*",
    cors({
      origin: "*",
      allowHeaders: [
        "Authorization",
        "Content-Type",
        "x-bootstrap-secret",
        "mcp-protocol-version",
        "mcp-session-id",
      ],
      allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      maxAge: 86400,
    }),
  );

  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 1024 * 1024,
      onError: (c) => c.json({ error: "Request body too large (max 1 MB)." }, 413),
    }),
  );
  app.use(
    "/mcp",
    bodyLimit({
      maxSize: 1024 * 1024,
      onError: (c) => c.json({ error: "Request body too large (max 1 MB)." }, 413),
    }),
  );

  app.onError((err, c) => {
    if (err instanceof OpsError) {
      return c.json({ error: err.message }, err.status as 400);
    }
    console.error("[command-center] unhandled error", err);
    return c.json({ error: "Internal server error" }, 500);
  });

  app.get("/health", (c) =>
    c.json({ ok: true, service: "command-center", version: "0.1.0" }),
  );

  // Dashboard / agent setup -------------------------------------------------

  app.post("/api/bootstrap", async (c) => {
    const provided = c.req.header("x-bootstrap-secret") ?? "";
    if (!bootstrapSecret || !safeEqual(provided, bootstrapSecret)) {
      throw new OpsError(403, "Bootstrap is disabled or the secret is wrong.");
    }
    const body = (await readJson(c)) as { name?: string };
    const created = await createWorkspace(store, body?.name ?? "My workspace");
    return c.json(created, 201);
  });

  // Local-engine session discovery (no token pasting for local users) ---------
  app.get("/api/local-session", async (c) => {
    const ls = opts.localSession;
    if (!ls) return c.json({ error: "Local session is not enabled on this server." }, 404);
    // Only processes on this machine may discover the local token, even though
    // the engine also listens on the LAN for the paired phone page.
    const incoming = (
      c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
    )?.incoming;
    const remote = incoming?.socket?.remoteAddress ?? "";
    const loopback =
      remote === "" ||
      remote === "127.0.0.1" ||
      remote === "::1" ||
      remote === "::ffff:127.0.0.1";
    if (!loopback) {
      return c.json({ error: "Local session is only available from this machine." }, 403);
    }
    const origin = c.req.header("origin");
    if (
      origin &&
      !isAllowedLocalOrigin(origin, ls.allowedOrigins ?? [], ls.allowVercel !== false)
    ) {
      return c.json({ error: "This dashboard origin is not allowed to read the local session." }, 403);
    }
    const auth = await authenticateToken(store, ls.token);
    const workspace = auth ? await store.getWorkspaceById(auth.workspaceId) : null;
    if (!workspace) return c.json({ error: "Local workspace token is invalid." }, 500);
    c.header("Vary", "Origin");
    if (origin) c.header("Access-Control-Allow-Origin", origin);
    const apiBase = new URL(c.req.url).origin;
    return c.json({
      local: true,
      token: ls.token,
      workspace: { id: workspace.id, name: workspace.name, createdAt: workspace.createdAt },
      apiBase,
      mcpUrl: `${apiBase}/mcp`,
      ...(ls.pid ? { pid: ls.pid } : {}),
    });
  });

  app.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/bootstrap" || c.req.path === "/api/local-session") return next();
    const auth = await authenticateToken(store, bearer(c.req.header("authorization")));
    if (!auth) {
      return c.json({ error: "Unauthorized: missing or invalid API token." }, 401);
    }
    c.set("workspaceId", auth.workspaceId);
    return next();
  });

  app.get("/api/projects", async (c) => {
    const summaries = await listProjectSummaries(store, c.get("workspaceId"));
    return c.json({ projects: summaries });
  });

  app.get("/api/overview", async (c) => {
    const days = Number(c.req.query("days") ?? 14);
    const overview = await getOverview(store, c.get("workspaceId"), days);
    return c.json(overview);
  });

  app.get("/api/sessions", async (c) => {
    const result = await listSessionViews(store, c.get("workspaceId"), {
      projectSlug: c.req.query("project") || undefined,
      includeStopped: c.req.query("includeStopped") === "1",
    });
    return c.json(result);
  });

  app.get("/api/progresses", async (c) => {
    return c.json(await getProgressBoard(store, c.get("workspaceId")));
  });

  app.get("/api/activity", async (c) => {
    const limit = Number(c.req.query("limit") ?? 150);
    const offset = Number(c.req.query("offset") ?? 0);
    const result = await getWorkspaceActivity(store, c.get("workspaceId"), {
      project: c.req.query("project"),
      q: c.req.query("q"),
      limit,
      offset,
    });
    return c.json(result);
  });

  app.get("/api/search", async (c) => {
    const result = await searchWorkspace(store, c.get("workspaceId"), c.req.query("q") ?? "");
    return c.json(result);
  });

  app.get("/api/export", async (c) => {
    return c.json(await exportWorkspace(store, c.get("workspaceId")));
  });

  // User prompts / instructions for agents (also sent from the paired phone)
  app.get("/api/messages", async (c) => {
    const messages = await listAgentMessages(store, c.get("workspaceId"), Number(c.req.query("limit") ?? 30));
    return c.json({ messages });
  });

  app.post("/api/messages", async (c) => {
    const body = (await readJson(c)) as { body?: string; project?: string | null; sessionId?: string | null };
    const message = await sendAgentPrompt(store, c.get("workspaceId"), {
      body: body?.body ?? "",
      project: body?.project ?? null,
      sessionId: body?.sessionId ?? null,
      source: "dashboard",
    });
    return c.json({ message }, 201);
  });

  // Structured agent reply on a prompt (thread note) without closing it — same as MCP reply_message.
  app.post("/api/messages/:id/replies", async (c) => {
    const body = (await readJson(c)) as { body?: string };
    const reply = await replyToAgentMessage(store, c.get("workspaceId"), {
      messageId: c.req.param("id"),
      body: body?.body ?? "",
    });
    return c.json({ reply }, 201);
  });

  // Server-Sent Events: pushes a cheap revision fingerprint whenever workspace
  // state changes, so the dashboard refreshes immediately between polls.
  app.get("/api/stream", (c) => {
    const workspaceId = c.get("workspaceId");
    return streamSSE(c, async (stream) => {
      let last = "";
      let tick = 0;
      while (!stream.aborted && !c.req.raw.signal.aborted) {
        try {
          const rev = await store.workspaceRevision(workspaceId);
          if (rev !== last) {
            last = rev;
            await stream.writeSSE({ event: "revision", data: rev });
          } else if (tick % 10 === 0) {
            await stream.writeSSE({ event: "ping", data: String(Date.now()) });
          }
        } catch {
          // keep the stream alive; the next tick retries
        }
        tick += 1;
        await stream.sleep(1200);
      }
    });
  });

  app.post("/api/projects", async (c) => {
    const body = (await readJson(c)) as {
      name?: string;
      slug?: string;
      brief?: string;
      repoPath?: string;
    };
    const project = await createProject(store, c.get("workspaceId"), {
      name: body?.name ?? "",
      slug: body?.slug,
      brief: body?.brief,
      repoPath: body?.repoPath,
    });
    return c.json({ project }, 201);
  });

  app.get("/api/projects/:slug", async (c) => {
    const detail = await getProjectDetail(store, c.get("workspaceId"), c.req.param("slug"));
    const days = Number(c.req.query("days") ?? 14);
    const [history, sessions, team, audit] = await Promise.all([
      getProjectHistory(store, detail.project.id, days),
      listSessionViews(store, c.get("workspaceId"), { projectSlug: detail.project.slug }),
      getTeamView(store, c.get("workspaceId"), detail.project.slug),
      getAuditView(store, c.get("workspaceId"), detail.project.slug),
    ]);
    return c.json({ ...detail, history, sessions: sessions.sessions, team, audit });
  });

  // Honest AI audit: read latest audit + stale state, request an audit from a live agent, or submit one.
  app.get("/api/projects/:slug/audit", async (c) => {
    return c.json({ audit: await getAuditView(store, c.get("workspaceId"), c.req.param("slug")) });
  });

  app.post("/api/projects/:slug/audit/request", async (c) => {
    let body: { sessionId?: string | null } = {};
    try {
      body = (await readJson(c)) as { sessionId?: string | null };
    } catch {
      /* empty body is fine */
    }
    const result = await requestAudit(store, c.get("workspaceId"), c.req.param("slug"), {
      sessionId: body?.sessionId ?? null,
      requestedBy: "user",
    });
    return c.json(result, 201);
  });

  app.post("/api/projects/:slug/audit", async (c) => {
    const body = (await readJson(c)) as {
      summary?: string;
      auditorSessionId?: string | null;
      items?: Array<{ taskId?: string; verdict?: string; percentDone?: number; findings?: string; evidence?: string[] }>;
    };
    const result = await submitAudit(store, c.get("workspaceId"), c.req.param("slug"), body);
    return c.json(result, 201);
  });

  // Team / swarm collaboration: gather agents into a project, add a goal, dispatch the team, manage roles.
  app.get("/api/projects/:slug/team", async (c) => {
    return c.json({ team: await getTeamView(store, c.get("workspaceId"), c.req.param("slug")) });
  });

  app.post("/api/projects/:slug/team/assign", async (c) => {
    const body = (await readJson(c)) as { sessionId?: string; role?: string };
    const team = await assignTeamMember(store, c.get("workspaceId"), c.req.param("slug"), {
      sessionId: body?.sessionId ?? "",
      role: body?.role,
      actor: "user",
    });
    return c.json({ team });
  });

  app.post("/api/projects/:slug/team/remove", async (c) => {
    const body = (await readJson(c)) as { sessionId?: string };
    const team = await removeTeamMember(store, c.get("workspaceId"), c.req.param("slug"), body?.sessionId ?? "");
    return c.json({ team });
  });

  app.post("/api/projects/:slug/team/gather", async (c) => {
    let body: { onlyUnassigned?: boolean } = {};
    try {
      body = (await readJson(c)) as { onlyUnassigned?: boolean };
    } catch {
      /* empty body is fine */
    }
    const result = await gatherTeam(store, c.get("workspaceId"), c.req.param("slug"), {
      onlyUnassigned: body?.onlyUnassigned === true,
    });
    return c.json(result);
  });

  app.post("/api/projects/:slug/team/mode", async (c) => {
    const body = (await readJson(c)) as { teamMode?: boolean; coordinatorSessionId?: string | null };
    const team = await setTeamMode(store, c.get("workspaceId"), c.req.param("slug"), {
      teamMode: body?.teamMode === true,
      ...(body && "coordinatorSessionId" in body ? { coordinatorSessionId: body.coordinatorSessionId ?? "" } : {}),
    });
    return c.json({ team });
  });

  app.post("/api/projects/:slug/goals", async (c) => {
    const body = (await readJson(c)) as {
      title?: string;
      description?: string;
      priority?: string;
      targetDate?: string;
      checklist?: string[];
      swarm?: boolean;
      coordinatorSessionId?: string | null;
    };
    const result = await addGoal(store, c.get("workspaceId"), c.req.param("slug"), {
      title: body?.title ?? "",
      description: body?.description ?? "",
      priority: body?.priority,
      targetDate: body?.targetDate,
      checklist: Array.isArray(body?.checklist) ? body.checklist : [],
      swarm: body?.swarm === true,
      coordinatorSessionId: body?.coordinatorSessionId ?? null,
      actor: "user",
    });
    return c.json(result, 201);
  });

  app.patch("/api/projects/:slug", async (c) => {
    const body = (await readJson(c)) as { name?: string; brief?: string; repoPath?: string };
    const project = await updateProjectMeta(store, c.get("workspaceId"), c.req.param("slug"), body);
    return c.json({ project });
  });

  app.delete("/api/projects/:slug", async (c) => {
    await deleteProject(store, c.get("workspaceId"), c.req.param("slug"));
    return c.json({ ok: true });
  });

  app.post("/api/projects/:slug/tasks/:taskId/cancel", async (c) => {
    const body = (await readJson(c).catch(() => ({}))) as { reason?: string };
    const result = await cancelTask(
      store,
      c.get("workspaceId"),
      c.req.param("slug"),
      c.req.param("taskId"),
      body?.reason,
    );
    return c.json(result);
  });

  app.post("/api/projects/:slug/tasks/:taskId/verify", async (c) => {
    const body = (await readJson(c).catch(() => ({}))) as { note?: string; force?: boolean };
    const workspaceId = c.get("workspaceId");
    const slug = c.req.param("slug");
    const taskId = c.req.param("taskId");
    const detail = await getProjectDetail(store, workspaceId, slug);
    const task = detail.tasks.find((t) => t.id === taskId);
    if (!task) throw new OpsError(404, `Task "${taskId}" not found in project "${slug}".`);
    let checks: EvidenceCheckResult["checks"] | undefined;
    if (!body?.force && detail.project.repoPath && opts.verifyEvidence) {
      const verdict = opts.verifyEvidence(detail.project.repoPath, task.evidence);
      checks = verdict.checks;
      if (!verdict.ok) {
        const failed = verdict.checks.filter((x) => !x.ok);
        return c.json(
          {
            error: `Evidence check failed: ${failed
              .map((f) => `${f.type} "${f.ref}" — ${f.message}`)
              .join("; ")}. Fix the evidence on the task or pass force=true to override.`,
            checks,
          },
          409,
        );
      }
    }
    const result = await verifyTask(
      store,
      workspaceId,
      slug,
      taskId,
      "user",
      body?.note,
    );
    return c.json({ ...result, ...(checks ? { checks } : {}) });
  });

  app.post("/api/decisions/:id/resolve", async (c) => {
    const body = (await readJson(c)) as {
      status?: "approved" | "denied" | "answered";
      response?: string;
    };
    const decision = await resolveDecision(store, c.get("workspaceId"), c.req.param("id"), {
      status: (body?.status ?? "answered") as "approved" | "denied" | "answered",
      response: body?.response ?? "",
    });
    return c.json({ decision });
  });

  // Remote MCP endpoint (Streamable HTTP, stateless, JSON responses) ---------

  app.post("/mcp", async (c) => {
    const auth = await authenticateToken(store, bearer(c.req.header("authorization")));
    if (!auth) {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32001, message: "Unauthorized: missing or invalid API token." },
        },
        401,
      );
    }
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json(
        { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
        400,
      );
    }
    const result = await handleMcpPayload(
      { store, workspaceId: auth.workspaceId },
      payload,
    );
    if (result.status === 202) return c.body(null, 202);
    return c.json(result.body as object, result.status as 200);
  });

  app.get("/mcp", (c) =>
    c.json(
      {
        error: "Use POST /mcp with JSON-RPC (MCP Streamable HTTP).",
        server: { name: "command-center", version: "0.1.0" },
      },
      405,
    ),
  );

  app.all("*", (c) => c.json({ error: "Not found" }, 404));

  return app;
}
