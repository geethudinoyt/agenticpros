#!/usr/bin/env node
/**
 * command-center — companion CLI for the local Command Center engine.
 *
 *   command-center                 start the engine (same as `npm run dev` / dist/local.mjs)
 *   command-center status          workspace summary (projects, sessions, approvals, prompts)
 *   command-center sessions        live agent sessions
 *   command-center watch [--once]  print new activity / approvals / prompts as they happen
 *   command-center prompt <text>   send an instruction to agents (--project slug | --session id)
 *   command-center messages        recent user prompts with delivery status
 *   command-center approve <id> [note] | deny <id> [note] | answer <id> <text>
 *   command-center spawn <project> print a ready-to-paste handoff prompt for a new agent session
 *   command-center install [--all] [--dry-run]  auto-add this MCP to detected agent configs
 *   command-center doctor          check engine + token + node version
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = (process.env.CC_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const HOME = homedir();
const argv = process.argv.slice(2);
const cmd = (argv[0] ?? "start").toLowerCase();
const rest = argv.slice(1);

const STDIO_BIN = "npx";
const STDIO_ARGS = ["-y", "command-center-agent-mcp"];

function log(msg = ""): void {
  process.stdout.write(`${msg}\n`);
}
function err(msg: string): void {
  process.stderr.write(`${msg}\n`);
}
function takeOption(args: string[], ...names: string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    for (const name of names) {
      if (args[i] === name && i + 1 < args.length) {
        const value = args[i + 1];
        args.splice(i, 2);
        return value;
      }
      if (args[i].startsWith(`${name}=`)) {
        const value = args[i].slice(name.length + 1);
        args.splice(i, 1);
        return value;
      }
    }
  }
  return undefined;
}

async function resolveToken(): Promise<string> {
  const envToken = (process.env.CC_TOKEN ?? "").trim();
  if (envToken) return envToken;
  try {
    const res = await fetch(`${BASE}/api/local-session`);
    if (res.ok) {
      const data = (await res.json()) as { token?: string };
      if (data.token) return data.token;
    }
  } catch {
    /* engine not reachable */
  }
  const localFile = resolve(process.env.LOCAL_TOKEN_FILE ?? "./data/local-token.txt");
  if (existsSync(localFile)) {
    const saved = readFileSync(localFile, "utf8").trim();
    if (saved) return saved;
  }
  throw new Error(`Cannot reach the Command Center engine at ${BASE} and no token was found. Start it with: command-center`);
}

async function api<T = unknown>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const auth = token ?? (await resolveToken());
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${auth}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const message = (data as { error?: string } | null)?.error ?? text ?? `HTTP ${res.status}`;
    throw new Error(`${method} ${path} failed (${res.status}): ${message}`);
  }
  return data as T;
}

function startEngine(): void {
  const entry = join(HERE, "local.mjs");
  if (!existsSync(entry)) {
    err(`Engine entry not found at ${entry}. Run "npm run build" first.`);
    process.exit(1);
  }
  const child = spawn(process.execPath, [entry], { stdio: "inherit", env: process.env });
  const forward = (signal: NodeJS.Signals) => {
    try {
      child.kill(signal);
    } catch {
      /* ignore */
    }
  };
  process.on("SIGINT", () => forward("SIGINT"));
  process.on("SIGTERM", () => forward("SIGTERM"));
  child.on("exit", (code) => process.exit(code ?? 0));
}

/* ---------------------------------- status -------------------------------- */

