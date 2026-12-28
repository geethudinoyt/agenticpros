#!/usr/bin/env node
/**
 * command-center-agent-mcp — installable stdio MCP server (also a zero-config installer).
 *
 * When an agent harness spawns this process:
 *   1. It finds the local engine at CC_URL (default http://127.0.0.1:8787).
 *   2. If the engine is not running and the URL is local, it starts the bundled
 *      engine (dist/local.mjs) in the background with data in ~/.command-center.
 *   3. It reads this machine's workspace token from /api/local-session (no token
 *      pasting in agent config). CC_TOKEN overrides for remote engines.
 *   4. It forwards stdio MCP JSON-RPC to the engine's /mcp endpoint.
 *   5. It registers a session automatically from initialize.clientInfo, sends
 *      heartbeats (after 10 min without a Command Center tool call it reports
 *      "idle", which the dashboard shows as "Connected" — the agent app is open
 *      and reachable, just between tracked steps), attaches project/task
 *      context from start_task/complete_task/plan calls, honours explicit
 *      session tools (adopting register_session, pausing on report_rate_limit),
 *      and ends the session when the client disconnects.
 *
 * stdout is reserved for MCP protocol lines; all logs go to stderr.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const baseUrl = (process.env.CC_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const endpoint = `${baseUrl}/mcp`;
const HEARTBEAT_MS = Math.max(200, Number(process.env.CC_HEARTBEAT_MS ?? 25_000) || 25_000);
const IDLE_AFTER_MS = Math.max(200, Number(process.env.CC_IDLE_AFTER_MS ?? 600_000) || 600_000);

let token = (process.env.CC_TOKEN ?? "").trim();
let sessionId: string | null = null;
let sessionOpen = false;
let sessionRateLimited = false;
let sessionBusy = false;
let lastActivity = Date.now();
let lastHeartbeat: "working" | "idle" | "waiting" | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let agentLabel = "MCP agent";
let closing = false;

type JsonObject = Record<string, unknown>;
interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: JsonObject;
  result?: { isError?: boolean; content?: Array<{ type?: string; text?: string }> };
  error?: unknown;
}

function log(message: string): void {
  try {
    process.stderr.write(`[command-center-agent-mcp] ${message}\n`);
  } catch {
    /* ignore */
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function isHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForHealth(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isHealthy()) return true;
    await sleep(200);
  }
  return false;
}

function findEngineEntry(): string | null {
  const candidates = [
    process.env.CC_ENGINE_ENTRY,
    join(HERE, "local.mjs"),
    resolve(HERE, "../dist/local.mjs"),
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p)) ?? null;
}

let engineStarting: Promise<void> | null = null;

