/**
 * Seed a running Command Center API with a realistic demo workspace.
 *
 *   npm run dev          # terminal 1 (API on http://127.0.0.1:8787)
 *   npm run seed         # terminal 2
 *
 * Everything is created through the public API and the MCP endpoint, exactly like
 * a real agent and user would — so this also acts as an end-to-end smoke test.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BASE = (process.env.CC_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const SECRET = process.env.BOOTSTRAP_SECRET ?? "dev-bootstrap-secret";
const MCP_URL = `${BASE}/mcp`;

let token = "";
let rpcId = 0;

async function main() {
  const isDefaultLocal = /^https?:\/\/(127\.0\.0\.1|localhost):8787\/?$/.test(BASE);
  // Demo data is opt-in: never mix fake projects/sessions into the real local workspace by accident.
  if (isDefaultLocal && process.env.SEED_DEMO !== "1") {
    console.error("");
    console.error("  This script adds DEMO data: 4 fictional projects and fictional agent sessions.");
    console.error("  It is meant for screenshots and UI demos, not for your real work.");
    console.error("  Refusing to add it to your real local workspace on http://127.0.0.1:8787.");
    console.error("");
    console.error("  If you really want the demo (it will fill this workspace with fake data):");
    console.error("    PowerShell:  $env:SEED_DEMO=\"1\"; npm run seed");
    console.error("    bash/zsh:    SEED_DEMO=1 npm run seed");
    console.error("  To get rid of demo data again: stop the engine, delete data/command-center.sqlite*,");
    console.error("  data/local-token.txt and data/demo-token.txt, then start the engine again.");
    console.error("");
    console.error("  For REAL use: skip seeding. Paste the dashboard's agent setup prompt into your agent");
    console.error("  and real projects/sessions will appear as the agent reports them.");
    console.error("");
    process.exit(1);
  }
  // 1. Use the local engine's workspace when available (zero-paste mode),
  //    otherwise bootstrap a fresh workspace like a hosted setup would.
  const localTokenFile = resolve("data/local-token.txt");
  let tokenCandidate = process.env.CC_TOKEN?.trim() ?? "";
  if (!tokenCandidate && isDefaultLocal && existsSync(localTokenFile)) {
    tokenCandidate = readFileSync(localTokenFile, "utf8").trim();
  }
  let workspaceId = "";
  if (tokenCandidate) {
    const ovRes = await fetch(`${BASE}/api/overview`, {
      headers: { authorization: `Bearer ${tokenCandidate}` },
    });
    const ov = ovRes.ok ? ((await ovRes.json()) as any) : null;
    if (!ov?.workspace) {
      throw new Error("The local engine rejected its token. Is the engine running on " + BASE + "?");
    }
    if (Array.isArray(ov.projects) && ov.projects.length > 0) {
      throw new Error(
        "This workspace already has projects. Reset the local demo by deleting data/command-center.sqlite* and data/local-token.txt, restarting the engine, then running npm run seed again.",
      );
    }
    token = tokenCandidate;
    workspaceId = ov.workspace.id;
    console.log("  Seeding into the local engine workspace (the dashboard connects automatically).");
  } else {
    const boot = await fetch(`${BASE}/api/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bootstrap-secret": SECRET },
      body: JSON.stringify({ name: "Demo workspace" }),
    });
    if (!boot.ok) {
      const text = await boot.text();
      throw new Error(
        `Bootstrap failed (${boot.status}): ${text}. Is the API running with the expected BOOTSTRAP_SECRET?`,
      );
    }
    const booted = (await boot.json()) as { token: string; workspaceId: string };
    token = booted.token;
    workspaceId = booted.workspaceId;
  }

  // 2. Projects ------------------------------------------------------------
  await createProject(
    "taskflow",
    "TaskFlow — Team Task Manager",
    "A web app where small teams plan sprints and move tasks across a shared board. " +
      "Sign up with a magic link, create a project, invite teammates, drag tasks across To do / Doing / Done, " +
      "and leave comments on a task. Stack: Next.js (App Router), TypeScript, Tailwind, SQLite in dev / Postgres in prod, deployed to Vercel. " +
      "Definition of done: a new user can sign up, create a project, add and move tasks, and the app is deployed to staging with a health check.",
  );
  await createProject(
    "portfolio",
    "Portfolio Redesign",
    "Personal portfolio for a product designer: case-study pages, a writing section, an about page and a contact form. " +
      "Should feel editorial and fast, work without JavaScript for reading, and be easy to update from Markdown. " +
      "Stack: Astro + MDX, deployed to Cloudflare Pages.",
  );
  await createProject(
    "atlas-gateway",
    "Atlas API Gateway",
    "Edge API gateway that fronts internal services: JWT validation, per-key rate limits, request routing and structured logs. " +
      "Target: Cloudflare Workers + D1. Must be deployable to staging with one command and expose a /metrics endpoint.",
  );
  await createProject(
    "pulse-mobile",
    "Pulse Mobile — Habit Tracker",
    "A calm habit tracker for iOS and Android: create habits, check in daily, see streaks, and get gentle local reminders. " +
      "Stack: React Native (Expo), SQLite, local notifications. Definition of done: habits persist locally, daily check-in updates streaks, reminders fire, and a TestFlight build is shareable.",
  );

  // 3. Portfolio stays in "planning" on purpose (no agent has planned it yet).

  // 4. TaskFlow ------------------------------------------------------------
  {
    const slug = "taskflow";
    const plan = await tool("submit_plan", {
      project: slug,
      goals: [
        {
          key: "foundation",
          title: "App foundation",
          description: "A runnable, deployable app skeleton with schema and CI.",
        },
        {
          key: "auth",
          title: "Accounts & sign-in",
          description: "Magic-link authentication, sessions and workspace invites.",
        },
        {
          key: "board",
          title: "Projects & task board",
          description: "Kanban board with drag-and-drop, task details and live updates.",
        },
        {
          key: "ship",
          title: "Ship to production",
          description: "Staging deployment, observability and documentation.",
        },
      ],
      tasks: [
        {
          title: "Scaffold Next.js app with TypeScript, Tailwind and SQLite",
          goal: "foundation",
          description: "App Router, lint, formatting, base layout and design tokens.",
          acceptance: ["npm run build passes", "npm run lint passes", "Base layout renders"],
          weight: 1,
          estimate: "1-2h",
        },
        {
          title: "Define schema and migrations for users, projects and tasks",
          goal: "foundation",
          description: "Tables, indexes and a migration runner usable in dev and prod.",
          acceptance: ["Migration runs clean on empty DB", "Rollback tested", "Types generated"],
          weight: 2,
          estimate: "2h",
        },
        {
          title: "Email magic-link login and sessions",
          goal: "auth",
          description: "Request a magic link, verify the token, create a session cookie.",
          acceptance: ["Valid link signs the user in", "Expired link is rejected", "Cookie is httpOnly"],
          weight: 2,
          estimate: "3h",
        },
        {
          title: "Members and workspace invites",
          goal: "auth",
          description: "Invite a teammate by email and add them to a workspace.",
          acceptance: ["Invite email is sent", "Invited user joins the workspace", "Duplicate invite is handled"],
          weight: 1,
          estimate: "2h",
        },
        {
          title: "Kanban board with drag-and-drop persistence",
          goal: "board",
          description: "Three columns, drag tasks between columns, persist order per column.",
          acceptance: ["Drag persists after refresh", "Works with keyboard", "Empty states handled"],
          weight: 3,
          estimate: "4-5h",
        },
        {
          title: "Task detail drawer with comments",
          goal: "board",
          description: "Open a task from the board, edit title/description and post comments.",
          acceptance: ["Drawer opens from any task", "Comments are saved and listed", "Optimistic update rolls back on error"],
          weight: 2,
          estimate: "3h",
        },
        {
          title: "Real-time updates for board changes",
          goal: "board",
          description: "Push task moves and comments to other connected clients.",
          acceptance: ["Second browser sees moves live", "Reconnects after network drop"],
          weight: 2,
          estimate: "3h",
        },
        {
          title: "Deploy to Vercel with a staging database",
          goal: "ship",
          description: "Preview and staging environments connected to a managed Postgres database.",
          acceptance: ["Staging URL is reachable", "Migrations run on deploy", "Secrets are not in the repo"],
          weight: 2,
          estimate: "1-2h",
        },
        {
          title: "Health check endpoint and error tracking",
          goal: "ship",
          description: "/api/health plus error reporting on server and client.",
          acceptance: ["Health returns 200 and DB status", "Unhandled errors reach the tracker"],
          weight: 1,
          estimate: "1-2h",
        },
        {
          title: "Write README and onboarding guide",
          goal: "ship",
          description: "Local setup, environment variables, scripts and architecture notes.",
          acceptance: ["A new dev can run the app from the README", "All env vars documented"],
          weight: 1,
          estimate: "1h",
        },
      ],
    });

    const id = (title: string): string => {
      const t = (plan.tasks as Array<{ id: string; title: string }>).find((x) =>
        x.title.startsWith(title),
      );
      if (!t) throw new Error(`Seed task not found: ${title}`);
      return t.id;
    };

    // Foundation: built, completed with evidence, and verified by the user.
    await tool("start_task", { project: slug, taskId: id("Scaffold"), owner: "codex-1" });
    await tool("complete_task", {
      project: slug,
      taskId: id("Scaffold"),
      summary: "Scaffolded the App Router app with Tailwind design tokens and lint. Build passes.",
      evidence: [
        { type: "commit", ref: "a3f9c21" },
        { type: "test", ref: "npm run build && npm run lint" },
      ],
    });
    await rest("POST", `/api/projects/${slug}/tasks/${id("Scaffold")}/verify`, {
      note: "Checked build output locally",
    });

    await tool("start_task", { project: slug, taskId: id("Define schema"), owner: "codex-1" });
    await tool("complete_task", {
      project: slug,
      taskId: id("Define schema"),
      summary: "Added users, workspaces, projects, tasks and comments schema with migration runner.",
      evidence: [
        { type: "commit", ref: "b7d2e04" },
        { type: "file", ref: "db/schema.sql" },
        { type: "test", ref: "npm run db:migrate -- --dry-run" },
      ],
    });
    await rest("POST", `/api/projects/${slug}/tasks/${id("Define schema")}/verify`, {
      note: "Migration and generated types reviewed",
    });
    await tool("post_update", {
      project: slug,
      message: "Foundation is verified. Starting authentication next.",
    });

    // Auth: one question for the user, resolved mid-flight, then work completes.
    await tool("start_task", { project: slug, taskId: id("Email magic-link"), owner: "claude-2" });
    const authQuestion = await tool("request_permission", {
      project: slug,
      taskId: id("Email magic-link"),
      kind: "decision",
      prompt: "Use Resend (free tier) for magic-link emails instead of Postmark? Resend has a simpler key setup and better logs.",
    });
    await rest("POST", `/api/decisions/${authQuestion.id}/resolve`, {
      status: "approved",
      response: "Yes — Resend. Keep the API key in .env.local and never commit it.",
    });
    await tool("complete_task", {
      project: slug,
      taskId: id("Email magic-link"),
      summary: "Magic-link request, token verification and httpOnly session cookie implemented with Resend.",
      evidence: [
        { type: "commit", ref: "c41a8e9" },
        { type: "test", ref: "npm run test -- auth" },
        { type: "url", ref: "https://staging.taskflow.demo/login" },
      ],
    });

    await tool("start_task", { project: slug, taskId: id("Members and workspace"), owner: "claude-2" });
    await tool("complete_task", {
      project: slug,
      taskId: id("Members and workspace"),
      summary: "Invite flow with email, role assignment and duplicate handling.",
      evidence: [
        { type: "commit", ref: "d9b3f77" },
        { type: "test", ref: "npm run test -- workspace" },
      ],
    });
    await tool("post_update", {
      project: slug,
      message: "Sessions are working on staging — login and invites are done. Board UI is next.",
    });

    // Board: one done (claimed), one in progress, one blocked with a pending permission.
    await tool("start_task", { project: slug, taskId: id("Kanban board"), owner: "codex-1" });
    await tool("complete_task", {
      project: slug,
      taskId: id("Kanban board"),
      summary: "Three-column board with accessible drag-and-drop and persisted ordering.",
      evidence: [
        { type: "commit", ref: "e2a6c05" },
        { type: "test", ref: "npm run test:e2e -- board.spec.ts" },
        { type: "url", ref: "https://staging.taskflow.demo/board" },
      ],
    });
    await tool("start_task", { project: slug, taskId: id("Task detail drawer"), owner: "claude-2" });
    await tool("post_update", {
      project: slug,
      taskId: id("Task detail drawer"),
      message: "Drawer shell and inline editing are in. Comment thread and optimistic rollback still to do.",
    });
    await tool("block_task", {
      project: slug,
      taskId: id("Real-time updates"),
      reason: "Needs a Redis instance for pub/sub; waiting for your approval to provision Upstash on staging.",
    });
    await tool("request_permission", {
      project: slug,
      taskId: id("Real-time updates"),
      prompt: "Allow me to create an Upstash Redis database (free tier) for staging real-time updates? It needs your account login and I will store the URL in Vercel env vars.",
    });
    await tool("post_update", {
      project: slug,
      message: "Blocked on Redis credentials for live board updates. Continuing with the task detail drawer meanwhile.",
    });

    // Live sessions on TaskFlow: one agent hit a 5-hour rate limit, another keeps working.
    const claudeSess = await tool("register_session", {
      project: slug,
      agent: "Claude Code · claude-opus-4.5",
      taskId: id("Task detail drawer"),
      note: "Implementing the comment thread and optimistic rollback.",
    });
    await tool("start_task", { project: slug, taskId: id("Deploy to Vercel"), owner: "codex-2" });
    const codexSess = await tool("register_session", {
      project: slug,
      agent: "Codex CLI · gpt-5.2-codex",
      taskId: id("Deploy to Vercel"),
      note: "Configuring preview environment variables.",
    });
    await tool("heartbeat_session", {
      sessionId: codexSess.id,
      note: "Preview deployment is building; checking env vars.",
    });
    await tool("report_rate_limit", {
      sessionId: claudeSess.id,
      project: slug,
      retryAfterMinutes: 140,
      window: "5-hour window",
      message: "API rate limit reached while refactoring the comment thread. Work is paused and will resume when the window resets.",
    });
  }

  // 5. Atlas API Gateway ---------------------------------------------------
  {
    const slug = "atlas-gateway";
    const plan = await tool("submit_plan", {
      project: slug,
      goals: [
        { key: "core", title: "Core gateway", description: "Routing, JWT validation and rate limiting at the edge." },
        { key: "ops", title: "Observability", description: "Structured logs, metrics and a deploy pipeline." },
      ],
      tasks: [
        {
          title: "Request router with path and method matching",
          goal: "core",
          acceptance: ["Routes match path + method", "404 and 405 return JSON errors", "Unit tests cover matching"],
          weight: 2,
          estimate: "2h",
        },
        {
          title: "JWT validation middleware",
          goal: "core",
          acceptance: ["Valid token passes", "Expired or wrong-issuer token is rejected", "JWKS is cached"],
          weight: 3,
          estimate: "3-4h",
        },
        {
          title: "Structured request logging",
          goal: "ops",
          acceptance: ["One JSON line per request", "Request id is propagated", "Secrets are redacted"],
          weight: 1,
          estimate: "1-2h",
        },
        {
          title: "Rate limiter: token bucket per API key",
          goal: "core",
          acceptance: ["Burst and refill behave per spec", "429 includes Retry-After", "Works across isolates"],
          weight: 2,
          estimate: "3h",
        },
        {
          title: "Metrics endpoint and dashboard panels",
          goal: "ops",
          acceptance: ["/metrics exposes latency and error counts", "Panel shows p95 latency"],
          weight: 2,
          estimate: "2-3h",
        },
        {
          title: "Staging deploy pipeline",
          goal: "core",
          acceptance: ["One command deploys to staging", "Smoke test runs after deploy"],
          weight: 2,
          estimate: "2h",
        },
      ],
    });
    const id = (title: string): string => {
      const t = (plan.tasks as Array<{ id: string; title: string }>).find((x) =>
        x.title.startsWith(title),
      );
      if (!t) throw new Error(`Seed task not found: ${title}`);
      return t.id;
    };

    await tool("start_task", { project: slug, taskId: id("Request router") });
    await tool("complete_task", {
      project: slug,
      taskId: id("Request router"),
      summary: "Router matches method + path and returns consistent JSON errors.",
      evidence: [{ type: "commit", ref: "f10c9aa" }, { type: "test", ref: "npm run test -- router" }],
    });
    await tool("verify_task", { project: slug, taskId: id("Request router"), note: "Router tests pass locally." });

    await tool("start_task", { project: slug, taskId: id("JWT validation") });
    await tool("complete_task", {
      project: slug,
      taskId: id("JWT validation"),
      summary: "JWT middleware validates signature, issuer and expiry with a cached JWKS.",
      evidence: [
        { type: "commit", ref: "2b8e1d4" },
        { type: "test", ref: "npm run test -- jwt" },
        { type: "file", ref: "src/middleware/jwt.ts" },
      ],
    });

    await tool("start_task", { project: slug, taskId: id("Structured request") });
    await tool("complete_task", {
      project: slug,
      taskId: id("Structured request"),
      summary: "One JSON log line per request with request id and redacted authorization headers.",
      evidence: [{ type: "commit", ref: "77ad0c3" }, { type: "test", ref: "npm run test -- logging" }],
    });
    await tool("verify_task", { project: slug, taskId: id("Structured request"), note: "Sample log lines checked." });

    await tool("start_task", { project: slug, taskId: id("Rate limiter") });
    const opsGoal = (plan.goals as Array<{ key?: string; id: string }>).find((g) => g.key === "ops");
    if (!opsGoal) throw new Error("Seed goal not found: ops");
    await tool("add_task", {
      project: slug,
      title: "Document API key lifecycle in README",
      goal: opsGoal.id,
      description: "How keys are issued, rotated and revoked.",
      acceptance: ["Section added to README", "Key rotation steps included"],
      weight: 1,
      estimate: "30m",
    });
    await tool("post_update", {
      project: slug,
      message: "Core routing, JWT and logs are in. Rate limiter is mid-way; needs a decision on the staging hostname.",
    });
    await tool("request_permission", {
      project: slug,
      kind: "question",
      prompt: "Which hostname should the staging gateway use: api.staging.atlas.dev or gateway.staging.atlas.dev?",
    });

    const atlasSess = await tool("register_session", {
      project: slug,
      agent: "OpenCode · claude-sonnet-4.5",
      taskId: id("Rate limiter"),
      note: "Implementing token bucket with Durable Object alarms.",
    });
    await tool("heartbeat_session", {
      sessionId: atlasSess.id,
      note: "Writing token bucket tests.",
    });
  }

  // 5b. Pulse Mobile ----------------------------------------------------------
  {
    const slug = "pulse-mobile";
    const plan = await tool("submit_plan", {
      project: slug,
      goals: [
        { key: "core", title: "Habit loop", description: "Create habits, check in daily and keep streaks accurate." },
        { key: "ship", title: "Beta release", description: "Reminders, summary screen and a shareable TestFlight build." },
      ],
      tasks: [
        {
          title: "Design onboarding and first-run screens",
          goal: "core",
          description: "Three calm screens: welcome, pick your first habit, reminder time.",
          acceptance: ["Three-screen flow works", "Copy reviewed", "Accessible labels on controls"],
          weight: 1,
          estimate: "2h",
        },
        {
          title: "Build habit creation and editing",
          goal: "core",
          description: "Name, colour, frequency and reminder toggle.",
          acceptance: ["Habits save to SQLite", "Edit and archive work", "Empty state handled"],
          weight: 2,
          estimate: "3h",
        },
        {
          title: "Daily check-in and streak calculation",
          goal: "core",
          description: "One tap check-in; streak increments once per day and handles time zones.",
          acceptance: ["Check-in updates streak", "Missed day breaks streak correctly", "Works offline"],
          weight: 3,
          estimate: "3-4h",
        },
        {
          title: "Local notification reminders",
          goal: "ship",
          description: "Schedule daily reminders per habit with a gentle default time.",
          acceptance: ["Reminder fires at chosen time", "Turning a habit off cancels it"],
          weight: 2,
          estimate: "2h",
        },
        {
          title: "Weekly progress summary screen",
          goal: "ship",
          description: "Simple week grid and completion rate per habit.",
          acceptance: ["Shows last 7 days", "Handles habits created mid-week"],
          weight: 1,
          estimate: "1-2h",
        },
        {
          title: "TestFlight build and beta invite",
          goal: "ship",
          description: "Expo build uploaded to TestFlight with an internal tester group.",
          acceptance: ["Build installs on a device", "Invite link works"],
          weight: 1,
          estimate: "1h",
        },
      ],
    });
    const id = (title: string): string => {
      const t = (plan.tasks as Array<{ id: string; title: string }>).find((x) =>
        x.title.startsWith(title),
      );
      if (!t) throw new Error(`Seed task not found: ${title}`);
      return t.id;
    };

    await tool("start_task", { project: slug, taskId: id("Design onboarding"), owner: "antigravity-1" });
    await tool("complete_task", {
      project: slug,
      taskId: id("Design onboarding"),
      summary: "Three-screen onboarding flow implemented with reviewed copy and accessible controls.",
      evidence: [{ type: "commit", ref: "9c41be2" }, { type: "url", ref: "https://figma.example.com/pulse/onboarding" }],
    });
    await tool("verify_task", { project: slug, taskId: id("Design onboarding"), note: "Walked through the flow on device." });

    await tool("start_task", { project: slug, taskId: id("Build habit creation"), owner: "antigravity-1" });
    await tool("complete_task", {
      project: slug,
      taskId: id("Build habit creation"),
      summary: "Habit create/edit/archive with SQLite persistence and empty state.",
      evidence: [{ type: "commit", ref: "d7f20a1" }, { type: "test", ref: "npm run test -- habits" }],
    });

    await tool("start_task", { project: slug, taskId: id("Daily check-in"), owner: "antigravity-1" });
    await tool("post_update", {
      project: slug,
      taskId: id("Daily check-in"),
      message: "Streak logic is in; checking time-zone edge cases and offline behaviour next.",
    });

    const pulseSess = await tool("register_session", {
      project: slug,
      agent: "Antigravity · Gemini 3 Pro",
      taskId: id("Daily check-in"),
      note: "Wiring streak calculation and local persistence.",
    });
    await tool("heartbeat_session", { sessionId: pulseSess.id, note: "Testing streak reset across midnight." });
    const reviewSess = await tool("register_session", {
      project: slug,
      agent: "Command Code · grok-code",
      note: "Reviewing onboarding copy and preparing the TestFlight checklist.",
    });
    await tool("heartbeat_session", {
      sessionId: reviewSess.id,
      status: "idle",
      note: "Waiting for updated onboarding copy from the user.",
    });
  }

  // 6. Backdate demo history (local only) so trend charts show a realistic
  //    multi-day curve. The API always records real timestamps for real work.
  backdateDemoHistory(workspaceId);

  // 7. Report --------------------------------------------------------------
  mkdirSync("data", { recursive: true });
  try {
    writeFileSync("data/demo-token.txt", `${token}\n`, "utf8");
  } catch {
    /* non-fatal */
  }
  console.log("");
  console.log("  Demo workspace ready.");
  console.log(`  API:        ${BASE}`);
  console.log(`  MCP:        ${MCP_URL}`);
  console.log(`  Token:      ${token}`);
  console.log(`  Saved to:   data/demo-token.txt`);
  console.log("");
  console.log("  Open the dashboard — the local engine connects automatically when it is running.");
  console.log("  You should see 4 projects, live agent sessions and one rate-limited agent.");
  console.log("");
}