interface OverviewLike {
  workspace: { name: string };
  totals: { projects: number; percent: number; verifiedPercent: number; pendingDecisions: number; rateLimitedSessions: number; activeSessions: number };
  projects: Array<{ project: { slug: string; name: string; status: string }; progress: { percent: number; verifiedPercent: number; remaining: number }; pendingDecisions: number }>;
  sessions: { summary: { active: number; working: number; idle: number; rateLimited: number }; sessions: Array<{ id: string; agent: string; status: string; project: { slug: string; name: string } | null; taskTitle: string | null; goalTitle: string | null; statusMessage: string; lastSeenAt: string; isStale: boolean }> };
  pendingDecisions: Array<{ id: string; kind: string; prompt: string; project: { slug: string; name: string } }>;
  recentActivity: Array<{ id: number; project: { slug: string; name: string }; message: string; createdAt: string }>;
}
interface SessionListLike {
  summary: { total: number; active: number; working: number; idle: number; waiting: number; rateLimited: number };
  sessions: OverviewLike["sessions"]["sessions"];
}
interface MessagesLike {
  messages: Array<{ id: string; body: string; status: string; source: string; ackNote: string; createdAt: string; project: { slug: string; name: string } | null; sessionAgent: string | null }>;
}

function ago(iso: string): string {
  const s = Math.floor(Math.max(0, Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function bar(percent: number, width = 18): string {
  const filled = Math.round((Math.max(0, Math.min(100, percent)) / 100) * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}
function statusTag(status: string): string {
  if (status === "idle") return "connected";
  return status.replace("_", " ");
}

async function cmdStatus(): Promise<void> {
  const ov = await api<OverviewLike>("GET", "/api/overview");
  const msgs = await api<MessagesLike>("GET", "/api/messages?limit=50");
  log(`Workspace: ${ov.workspace.name}   ${ov.totals.projects} projects   ${ov.totals.percent}% claimed / ${ov.totals.verifiedPercent}% verified`);
  log("");
  for (const p of ov.projects) {
    const mark = p.pendingDecisions > 0 ? `  (${p.pendingDecisions} waiting)` : "";
    log(`  ${p.project.slug.padEnd(18)} ${bar(p.progress.percent)} ${String(p.progress.percent).padStart(5)}%  ${p.project.status.padEnd(8)} ${p.progress.remaining} left${mark}`);
  }
  const s = ov.sessions.summary;
  log("");
  log(`Agents: ${s.active} active (${s.working} working · ${s.idle} connected${s.rateLimited ? ` · ${s.rateLimited} rate limited` : ""})`);
  for (const a of ov.sessions.sessions.slice(0, 8)) {
    const where = a.project ? a.project.name : "no project";
    const doing = a.status === "rate_limited" ? "Paused by rate limit" : a.taskTitle ?? (a.status === "idle" ? "Connected" : a.statusMessage || statusTag(a.status));
    log(`  [${statusTag(a.status).padEnd(11)}] ${a.agent} · ${where} · ${doing} · ${ago(a.lastSeenAt)}${a.isStale ? " (stale)" : ""}`);
  }
  if (ov.pendingDecisions.length > 0) {
    log("");
    log(`Waiting for your approval (${ov.pendingDecisions.length}):`);
    for (const d of ov.pendingDecisions) {
      log(`  ${d.id}  [${d.kind}] ${d.project.name}: ${d.prompt.slice(0, 90)}${d.prompt.length > 90 ? "…" : ""}`);
    }
    log("  → resolve with: command-center approve <id> / deny <id> / answer <id> \"text\"");
  }
  const openMsgs = msgs.messages.filter((m) => m.status !== "done");
  if (openMsgs.length > 0) {
    log("");
    log(`Prompts awaiting agents (${openMsgs.length}):`);
    for (const m of openMsgs) log(`  ${m.id}  [${m.status}] ${m.body.slice(0, 80)}${m.body.length > 80 ? "…" : ""}`);
  }
}

async function cmdSessions(): Promise<void> {
  const res = await api<SessionListLike>("GET", "/api/sessions");
  for (const a of res.sessions) {
    const where = a.project ? a.project.name : "no project";
    const doing = a.taskTitle ? `${a.goalTitle ? `${a.goalTitle} › ` : ""}${a.taskTitle}` : a.statusMessage || ago(a.lastSeenAt);
    log(`${a.id}  [${statusTag(a.status)}]  ${a.agent}  ·  ${where}  ·  ${doing}`);
  }
}

async function cmdWatch(): Promise<void> {
  const once = rest.includes("--once");
  const seen = new Set<string>();
  const seenDecisions = new Set<string>();
  let first = true;
  const tick = async () => {
    const ov = await api<OverviewLike>("GET", "/api/overview");
    const freshEvents = ov.recentActivity.filter((e) => !seen.has(`${e.project.slug}:${e.id}`)).reverse();
    for (const e of ov.recentActivity) seen.add(`${e.project.slug}:${e.id}`);
    for (const d of ov.pendingDecisions) {
      if (first || seenDecisions.has(d.id)) continue;
      seenDecisions.add(d.id);
      log(`[${new Date().toLocaleTimeString()}] APPROVAL NEEDED  ${d.id}  [${d.kind}] ${d.project.name}: ${d.prompt}`);
    }
    for (const d of ov.pendingDecisions) seenDecisions.add(d.id);
    if (!first || once) {
      for (const e of freshEvents) log(`[${new Date().toLocaleTimeString()}] ${e.project.name}: ${e.message}`);
    } else {
      log(`Watching ${ov.workspace.name} — ${ov.totals.projects} projects, ${ov.sessions.summary.active} live sessions. Ctrl+C to stop.`);
    }
    first = false;
  };
  await tick();
  if (once) return;
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      await tick();
    } catch (e) {
      err(`watch: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function cmdPrompt(): Promise<void> {
  const args = [...rest];
  const project = takeOption(args, "--project", "-p");
  const session = takeOption(args, "--session", "-s");
  const text = args.join(" ").trim();
  if (!text) {
    err('Usage: command-center prompt <text> [--project <slug>] [--session <sessionId>]');
    process.exit(1);
  }
  const res = await api<{ message: { id: string; status: string; project: { name: string } | null } }>("POST", "/api/messages", {
    body: text,
    project: project ?? null,
    sessionId: session ?? null,
  });
  log(`Prompt queued: ${res.message.id} (${res.message.status})${res.message.project ? ` · ${res.message.project.name}` : " · all agents"}`);
  log("Agents pick it up on their next get_inbox / wait_for_inbox call.");
}

async function cmdMessages(): Promise<void> {
  const res = await api<MessagesLike>("GET", "/api/messages?limit=30");
  if (res.messages.length === 0) {
    log("No prompts sent yet.");
    return;
  }
  for (const m of res.messages) {
    const target = m.project ? m.project.name : "all agents";
    const label = m.status === "done" ? "acked" : m.status;
    log(`${m.id}  [${label}]  ${target}${m.sessionAgent ? ` / ${m.sessionAgent}` : ""}  ·  ${ago(m.createdAt)}`);
    log(`    ${m.body}`);
    if (m.ackNote) log(`    Agent note: ${m.ackNote}`);
  }
}

async function resolveDecision(kind: "approved" | "denied" | "answered"): Promise<void> {
  const [id, ...noteParts] = rest;
  if (!id) {
    err(`Usage: command-center ${cmd} <decisionId> ${kind === "answered" ? '"answer text"' : "[note]"}`);
    process.exit(1);
  }
  const response = noteParts.join(" ").trim();
  if (kind === "answered" && !response) {
    err("answer needs response text.");
    process.exit(1);
  }
  const res = await api<{ decision: { id: string; status: string } }>("POST", `/api/decisions/${encodeURIComponent(id)}/resolve`, {
    status: kind,
    response,
  });
  log(`Decision ${res.decision.id} → ${res.decision.status}`);
}

/* ---------------------------------- spawn --------------------------------- */

async function cmdSpawn(): Promise<void> {
  const slug = rest[0];
  if (!slug) {
    err("Usage: command-center spawn <project-slug>");
    process.exit(1);
  }
  const detail = await api<{
    project: { slug: string; name: string; brief: string };
    progress: { percent: number; verifiedPercent: number; remaining: number };
    goals: Array<{ id: string; title: string }>;
    tasks: Array<{ id: string; title: string; status: string; weight: number; goalId: string | null }>;
    pendingDecisions: Array<{ id: string }>;
    nextStep: string;
  }>("GET", `/api/projects/${encodeURIComponent(slug)}`);
  const goalName = new Map(detail.goals.map((g) => [g.id, g.title]));
  const open = detail.tasks.filter((t) => t.status === "todo" || t.status === "in_progress").slice(0, 12);
  const lines = open.map(
    (t) => `  - [${t.status === "in_progress" ? "in progress" : "todo"}] ${t.title}${t.goalId && goalName.has(t.goalId) ? ` (goal: ${goalName.get(t.goalId)})` : ""} · w${t.weight}`,
  );
  log(
    [
      `You are picking up project "${detail.project.slug}" (${detail.project.name}) in Command Center. The "command-center" MCP server is available in this session.`,
      `1. Call get_project with project "${detail.project.slug}" and read the brief, goals, tasks, pendingDecisions and nextStep.`,
      `2. Platform numbers (do not recompute or report your own): ${detail.progress.percent}% claimed, ${detail.progress.verifiedPercent}% verified, ${detail.progress.remaining} task(s) remaining.`,
      detail.pendingDecisions.length > 0
        ? `3. ${detail.pendingDecisions.length} approval request(s) are already waiting on the user — do not duplicate them; continue with other work.`
        : "3. No approvals are pending.",
      `4. nextStep: ${detail.nextStep}`,
      open.length > 0 ? `Open tasks:\n${lines.join("\n")}` : "No todo/in-progress tasks — ask the user what to add with add_task.",
      `5. Multi-session etiquette: call list_sessions, then register_session with your agent name and project "${detail.project.slug}". Pick a task nobody else is on, call start_task before working, and complete_task only when acceptance criteria are met — with real evidence (commit, test result, file path). Use block_task if stuck, request_permission then wait_for_decision when you need the user, and end_session with a short summary when done. Never report percentages yourself.`,
    ].join("\n"),
  );
}

/* --------------------------------- install -------------------------------- */

interface InstallTarget {
  name: string;
  file: string;
  apply: (raw: string) => string | null; // returns new content or null when already configured/unsupported
}

function mergeJson(transform: (cfg: Record<string, unknown>) => boolean): (raw: string) => string | null {
  return (raw) => {
    let cfg: Record<string, unknown>;
    try {
      cfg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return null;
    }
    if (transform(cfg)) return null;
    return `${JSON.stringify(cfg, null, 2)}\n`;
  };
}

function setMcpServers(cfg: Record<string, unknown>, key = "mcpServers"): boolean {
  const root = (cfg[key] && typeof cfg[key] === "object" ? cfg[key] : {}) as Record<string, unknown>;
  if (root["command-center"]) return true;
  root["command-center"] = { command: STDIO_BIN, args: STDIO_ARGS };
  cfg[key] = root;
  return false;
}

function installTargets(): InstallTarget[] {
  return [
    {
      name: "OpenCode",
      file: join(HOME, ".config", "opencode", "opencode.json"),
      apply: mergeJson((cfg) => {
        const mcp = (cfg.mcp && typeof cfg.mcp === "object" ? cfg.mcp : {}) as Record<string, unknown>;
        const servers = (mcp.servers && typeof mcp.servers === "object" ? mcp.servers : mcp) as Record<string, unknown>;
        if (servers["command-center"]) return true;
        servers["command-center"] = { type: "local", command: [STDIO_BIN, ...STDIO_ARGS], enabled: true };
        if (servers !== mcp) mcp.servers = servers;
        cfg.mcp = mcp;
        return false;
      }),
    },
    { name: "Claude Code (~/.claude.json)", file: join(HOME, ".claude.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Cursor", file: join(HOME, ".cursor", "mcp.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Windsurf", file: join(HOME, ".codeium", "windsurf", "mcp_config.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Antigravity", file: join(HOME, ".gemini", "config", "mcp_config.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Gemini CLI", file: join(HOME, ".gemini", "settings.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Qwen Code", file: join(HOME, ".qwen", "settings.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Qoder", file: join(HOME, ".qoder", "settings.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Kiro", file: join(HOME, ".kiro", "settings", "mcp.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Cline", file: join(HOME, ".cline", "data", "settings", "cline_mcp_settings.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Junie", file: join(HOME, ".junie", "mcp", "mcp.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Warp", file: join(HOME, ".warp", ".mcp.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Factory Droid", file: join(HOME, ".factory", "mcp.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    { name: "Devin CLI", file: join(HOME, ".config", "devin", "mcp_config.json"), apply: mergeJson((cfg) => setMcpServers(cfg)) },
    {
      name: "Kimi Code CLI",
      file: join(HOME, ".kimi-code", "mcp.json"),
      apply: mergeJson((cfg) => setMcpServers(cfg)),
    },
    {
      name: "OpenHands",
      file: join(HOME, ".openhands", "mcp.json"),
      apply: mergeJson((cfg) => setMcpServers(cfg)),
    },
    {
      name: "Amp",
      file: join(HOME, ".config", "amp", "settings.json"),
      apply: mergeJson((cfg) => setMcpServers(cfg, "amp.mcpServers")),
    },
    {
      name: "Crush",
      file: join(HOME, ".config", "crush", "crush.json"),
      apply: mergeJson((cfg) => {
        const mcp = (cfg.mcp && typeof cfg.mcp === "object" ? cfg.mcp : {}) as Record<string, unknown>;
        if (mcp["command-center"]) return true;
        mcp["command-center"] = { type: "stdio", command: STDIO_BIN, args: STDIO_ARGS };
        cfg.mcp = mcp;
        return false;
      }),
    },
    {
      name: "Zed",
      file: join(HOME, ".config", "zed", "settings.json"),
      apply: mergeJson((cfg) => {
        const cs = (cfg.context_servers && typeof cfg.context_servers === "object" ? cfg.context_servers : {}) as Record<string, unknown>;
        if (cs["command-center"]) return true;
        cs["command-center"] = { command: STDIO_BIN, args: STDIO_ARGS, env: {} };
        cfg.context_servers = cs;
        return false;
      }),
    },
    {
      name: "Kilo Code",
      file: join(HOME, ".config", "kilo", "kilo.jsonc"),
      apply: (raw) => {
        const cleaned = raw
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, "")
          .replace(/,(\s*[}\]])/g, "$1");
        return mergeJson((cfg) => {
          const mcp = (cfg.mcp && typeof cfg.mcp === "object" ? cfg.mcp : {}) as Record<string, unknown>;
          if (mcp["command-center"]) return true;
          mcp["command-center"] = { type: "local", command: [STDIO_BIN, ...STDIO_ARGS], enabled: true };
          cfg.mcp = mcp;
          return false;
        })(cleaned);
      },
    },
    {
      name: "Codex CLI",
      file: join(HOME, ".codex", "config.toml"),
      apply: (raw) => {
        if (raw.includes("[mcp_servers.command-center]")) return null;
        const block = `\n[mcp_servers.command-center]\ncommand = "${STDIO_BIN}"\nargs = [${STDIO_ARGS.map((a) => `"${a}"`).join(", ")}]\n`;
        return `${raw.replace(/\s*$/, "")}\n${block}`;
      },
    },
  ];
}

function cmdInstall(): void {
  const dryRun = rest.includes("--dry-run");
  const force = rest.includes("--all");
  let configured = 0;
  for (const target of installTargets()) {
    if (!existsSync(target.file)) {
      if (force) log(`skip   ${target.name} — config not found at ${target.file}`);
      continue;
    }
    try {
      const raw = readFileSync(target.file, "utf8");
      const next = target.apply(raw);
      if (next === null) {
        log(`ok     ${target.name} — command-center already configured (or file cannot be auto-edited)`);
        continue;
      }
      if (dryRun) {
        log(`would  ${target.name} → add command-center to ${target.file}`);
        configured += 1;
        continue;
      }
      const backup = `${target.file}.bak-command-center-${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 12)}`;
      copyFileSync(target.file, backup);
      writeFileSync(target.file, next, "utf8");
      log(`added  ${target.name} → ${target.file}  (backup: ${backup})`);
      configured += 1;
    } catch (e) {
      log(`error  ${target.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (configured === 0) log("No existing agent configs were changed. Install an agent (or create its config), then re-run.");
  else log(`\nDone. Restart those agents to load the command-center MCP (it auto-starts this engine and tracks sessions).`);
}

async function cmdDoctor(): Promise<void> {
  const major = Number(process.versions.node.split(".")[0]);
  log(`node        ${process.version} ${major >= 24 ? "✓" : "✗ (Node 24+ recommended)"}`);
  log(`engine      ${BASE}`);
  try {
    const health = await fetch(`${BASE}/health`);
    log(`health      ${health.ok ? "✓ reachable" : `✗ HTTP ${health.status}`}`);
  } catch {
    log("health      ✗ not reachable — start it with: command-center");
    return;
  }
  try {
    await resolveToken();
    const ov = await api<OverviewLike>("GET", "/api/overview");
    log(`token       ✓ workspace "${ov.workspace.name}"`);
    log(`workspace   ${ov.totals.projects} projects · ${ov.sessions.summary.active} live sessions · ${ov.pendingDecisions.length} waiting`);
  } catch (e) {
    log(`token       ✗ ${e instanceof Error ? e.message : String(e)}`);
  }
}

function usage(): void {
  log(`command-center — local MCP engine + CLI companion

Usage:
  command-center                          start the local engine (http://127.0.0.1:8787)
  command-center status                   workspace summary (projects, agents, approvals, prompts)
  command-center sessions                 live agent sessions
  command-center watch [--once]           follow new activity and approvals live
  command-center prompt <text> [--project <slug>] [--session <id>]
                                          send an instruction to agents (they read it via get_inbox)
  command-center messages                 recent prompts and delivery status
  command-center approve <id> [note]      approve a pending request
  command-center deny <id> [note]         deny a pending request
  command-center answer <id> <text>       answer a question/decision
  command-center spawn <project>          print a handoff prompt for a new agent session
  command-center install [--all] [--dry-run]
                                          auto-add the command-center MCP to detected agent configs
  command-center doctor                   check node, engine reachability and token

Environment: CC_URL (default http://127.0.0.1:8787), CC_TOKEN (optional), CC_DATA_FILE, CC_TOKEN_FILE.`);
}

async function main(): Promise<void> {
  switch (cmd) {
    case "start":
    case "serve":
    case "engine":
      startEngine();
      return;
    case "help":
    case "--help":
    case "-h":
      usage();
      return;
    case "status":
      return cmdStatus();
    case "sessions":
      return cmdSessions();
    case "watch":
      return cmdWatch();
    case "prompt":
      return cmdPrompt();
    case "messages":
      return cmdMessages();
    case "approve":
      return resolveDecision("approved");
    case "deny":
      return resolveDecision("denied");
    case "answer":
      return resolveDecision("answered");
    case "spawn":
      return cmdSpawn();
    case "install":
      cmdInstall();
      return;
    case "doctor":
      return cmdDoctor();
    default:
      err(`Unknown command "${cmd}". Run: command-center help`);
      process.exit(1);
  }
}

main().catch((e) => {
  err(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