/** Start the bundled local engine when the URL is local and nothing is listening. */
function startLocalEngine(): void {
  if (engineStarting) return;
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(baseUrl);
  if (!isLocal) return;
  const entry = findEngineEntry();
  if (!entry) {
    log("engine not running and no bundled engine entry found (set CC_ENGINE_ENTRY or start the engine manually)");
    return;
  }
  const pkgRoot = resolve(HERE, "..");
  const home = resolve(process.env.COMMAND_CENTER_HOME ?? join(homedir(), ".command-center"));
  mkdirSync(home, { recursive: true });
  const port = new URL(baseUrl).port || "8787";
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: port,
    DATA_FILE: process.env.CC_DATA_FILE ?? join(home, "command-center.sqlite"),
    LOCAL_TOKEN_FILE: process.env.CC_TOKEN_FILE ?? join(home, "local-token.txt"),
  };
  const cwd = existsSync(join(pkgRoot, "package.json")) ? pkgRoot : home;
  engineStarting = (async () => {
    try {
      const child = spawn(process.execPath, [entry], {
        cwd,
        env,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
      const healthy = await waitForHealth(12_000);
      if (healthy) log(`started local engine at ${baseUrl}`);
      else log("local engine did not answer in time; continuing without auto-start");
    } catch (err) {
      log(`could not start local engine: ${err instanceof Error ? err.message : String(err)}`);
    }
  })();
}

async function ready(): Promise<void> {
  if (!(await isHealthy()) && !token) startLocalEngine();
  if (engineStarting) await engineStarting;
  if (!token) {
    for (let i = 0; i < 12 && !token; i += 1) {
      try {
        const res = await fetch(`${baseUrl}/api/local-session`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          const data = (await res.json()) as { token?: string };
          if (data.token) token = data.token;
        } else if (res.status === 403) {
          log("local engine refused this origin; set CC_TOKEN instead");
          break;
        }
      } catch {
        /* retry */
      }
      if (!token) await sleep(250);
    }
  }
  if (!token) token = (process.env.CC_TOKEN ?? "").trim();
  if (!token) log("no workspace token available — set CC_TOKEN or start the local engine");
}

let readyPromise: Promise<void> | null = null;
function ensureReady(): Promise<void> {
  if (!readyPromise) readyPromise = ready();
  return readyPromise;
}

/** Call a tool directly against the engine (used for session bookkeeping). */
async function engineTool(name: string, args: JsonObject): Promise<JsonObject | null> {
  if (!token) return null;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      error?: unknown;
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
    };
    if (body.error || body.result?.isError) return null;
    const text = body.result?.content?.[0]?.text ?? "";
    try {
      const parsed = JSON.parse(text) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as JsonObject) : null;
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

const AGENT_NAMES: Array<[RegExp, string]> = [
  [/claude/i, "Claude Code"],
  [/opencode/i, "OpenCode"],
  [/codex/i, "Codex"],
  [/cursor/i, "Cursor"],
  [/gemini/i, "Gemini CLI"],
  [/antigravity/i, "Antigravity"],
  [/windsurf/i, "Windsurf"],
  [/command[-_ ]?code/i, "Command Code"],
  [/cline/i, "Cline"],
  [/roo/i, "Roo Code"],
];

function labelForClient(client: { name?: string; version?: string } | undefined): string {
  const override = process.env.CC_AGENT_NAME?.trim();
  if (override) return override.slice(0, 80);
  const raw = client?.name?.trim();
  if (!raw) return "MCP agent";
  const friendly = AGENT_NAMES.find(([re]) => re.test(raw))?.[1] ?? raw;
  const version = client?.version?.trim();
  const label = version ? `${friendly} (${raw} ${version})` : `${friendly} (${raw})`;
  return label.slice(0, 80);
}

function stopHeartbeatTimer(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function startHeartbeatTimer(): void {
  stopHeartbeatTimer();
  heartbeatTimer = setInterval(() => {
    void autoHeartbeat();
  }, HEARTBEAT_MS);
  heartbeatTimer.unref?.();
}

async function autoHeartbeat(): Promise<void> {
  if (!sessionId || !sessionOpen || !token || sessionBusy || sessionRateLimited || closing) return;
  sessionBusy = true;
  try {
    const idle = Date.now() - lastActivity > IDLE_AFTER_MS;
    const status = idle ? "idle" : "working";
    const res = await engineTool("heartbeat_session", { sessionId, status });
    if (res) lastHeartbeat = status;
  } finally {
    sessionBusy = false;
  }
}

async function ensureSession(): Promise<void> {
  if (sessionId && sessionOpen) return;
  if (!token) return;
  const parentSessionId = (process.env.CC_PARENT_SESSION_ID ?? "").trim();
  const agentRole = (process.env.CC_AGENT_ROLE ?? "").trim();
  const data = await engineTool("register_session", {
    agent: agentLabel,
    note: parentSessionId ? "Sub-agent connected via command-center-agent-mcp" : "Connected via command-center-agent-mcp",
    ...(parentSessionId ? { parentSessionId } : {}),
    ...(agentRole ? { role: agentRole } : {}),
  });
  if (data && typeof data.id === "string") {
    sessionId = data.id;
    sessionOpen = true;
    sessionRateLimited = false;
    lastActivity = Date.now();
    lastHeartbeat = "working";
    startHeartbeatTimer();
  } else {
    log("could not register a session automatically; continuing without one");
  }
}

function forgetSession(): void {
  stopHeartbeatTimer();
  sessionId = null;
  sessionOpen = false;
  sessionRateLimited = false;
  lastHeartbeat = null;
}

const RESUME_TOOLS = new Set([
  "start_task",
  "complete_task",
  "submit_plan",
  "create_project",
  "add_task",
  "block_task",
  "reopen_task",
  "post_update",
  "verify_task",
]);

async function beforeToolCall(name: string): Promise<void> {
  lastActivity = Date.now();
  if (name === "register_session" || name === "list_sessions") return;
  if (!sessionId) await ensureSession();
  if (!sessionId || !sessionOpen) return;

  if (sessionRateLimited) {
    // Agent-managed rate limit: let explicit heartbeat/report/end calls through untouched.
    if (name === "heartbeat_session" || name === "report_rate_limit" || name === "end_session") return;
    if (!RESUME_TOOLS.has(name)) return;
    // Doing real work again after a pause means the limit reset.
    await engineTool("heartbeat_session", { sessionId, status: "working" });
    sessionRateLimited = false;
    lastHeartbeat = "working";
    return;
  }

  if (lastHeartbeat === "idle" && name !== "heartbeat_session" && name !== "report_rate_limit") {
    const res = await engineTool("heartbeat_session", { sessionId, status: "working" });
    if (res) lastHeartbeat = "working";
  }
}

function parseResultText(result: { content?: Array<{ text?: string }> } | undefined): JsonObject | null {
  const text = result?.content?.[0]?.text ?? "";
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as JsonObject) : null;
  } catch {
    return null;
  }
}