async function createProject(slug: string, name: string, brief: string): Promise<void> {
  await rest("POST", "/api/projects", { slug, name, brief });
}

async function rest(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let payload: any = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  if (!res.ok) {
    throw new Error(`${method} ${path} failed (${res.status}): ${text}`);
  }
  return payload;
}

async function tool(name: string, args: Record<string, unknown>): Promise<any> {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: ++rpcId,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as any;
  if (body.error) throw new Error(`${name}: ${body.error.message}`);
  const result = body.result;
  const text: string = result?.content?.[0]?.text ?? "";
  if (!result || result.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

/**
 * Demo-only nicety: when seeding a local SQLite database, re-time the freshly
 * seeded events, snapshots and decisions across the last ~12 days so the trend
 * and activity charts have something real-looking to draw. Skips silently for
 * remote targets or when SEED_BACKDATE=0.
 */
function backdateDemoHistory(workspaceId: string): void {
  if (process.env.SEED_BACKDATE === "0") return;
  const dbPath = resolve(process.env.DATA_FILE ?? "./data/command-center.sqlite");
  if (!existsSync(dbPath)) return;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 4000;");
    const projects = db
      .prepare("SELECT id FROM projects WHERE workspace_id = ? ORDER BY created_at ASC")
      .all(workspaceId) as Array<{ id: string }>;
    if (projects.length === 0) return;

    const events = db
      .prepare(
        `SELECT e.id, e.project_id, e.type, e.data FROM events e
         JOIN projects p ON p.id = e.project_id
         WHERE p.workspace_id = ? ORDER BY e.id ASC`,
      )
      .all(workspaceId) as Array<{ id: number; project_id: string; type: string; data: string }>;

    // Interleave each project's events round-robin (keeping per-project order)
    // so projects progress in parallel across the demo timeline.
    const queues = new Map<string, typeof events>();
    for (const p of projects) queues.set(p.id, []);
    for (const e of events) queues.get(e.project_id)?.push(e);
    const ordered: typeof events = [];
    let remaining = events.length;
    while (remaining > 0) {
      for (const p of projects) {
        const q = queues.get(p.id)!;
        const next = q.shift();
        if (next) {
          ordered.push(next);
          remaining -= 1;
        }
      }
    }
    const spanMs = 11.6 * 86_400_000;
    const now = Date.now();
    const timeOf = new Map<number, string>();
    ordered.forEach((e, i) => {
      const t = new Date(now - spanMs + (spanMs * (i + 1)) / ordered.length).toISOString();
      timeOf.set(e.id, t);
      db!.prepare("UPDATE events SET created_at = ? WHERE id = ?").run(t, e.id);
    });

    // Snapshots happened alongside the matching progress events.
    const progressTypes = new Set([
      "plan_submitted",
      "task_added",
      "task_completed",
      "task_verified",
      "task_reopened",
    ]);
    for (const p of projects) {
      const times = events
        .filter((e) => e.project_id === p.id && progressTypes.has(e.type))
        .map((e) => timeOf.get(e.id)!)
        .sort();
      const snaps = db
        .prepare("SELECT id FROM progress_snapshots WHERE project_id = ? ORDER BY id ASC")
        .all(p.id) as Array<{ id: number }>;
      snaps.forEach((s, i) => {
        const t = times[Math.min(i, times.length - 1)] ?? new Date(now - 3600_000).toISOString();
        db!.prepare("UPDATE progress_snapshots SET created_at = ? WHERE id = ?").run(t, s.id);
      });
    }

    // Decisions + task completion timestamps follow their events.
    for (const e of events) {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(e.data) as Record<string, unknown>;
      } catch {
        continue;
      }
      const t = timeOf.get(e.id)!;
      if (e.type === "decision_requested" && typeof data.decisionId === "string") {
        db.prepare("UPDATE decisions SET created_at = ? WHERE id = ?").run(t, data.decisionId);
      }
      if (e.type === "decision_resolved" && typeof data.decisionId === "string") {
        db.prepare("UPDATE decisions SET resolved_at = ? WHERE id = ?").run(t, data.decisionId);
      }
    }
    const completed = db
      .prepare(
        `SELECT e.task_id, e.created_at FROM events e
         JOIN projects p ON p.id = e.project_id
         WHERE p.workspace_id = ? AND e.type = 'task_completed' AND e.task_id IS NOT NULL
         ORDER BY e.id ASC`,
      )
      .all(workspaceId) as Array<{ task_id: string; created_at: string }>;
    for (const c of completed) {
      db.prepare("UPDATE tasks SET completed_at = ? WHERE id = ?").run(c.created_at, c.task_id);
    }

    db.close();
    console.log("  Demo history spread across the last ~12 days for the trend charts.");
  } catch (err) {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    console.log(`  (Demo history not backdated: ${err instanceof Error ? err.message : String(err)})`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