async function afterToolCall(
  name: string,
  args: JsonObject,
  result: { isError?: boolean; content?: Array<{ text?: string }> } | undefined,
): Promise<void> {
  if (!token) return;
  if (result?.isError) return; // failed tool calls (e.g. validation errors) don't change session state
  const data = parseResultText(result);

  if (name === "register_session") {
    const newId = typeof data?.id === "string" ? data.id : "";
    if (newId) {
      const previous = sessionId;
      if (previous && previous !== newId) {
        await engineTool("end_session", { sessionId: previous, summary: "Replaced by explicit agent session" });
      }
      sessionId = newId;
      sessionOpen = true;
      sessionRateLimited = false;
      lastActivity = Date.now();
      lastHeartbeat = "working";
      startHeartbeatTimer();
    }
    return;
  }

  if (name === "end_session") {
    if (!sessionId) return;
    const target = typeof args.sessionId === "string" && args.sessionId ? args.sessionId : sessionId;
    if (target === sessionId) forgetSession();
    return;
  }

  if (name === "report_rate_limit") {
    if (!sessionId) return;
    const target = typeof args.sessionId === "string" && args.sessionId ? args.sessionId : sessionId;
    if (target === sessionId) {
      sessionRateLimited = true;
      lastHeartbeat = null;
    }
    return;
  }

  if (name === "heartbeat_session") {
    if (!sessionId) return;
    const target = typeof args.sessionId === "string" && args.sessionId ? args.sessionId : sessionId;
    if (target !== sessionId) return;
    const status = typeof args.status === "string" ? args.status : "";
    if (status === "stopped") {
      forgetSession();
    } else if (status === "rate_limited") {
      sessionRateLimited = true;
      lastHeartbeat = null;
    } else if (status === "working" || status === "idle" || status === "waiting") {
      sessionRateLimited = false;
      lastHeartbeat = status;
    }
    return;
  }

  if (!sessionId || sessionRateLimited) return;

  const update: JsonObject = {};
  if (name === "start_task" || name === "complete_task" || name === "block_task" || name === "reopen_task") {
    if (typeof args.project === "string" && args.project) update.project = args.project;
    const taskId = typeof args.taskId === "string" ? args.taskId : "";
    update.taskId = name === "complete_task" ? "" : taskId;
    update.status = "working";
  } else if (name === "submit_plan" && typeof args.project === "string" && args.project) {
    update.project = args.project;
  } else if (name === "create_project" && data) {
    const project = data.project as JsonObject | undefined;
    if (project && typeof project.slug === "string") update.project = project.slug;
  } else if (name === "get_project" && typeof args.project === "string" && args.project) {
    update.project = args.project;
  } else if (name === "add_task" && typeof args.project === "string" && args.project) {
    update.project = args.project;
  }

  if (Object.keys(update).length === 0) return;
  const res = await engineTool("heartbeat_session", { sessionId, ...update });
  if (res) lastHeartbeat = "working";
}

/* --------------------------------- transport ------------------------------ */

function writeLine(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function errorFor(id: unknown, message: string, code = -32000): void {
  if (id === undefined) return; // notification: no response
  writeLine({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

async function forward(message: unknown): Promise<{ status: number; text: string }> {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(message),
  });
  return { status: res.status, text: await res.text() };
}

function parseRpc(text: string): RpcMessage | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as RpcMessage) : null;
  } catch {
    return null;
  }
}

async function handleLine(line: string): Promise<void> {
  const trimmed = line.trim();
  if (!trimmed) return;
  const message = parseRpc(trimmed);
  if (!message) {
    writeLine({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  const hasId = "id" in message && message.id !== undefined;
  const id = hasId ? message.id : undefined;
  const method = typeof message.method === "string" ? message.method : "";
  const params = (message.params ?? {}) as JsonObject;

  await ensureReady();

  if (!token) {
    if (method === "initialize") {
      // Still answer initialize so the client can show a useful error, but without tools.
      writeLine({
        jsonrpc: "2.0",
        id: id ?? null,
        error: {
          code: -32000,
          message: `command-center-agent-mcp: no engine reachable at ${baseUrl}. Start it (npm run dev, or npx -y -p command-center-agent-mcp command-center) or set CC_TOKEN.`,
        },
      });
      return;
    }
    errorFor(id, `command-center-agent-mcp: no engine token available for ${baseUrl}`);
    return;
  }

  if (method === "initialize") {
    const info = (params.clientInfo ?? {}) as { name?: string; version?: string };
    agentLabel = labelForClient(info);
    try {
      const out = await forward(message);
      if (out.status === 202 || !out.text.trim()) return;
      const parsed = parseRpc(out.text);
      if (parsed && parsed.result && !parsed.error) {
        await ensureSession();
        if (sessionId) await engineTool("heartbeat_session", { sessionId, status: "working" });
      }
      process.stdout.write(`${out.text.replace(/\r?\n/g, "")}\n`);
    } catch (err) {
      errorFor(id, `command-center-agent-mcp: engine unreachable at ${baseUrl} (${err instanceof Error ? err.message : String(err)})`);
    }
    return;
  }

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    const toolArgs = (params.arguments ?? {}) as JsonObject;
    if (!toolArgs || typeof toolArgs !== "object" || Array.isArray(toolArgs)) {
      errorFor(id, "Invalid params: arguments must be an object", -32602);
      return;
    }
    let forwardMessage: RpcMessage = message;
    // Find/create our session first so report_rate_limit without sessionId still attaches.
    await beforeToolCall(toolName);
    if (toolName === "report_rate_limit" && !toolArgs.sessionId && sessionId) {
      forwardMessage = { ...message, params: { ...params, arguments: { ...toolArgs, sessionId } } };
    }
    // Session-aware tools: fill the wrapper's session so inbox prompts, audits and team work attach to it.
    if (
      (toolName === "get_inbox" ||
        toolName === "wait_for_inbox" ||
        toolName === "join_team" ||
        toolName === "claim_next_task" ||
        toolName === "handoff_task" ||
        toolName === "submit_audit") &&
      !toolArgs.sessionId &&
      sessionId
    ) {
      forwardMessage = { ...message, params: { ...params, arguments: { ...toolArgs, sessionId } } };
    }
    if (toolName === "link_subagent" && !toolArgs.parentSessionId && sessionId) {
      forwardMessage = { ...message, params: { ...params, arguments: { ...toolArgs, parentSessionId: sessionId } } };
    }
    try {
      const out = await forward(forwardMessage);
      if (out.status === 202 || !out.text.trim()) return;
      const parsed = parseRpc(out.text);
      if (parsed && parsed.result) {
        await afterToolCall(toolName, toolArgs, parsed.result as { isError?: boolean; content?: Array<{ text?: string }> });
      }
      process.stdout.write(`${out.text.replace(/\r?\n/g, "")}\n`);
    } catch (err) {
      errorFor(id, `command-center-agent-mcp: engine unreachable at ${baseUrl} (${err instanceof Error ? err.message : String(err)})`);
    }
    return;
  }

  // Everything else (notifications, ping, tools/list, resources…) is a plain forward.
  try {
    const out = await forward(message);
    if (out.status === 202 || !out.text.trim()) {
      if (!hasId && out.status !== 202) return;
      return;
    }
    process.stdout.write(`${out.text.replace(/\r?\n/g, "")}\n`);
  } catch (err) {
    errorFor(id, `command-center-agent-mcp: engine unreachable at ${baseUrl} (${err instanceof Error ? err.message : String(err)})`);
  }
}

async function cleanup(): Promise<void> {
  if (closing) return;
  closing = true;
  stopHeartbeatTimer();
  const id = sessionId;
  const open = sessionOpen;
  sessionOpen = false;
  if (id && open && token) {
    await engineTool("end_session", { sessionId: id, summary: "MCP client disconnected" });
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  void handleLine(line);
});
rl.on("close", () => {
  void cleanup().finally(() => {
    // Let stdout drain naturally; the event loop will exit.
  });
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void cleanup().finally(() => process.exit(0));
  });
}
