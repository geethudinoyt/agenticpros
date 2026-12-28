import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { computeProgress, deriveProjectStatus } from "../src/core/progress.ts";
import type { Task } from "../src/core/types.ts";
import { createApp } from "../src/http/app.ts";
import { createWorkspace } from "../src/core/ops.ts";
import { MIGRATIONS } from "../src/store/schema.ts";
import { SqliteDriver } from "../src/store/sqlite-driver.ts";
import { SqlStore } from "../src/store/sql-store.ts";

function task(partial: Partial<Task> & { id: string; weight?: number; status?: Task["status"] }): Task {
  return {
    projectId: "p",
    goalId: null,
    title: partial.id,
    description: "",
    acceptance: [] as string[],
    dependsOn: [] as string[],
    weight: 1,
    estimate: "",
    status: "todo",
    owner: "",
    evidence: [],
    note: "",
    position: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    ...partial,
  };
}

test("progress is weighted and separates claimed from verified", () => {
  const tasks = [
    task({ id: "a", weight: 1, status: "verified" }),
    task({ id: "b", weight: 2, status: "done" }),
    task({ id: "c", weight: 3, status: "in_progress" }),
    task({ id: "d", weight: 4, status: "todo" }),
    task({ id: "e", weight: 10, status: "cancelled" }),
  ];
  const p = computeProgress(tasks);
  assert.equal(p.totalWeight, 10);
  assert.equal(p.completedWeight, 3);
  assert.equal(p.percent, 30);
  assert.equal(p.verifiedPercent, 10);
  assert.equal(p.remaining, 2);
  assert.equal(p.counts.verified, 1);
  assert.equal(p.counts.cancelled, 1);
  assert.equal(p.complete, false);
});

test("progress handles empty and complete projects", () => {
  assert.deepEqual(
    { percent: computeProgress([]).percent, complete: computeProgress([]).complete },
    { percent: 0, complete: false },
  );
  assert.equal(deriveProjectStatus([]), "planning");
  const done = [task({ id: "a", status: "done" }), task({ id: "b", status: "verified" })];
  const p = computeProgress(done);
  assert.equal(p.percent, 100);
  assert.equal(p.verifiedPercent, 50);
  assert.equal(p.complete, true);
  assert.equal(deriveProjectStatus(done), "complete");
});

let driver: SqliteDriver;
let app: ReturnType<typeof createApp>;
let token: string;

beforeEach(async () => {
  driver = new SqliteDriver(":memory:");
  const store = new SqlStore(driver);
  await store.migrate();
  app = createApp({ store, bootstrapSecret: "test-secret" });
  const res = await app.request("/api/bootstrap", {
    method: "POST",
    headers: { "content-type": "application/json", "x-bootstrap-secret": "test-secret" },
    body: JSON.stringify({ name: "Test workspace" }),
  });
  assert.equal(res.status, 201);
  token = ((await res.json()) as { token: string }).token;
  assert.match(token, /^cc_[0-9a-f]{48}$/);
});

afterEach(() => {
  driver.close();
});

async function api(method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

let rpcId = 0;

async function rpc(method: string, params?: unknown) {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function tool(name: string, args: Record<string, unknown> = {}) {
  const res = await rpc("tools/call", { name, arguments: args });
  assert.equal(res.status, 200);
  const result = res.body.result;
  assert.ok(result, `tool ${name} returned no result: ${JSON.stringify(res.body)}`);
  return {
    isError: result.isError === true,
    text: result.content[0].text as string,
    data: result.isError ? null : JSON.parse(result.content[0].text),
  };
}

test("auth is enforced", async () => {
  const noAuth = await app.request("/api/projects");
  assert.equal(noAuth.status, 401);
  const badBootstrap = await app.request("/api/bootstrap", {
    method: "POST",
    headers: { "content-type": "application/json", "x-bootstrap-secret": "wrong" },
    body: JSON.stringify({ name: "x" }),
  });
  assert.equal(badBootstrap.status, 403);
  const mcpNoAuth = await app.request("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(mcpNoAuth.status, 401);
});

test("MCP handshake exposes tools and instructions", async () => {
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assert.equal(init.body.result.serverInfo.name, "command-center");
  assert.match(init.body.result.instructions, /computed|compute/i);
  assert.ok(init.body.result.capabilities.tools);

  const list = await rpc("tools/list");
  const names = list.body.result.tools.map((t: { name: string }) => t.name);
  for (const expected of [
    "get_project",
    "submit_plan",
    "start_task",
    "complete_task",
    "verify_task",
    "block_task",
    "request_permission",
    "check_decision",
    "list_projects",
    "get_progress",
  ]) {
    assert.ok(names.includes(expected), `missing tool ${expected}`);
  }
  const submit = list.body.result.tools.find((t: { name: string }) => t.name === "submit_plan");
  assert.ok(submit.inputSchema.properties.goals);
  assert.equal(submit.inputSchema.$schema, undefined);

  // notification gets no body
  const notif = await app.request("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  assert.equal(notif.status, 202);

  const unknown = await rpc("tools/call", { name: "nope", arguments: {} });
  assert.equal(unknown.body.error.code, -32602);
});

test("full agent loop: plan, work, evidence, permission, verification", async () => {
  const created = await api("POST", "/api/projects", {
    name: "TaskFlow",
    brief: "Team task manager. Users can sign up, create projects, and drag tasks across a board.",
  });
  assert.equal(created.status, 201);
  const project = ((await created.json()) as any).project;
  assert.equal(project.slug, "taskflow");
  assert.equal(project.status, "planning");

  // Agent reads project
  const before = await tool("get_project", {});
  assert.equal(before.data.project.status, "planning");
  assert.match(before.data.nextStep, /submit_plan/);

  // Invalid plan: unknown goal key
  const badPlan = await tool("submit_plan", {
    goals: [{ key: "auth", title: "Authentication" }],
    tasks: [{ title: "Build login", goal: "nope" }],
  });
  assert.equal(badPlan.isError, true);
  assert.match(badPlan.text, /unknown goal/);

  // Valid plan: 2 goals, 4 tasks, weights 1+2+3+2 = 8
  const planResult = await tool("submit_plan", {
    goals: [
      { key: "auth", title: "Authentication", description: "Sign up, login, sessions" },
      { key: "board", title: "Task board", description: "Projects and drag-and-drop board" },
    ],
    tasks: [
      { title: "Scaffold app", goal: "auth", weight: 1, acceptance: ["App boots", "Lint passes"] },
      { title: "Implement login + sessions", goal: "auth", weight: 2, acceptance: ["Login works"], estimate: "2h" },
      { title: "Build task board UI", goal: "board", weight: 3, acceptance: ["Drag and drop persists"], estimate: "4h" },
      { title: "Deploy to staging", goal: "board", weight: 2, acceptance: ["Health check passes"] },
    ],
  });
  assert.equal(planResult.isError, false, planResult.text);
  assert.equal(planResult.data.progress.percent, 0);
  assert.equal(planResult.data.progress.totalWeight, 8);
  const [t1, t2, t3, t4] = planResult.data.tasks;

  // Plan is locked once work starts
  await tool("start_task", { taskId: t1.id });
  const relock = await tool("submit_plan", {
    goals: [{ key: "auth", title: "Authentication" }],
    tasks: [{ title: "New plan", goal: "auth" }],
  });
  assert.equal(relock.isError, true);
  assert.match(relock.text, /locked/);

  // Completing without evidence is rejected by schema
  const noEvidence = await tool("complete_task", { taskId: t1.id, summary: "done" });
  assert.equal(noEvidence.isError, true);

  // Complete t1 with evidence -> 1/8 = 12.5%
  const done1 = await tool("complete_task", {
    taskId: t1.id,
    summary: "Scaffolded Next.js app, lint passes",
    evidence: [{ type: "commit", ref: "a1b2c3d" }, { type: "test", ref: "npm run lint" }],
  });
  assert.equal(done1.isError, false, done1.text);
  assert.equal(done1.data.progress.percent, 12.5);
  assert.equal(done1.data.progress.verifiedPercent, 0);

  // Cannot verify a task that is not done
  const earlyVerify = await tool("verify_task", { taskId: t2.id });
  assert.equal(earlyVerify.isError, true);

  // Verify t1 as agent -> verified 12.5%
  const verified1 = await tool("verify_task", { taskId: t1.id, note: "lint output checked" });
  assert.equal(verified1.isError, false, verified1.text);
  assert.equal(verified1.data.progress.verifiedPercent, 12.5);

  // Block t2
  const blocked = await tool("block_task", { taskId: t2.id, reason: "Waiting for OAuth credentials" });
  assert.equal(blocked.data.task.status, "blocked");
  assert.equal(blocked.data.progress.counts.blocked, 1);

  // Start disallowed while blocked
  const startBlocked = await tool("start_task", { taskId: t2.id });
  assert.equal(startBlocked.isError, true);

  // Permission flow
  const perm = await tool("request_permission", {
    prompt: "Allow creating a Stripe test account for billing?",
    taskId: t2.id,
  });
  assert.equal(perm.isError, false, perm.text);
  const decisionId = perm.data.id as string;
  const pending = await tool("check_decision", { decisionId });
  assert.equal(pending.data.status, "pending");

  // User resolves it on the dashboard
  const resolved = await api("POST", `/api/decisions/${decisionId}/resolve`, {
    status: "approved",
    response: "Use Stripe test mode only",
  });
  assert.equal(resolved.status, 200);
  const answer = await tool("check_decision", { decisionId });
  assert.equal(answer.data.status, "approved");
  assert.equal(answer.data.response, "Use Stripe test mode only");

  // Double-resolve is rejected
  const again = await api("POST", `/api/decisions/${decisionId}/resolve`, { status: "denied" });
  assert.equal(again.status, 409);

  // Reopen blocked task, then complete t3 via REST user verification path
  const reopened = await tool("reopen_task", { taskId: t2.id, reason: "Credentials received" });
  assert.equal(reopened.data.task.status, "todo");

  await tool("start_task", { taskId: t3.id });
  const done3 = await tool("complete_task", {
    taskId: t3.id,
    summary: "Board UI with drag and drop",
    evidence: [{ type: "commit", ref: "d4e5f6a" }, { type: "url", ref: "https://staging.example.com/board" }],
  });
  assert.equal(done3.data.progress.percent, 50); // 1 + 3 = 4 of 8
  const userVerify = await api("POST", `/api/projects/taskflow/tasks/${t3.id}/verify`, {
    note: "Checked on staging",
  });
  assert.equal(userVerify.status, 200);
  const afterVerify = await userVerify.json() as any;
  assert.equal(afterVerify.progress.verifiedPercent, 50); // 1 + 3 verified of 8

  // Dashboard detail
  const detailRes = await api("GET", "/api/projects/taskflow");
  const detail = (await detailRes.json()) as any;
  assert.equal(detail.project.status, "active");
  assert.equal(detail.goals.length, 2);
  assert.equal(detail.progress.percent, 50);
  assert.equal(detail.pendingDecisions.length, 0);
  assert.equal(detail.goals[0].progress.percent, 33.3); // t1 verified (1) / t1+t2 (1+2)
  assert.ok(detail.events.length > 5);
  assert.ok(detail.events.some((e: any) => e.type === "decision_resolved"));

  // Add a task discovered mid-flight
  const added = await tool("add_task", {
    title: "Write README",
    goal: planResult.data.goals[1].id,
    weight: 1,
    acceptance: ["Setup instructions included"],
  });
  assert.equal(added.isError, false, added.text);
  assert.equal(added.data.progress.totalWeight, 9);

  // Summary list
  const listRes = await api("GET", "/api/projects");
  const list = (await listRes.json()) as any;
  assert.equal(list.projects.length, 1);
  assert.equal(list.projects[0].progress.percent, 44.4); // 4 of 9
});

test("project status becomes complete and slugs stay unique", async () => {
  await api("POST", "/api/projects", { name: "Demo App" });
  const dup = await api("POST", "/api/projects", { name: "Demo App" });
  const dupProject = ((await dup.json()) as any).project;
  assert.equal(dupProject.slug, "demo-app-2");

  const plan = await tool("submit_plan", {
    project: "demo-app",
    goals: [{ key: "g", title: "Ship it" }],
    tasks: [{ title: "Only task", goal: "g", weight: 2 }],
  });
  const taskId = plan.data.tasks[0].id;
  await tool("start_task", { project: "demo-app", taskId });
  const done = await tool("complete_task", {
    project: "demo-app",
    taskId,
    summary: "Done",
    evidence: [{ type: "note", ref: "test note" }],
  });
  assert.equal(done.data.projectStatus, "complete");
  assert.equal(done.data.progress.percent, 100);

  const detail = (await (await api("GET", "/api/projects/demo-app")).json()) as any;
  assert.equal(detail.project.status, "complete");

  // Multiple projects require explicit project argument
  const ambiguous = await tool("get_project", {});
  assert.equal(ambiguous.isError, true);
  assert.match(ambiguous.text, /Multiple projects/);
});

test("an agent can create a project over MCP from an empty workspace", async () => {
  const emptyList = await tool("list_projects");
  assert.equal(emptyList.data.projects.length, 0);
  assert.match(emptyList.data.hint, /create_project/);

  const noProjects = await tool("get_project", {});
  assert.equal(noProjects.isError, true);
  assert.match(noProjects.text, /create_project/);

  const created = await tool("create_project", {
    name: "Fresh App",
    slug: "fresh-app",
    brief: "A brand new app built from the repo. Definition of done: deployed.",
  });
  assert.equal(created.isError, false, created.text);
  assert.equal(created.data.project.slug, "fresh-app");
  assert.equal(created.data.project.status, "planning");
  assert.match(created.data.nextStep, /submit_plan/);

  // Duplicate slug is rejected through the same error path
  const dup = await tool("create_project", { name: "Fresh App", slug: "fresh-app", brief: "" });
  assert.equal(dup.isError, true);
  assert.match(dup.text, /already in use/);

  // The new project is visible immediately and can be planned
  const gp = await tool("get_project", {});
  assert.equal(gp.data.project.name, "Fresh App");
  assert.equal(gp.data.project.status, "planning");
  assert.match(gp.data.nextStep, /submit_plan/);

  const plan = await tool("submit_plan", {
    goals: [{ key: "core", title: "Core" }],
    tasks: [{ title: "First task", goal: "core", weight: 1 }],
  });
  assert.equal(plan.isError, false, plan.text);
  assert.equal(plan.data.project, "fresh-app");
  assert.equal(plan.data.status, "active");

  const list = await tool("list_projects");
  assert.equal(list.data.projects.length, 1);
  assert.equal(list.data.projects[0].slug, "fresh-app");
});

test("overview, activity feed and progress history", async () => {
  await api("POST", "/api/projects", { name: "Alpha", brief: "First" });
  const plan = await tool("submit_plan", {
    project: "alpha",
    goals: [{ key: "g", title: "Goal" }],
    tasks: [
      { title: "Task one", goal: "g", weight: 1 },
      { title: "Task two", goal: "g", weight: 3 },
    ],
  });
  const [a, b] = plan.data.tasks;
  await tool("start_task", { project: "alpha", taskId: a.id });
  await tool("complete_task", {
    project: "alpha",
    taskId: a.id,
    summary: "did one",
    evidence: [{ type: "commit", ref: "abc" }],
  });
  await tool("block_task", { project: "alpha", taskId: b.id, reason: "waiting on API key" });
  await tool("request_permission", {
    project: "alpha",
    prompt: "Allow provisioning key?",
    taskId: b.id,
  });

  await api("POST", "/api/projects", { name: "Beta", brief: "Second" });
  await tool("submit_plan", {
    project: "beta",
    goals: [{ key: "g", title: "Beta goal" }],
    tasks: [{ title: "Beta task", goal: "g", weight: 2 }],
  });

  const ovRes = await api("GET", "/api/overview");
  assert.equal(ovRes.status, 200);
  const ov = (await ovRes.json()) as any;
  assert.equal(ov.workspace.name, "Test workspace");
  assert.equal(ov.totals.projects, 2);
  assert.equal(ov.totals.active, 2);
  assert.equal(ov.totals.totalWeight, 6);
  assert.equal(ov.totals.completedWeight, 1);
  assert.equal(ov.totals.percent, 16.7);
  assert.equal(ov.totals.verifiedPercent, 0);
  assert.equal(ov.totals.pendingDecisions, 1);
  assert.equal(ov.totals.blockedTasks, 1);
  assert.equal(ov.pendingDecisions.length, 1);
  assert.equal(ov.pendingDecisions[0].project.slug, "alpha");
  assert.equal(ov.blockedTasks[0].title, "Task two");
  assert.ok(ov.recentActivity.length >= 4);
  assert.ok(ov.recentActivity.some((e: any) => e.project.slug === "beta"));
  assert.equal(ov.activityByDay.length, 14);
  assert.equal(ov.activityByDay[13].total >= 4, true);
  assert.ok(ov.history.length >= 2);
  assert.equal(ov.history[ov.history.length - 1].percent, 16.7);

  // Project cards get per-goal progress and a compact sparkline series
  const alphaSummary = ov.projects.find((p: any) => p.project.slug === "alpha");
  assert.equal(alphaSummary.goals.length, 1);
  assert.equal(alphaSummary.goals[0].title, "Goal");
  assert.equal(alphaSummary.goals[0].percent, 25);
  assert.equal(alphaSummary.goals[0].taskCount, 2);
  assert.equal(alphaSummary.trend.claimed.length, 16);
  assert.equal(alphaSummary.trend.claimed[alphaSummary.trend.claimed.length - 1], 25);
  assert.equal(alphaSummary.trend.verified[alphaSummary.trend.verified.length - 1], 0);
  const betaSummary = ov.projects.find((p: any) => p.project.slug === "beta");
  assert.equal(betaSummary.goals[0].percent, 0);
  assert.equal(betaSummary.trend.claimed[betaSummary.trend.claimed.length - 1], 0);

  // Project detail includes its own history
  const detail = (await (await api("GET", "/api/projects/alpha")).json()) as any;
  assert.ok(Array.isArray(detail.history));
  assert.equal(detail.history[detail.history.length - 1].percent, 25); // 1 of 4
  assert.ok(detail.history.length >= 2);

  // Verification moves the verified line in history without changing claimed %
  await api("POST", `/api/projects/alpha/tasks/${a.id}/verify`, { note: "looked" });
  const detail2 = (await (await api("GET", "/api/projects/alpha")).json()) as any;
  assert.equal(detail2.history[detail2.history.length - 1].percent, 25);
  assert.equal(detail2.history[detail2.history.length - 1].verifiedPercent, 25);

  // Activity feed across projects, filterable by project, with task titles
  const actAll = (await (await api("GET", "/api/activity")).json()) as any;
  assert.ok(actAll.events.length >= 6);
  assert.ok(
    actAll.events.some(
      (e: any) => e.project.slug === "alpha" && e.taskTitle === "Task two" && e.type === "task_blocked",
    ),
  );
  const actBeta = (await (await api("GET", "/api/activity?project=beta")).json()) as any;
  assert.ok(actBeta.events.length >= 1);
  assert.ok(actBeta.events.every((e: any) => e.project.slug === "beta"));
  const limited = (await (await api("GET", "/api/activity?limit=2")).json()) as any;
  assert.equal(limited.events.length, 2);
});

test("agent sessions, rate limits and the progress board", async () => {
  await api("POST", "/api/projects", { name: "Session App" });
  const plan = await tool("submit_plan", {
    project: "session-app",
    goals: [{ key: "g", title: "Goal" }],
    tasks: [
      { title: "Task A", goal: "g", weight: 1 },
      { title: "Task B", goal: "g", weight: 1 },
    ],
  });
  const [ta, tb] = plan.data.tasks;

  const reg = await tool("register_session", {
    agent: "TestClaw / model-x",
    project: "session-app",
    taskId: ta.id,
    note: "Working on A",
  });
  assert.equal(reg.isError, false, reg.text);
  const sid = reg.data.id as string;
  assert.equal(reg.data.status, "working");
  assert.equal(reg.data.taskTitle, "Task A");

  const reg2 = await tool("register_session", {
    agent: "OtherBot",
    project: "session-app",
    taskId: tb.id,
  });
  assert.equal(reg2.isError, false, reg2.text);

  const list = await tool("list_sessions", { project: "session-app" });
  assert.equal(list.data.summary.total, 2);
  assert.equal(list.data.summary.working, 2);
  assert.equal(list.data.sessions.length, 2);
  assert.ok(list.data.sessions.some((s: any) => s.sessionId === sid));

  // Other agents see sessions through get_project as well.
  const gp = await tool("get_project", {});
  assert.equal(gp.data.sessions.summary.total, 2);
  assert.ok(
    gp.data.sessions.items.some(
      (s: any) => s.sessionId === sid && s.agent === "TestClaw / model-x",
    ),
  );

  const rl = await tool("report_rate_limit", {
    sessionId: sid,
    project: "session-app",
    retryAfterMinutes: 90,
    window: "5-hour window",
    message: "Rate limit hit",
  });
  assert.equal(rl.isError, false, rl.text);
  assert.equal(rl.data.status, "rate_limited");
  assert.equal(rl.data.rateLimitActive, true);
  assert.equal(rl.data.rateLimitWindow, "5-hour window");
  assert.ok(rl.data.rateLimitUntil);

  const ov = (await (await api("GET", "/api/overview")).json()) as any;
  assert.equal(ov.totals.rateLimitedSessions, 1);
  assert.ok(ov.sessions.sessions.some((s: any) => s.id === sid && s.rateLimitActive));
  assert.ok(ov.recentActivity.some((e: any) => e.type === "rate_limit"));

  // A heartbeat with status working resumes and clears the limit fields.
  const resumed = await tool("heartbeat_session", {
    sessionId: sid,
    status: "working",
    note: "Back at it",
  });
  assert.equal(resumed.isError, false, resumed.text);
  assert.equal(resumed.data.status, "working");
  assert.equal(resumed.data.rateLimitUntil, null);
  assert.equal(resumed.data.rateLimitActive, false);

  await tool("start_task", { project: "session-app", taskId: ta.id, owner: "claw" });
  await tool("complete_task", {
    project: "session-app",
    taskId: ta.id,
    summary: "A done",
    evidence: [{ type: "commit", ref: "abc" }],
  });

  const pb = (await (await api("GET", "/api/progresses")).json()) as any;
  assert.equal(pb.totals.projects, 1);
  assert.equal(pb.totals.percent, 50);
  assert.equal(pb.projects[0].goals.length, 1);
  assert.equal(pb.projects[0].goals[0].progress.percent, 50);
  assert.equal(pb.projects[0].sessions.length, 2);
  assert.equal(pb.sessionSummary.total, 2);

  const detail = (await (await api("GET", "/api/projects/session-app")).json()) as any;
  assert.equal(detail.sessions.length, 2);

  const ended = await tool("end_session", { sessionId: reg2.data.id, summary: "Finished B" });
  assert.equal(ended.data.status, "stopped");
  const after = await tool("list_sessions", {});
  assert.equal(after.data.summary.total, 1);
  const withStopped = await tool("list_sessions", { includeStopped: true });
  assert.equal(withStopped.data.sessions.length, 2);

  const bad = await tool("report_rate_limit", { sessionId: sid, resetAt: "not-a-date" });
  assert.equal(bad.isError, true);
});

test("local engine session endpoint respects allowed origins", async () => {
  const d2 = new SqliteDriver(":memory:");
  driver = d2; // afterEach closes it
  const s2 = new SqlStore(d2);
  await s2.migrate();
  const created = await createWorkspace(s2, "Local ws");
  const app2 = createApp({
    store: s2,
    bootstrapSecret: "x",
    localSession: { token: created.token, allowedOrigins: ["https://custom.example"] },
  });

  let res = await app2.request("/api/local-session");
  assert.equal(res.status, 200);
  let body = (await res.json()) as any;
  assert.equal(body.token, created.token);
  assert.equal(body.workspace.name, "Local ws");
  assert.equal(body.local, true);

  res = await app2.request("/api/local-session", { headers: { origin: "http://127.0.0.1:5173" } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "http://127.0.0.1:5173");

  res = await app2.request("/api/local-session", {
    headers: { origin: "https://my-dashboard-abc.vercel.app" },
  });
  assert.equal(res.status, 200);

  res = await app2.request("/api/local-session", { headers: { origin: "https://custom.example" } });
  assert.equal(res.status, 200);

  res = await app2.request("/api/local-session", { headers: { origin: "https://evil.example" } });
  assert.equal(res.status, 403);
  assert.ok(!(await res.text()).includes(created.token));

  res = await app2.request("/api/local-session", {
    method: "OPTIONS",
    headers: {
      origin: "https://my-dashboard-abc.vercel.app",
      "access-control-request-method": "GET",
      "access-control-request-private-network": "true",
    },
  });
  assert.equal(res.headers.get("access-control-allow-private-network"), "true");
});

test("migrations upgrade a legacy database and are idempotent", async () => {
  const d = new SqliteDriver(":memory:");
  for (const stmt of MIGRATIONS[0].statements) await d.run(stmt);
  const s = new SqlStore(d);
  await s.migrate();
  await s.migrate();
  const projectCols = await d.all<{ name: string }>(`PRAGMA table_info(projects)`);
  assert.ok(projectCols.some((c) => c.name === "repo_path"));
  const taskCols = await d.all<{ name: string }>(`PRAGMA table_info(tasks)`);
  assert.ok(taskCols.some((c) => c.name === "depends_on"));
  const rows = await d.all<{ version: string }>(
    `SELECT version FROM schema_migrations ORDER BY version`,
  );
  assert.deepEqual(rows.map((r) => r.version), ["0001", "0002", "0003", "0004", "0005", "0006", "0007"]);
  const messageCols = await d.all<{ name: string }>(`PRAGMA table_info(agent_messages)`);
  assert.ok(messageCols.some((c) => c.name === "ack_note"));
  const replyCols = await d.all<{ name: string }>(`PRAGMA table_info(agent_message_replies)`);
  assert.ok(replyCols.some((c) => c.name === "message_id"));
  const goalCols = await d.all<{ name: string }>(`PRAGMA table_info(goals)`);
  assert.ok(goalCols.some((c) => c.name === "source"));
  assert.ok(goalCols.some((c) => c.name === "priority"));
  assert.ok(goalCols.some((c) => c.name === "target_date"));
  const sessionCols = await d.all<{ name: string }>(`PRAGMA table_info(agent_sessions)`);
  assert.ok(sessionCols.some((c) => c.name === "parent_session_id"));
  assert.ok(sessionCols.some((c) => c.name === "role"));
  const auditCols = await d.all<{ name: string }>(`PRAGMA table_info(project_audits)`);
  assert.ok(auditCols.some((c) => c.name === "audited_percent"));
  const teamCols = await d.all<{ name: string }>(`PRAGMA table_info(project_team_members)`);
  assert.ok(teamCols.some((c) => c.name === "role"));
  d.close();
});

test("task dependencies gate nextActions and start_task", async () => {
  await api("POST", "/api/projects", { name: "Dep App" });
  const cycle = await tool("submit_plan", {
    project: "dep-app",
    goals: [{ key: "g", title: "Goal" }],
    tasks: [
      { key: "a", title: "Task A", goal: "g", dependsOn: ["b"] },
      { key: "b", title: "Task B", goal: "g", dependsOn: ["a"] },
    ],
  });
  assert.equal(cycle.isError, true);
  assert.match(cycle.text, /cycle/i);
  const unknown = await tool("submit_plan", {
    project: "dep-app",
    goals: [{ key: "g", title: "Goal" }],
    tasks: [{ key: "a", title: "Task A", goal: "g", dependsOn: ["zzz"] }],
  });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /unknown task key/i);

  const plan = await tool("submit_plan", {
    project: "dep-app",
    goals: [{ key: "g", title: "Goal" }],
    tasks: [
      { key: "a", title: "Task A", goal: "g", weight: 1 },
      { key: "b", title: "Task B", goal: "g", weight: 1, dependsOn: ["a"] },
    ],
  });
  assert.equal(plan.isError, false, plan.text);
  const [a, b] = plan.data.tasks;
  const gp = await tool("get_project", {});
  assert.deepEqual(gp.data.nextActions.map((x: any) => x.taskId), [a.id]);
  const blocked = await tool("start_task", { project: "dep-app", taskId: b.id });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /waiting on.*Task A/i);

  await tool("start_task", { project: "dep-app", taskId: a.id });
  await tool("complete_task", {
    project: "dep-app",
    taskId: a.id,
    summary: "A done",
    evidence: [{ type: "note", ref: "done" }],
  });
  const gp2 = await tool("get_project", {});
  assert.deepEqual(gp2.data.nextActions.map((x: any) => x.taskId), [b.id]);
  const startedB = await tool("start_task", { project: "dep-app", taskId: b.id });
  assert.equal(startedB.isError, false, startedB.text);
});

test("project edit, search, cancel, export, delete and activity pagination", async () => {
  await api("POST", "/api/projects", { name: "Edit App", brief: "old brief" });
  const patched = await api("PATCH", "/api/projects/edit-app", {
    name: "Edited App",
    brief: "new brief",
    repoPath: "C:/tmp/repo",
  });
  assert.equal(patched.status, 200);
  const pd = (await patched.json()) as any;
  assert.equal(pd.project.name, "Edited App");
  assert.equal(pd.project.repoPath, "C:/tmp/repo");

  const plan = await tool("submit_plan", {
    project: "edit-app",
    goals: [{ key: "g", title: "Goal" }],
    tasks: [
      { title: "Fix login bug", goal: "g" },
      { title: "Write docs", goal: "g" },
    ],
  });
  const t1 = plan.data.tasks[0].id;
  const t2 = plan.data.tasks[1].id;
  await tool("start_task", { project: "edit-app", taskId: t1 });
  await tool("complete_task", {
    project: "edit-app",
    taskId: t1,
    summary: "fixed",
    evidence: [{ type: "note", ref: "patch" }],
  });

  const search = (await (await api("GET", "/api/search?q=login")).json()) as any;
  assert.equal(search.tasks.length, 1);
  assert.equal(search.tasks[0].title, "Fix login bug");
  assert.equal(search.tasks[0].project.slug, "edit-app");

  const cancelled = await api("POST", `/api/projects/edit-app/tasks/${t2}/cancel`, {
    reason: "Not needed",
  });
  assert.equal(cancelled.status, 200);
  const cj = (await cancelled.json()) as any;
  assert.equal(cj.task.status, "cancelled");
  assert.equal(cj.projectStatus, "complete");

  const detail = (await (await api("GET", "/api/projects/edit-app")).json()) as any;
  assert.equal(detail.project.brief, "new brief");

  const page1 = (await (await api("GET", "/api/activity?project=edit-app&limit=2&offset=0")).json()) as any;
  assert.equal(page1.events.length, 2);
  assert.equal(page1.offset, 0);
  assert.equal(page1.hasMore, true);
  assert.ok(page1.total >= 4);
  const page2 = (await (await api("GET", "/api/activity?project=edit-app&limit=5&offset=2")).json()) as any;
  assert.equal(page2.events.length, page1.total - 2);
  assert.notEqual(page2.events[0].id, page1.events[0].id);

  const exp = (await (await api("GET", "/api/export")).json()) as any;
  assert.equal(exp.projects.length, 1);
  assert.equal(exp.workspace.name, "Test workspace");
  assert.equal(exp.projects[0].tasks.length, 2);

  const del = await api("DELETE", "/api/projects/edit-app");
  assert.equal(del.status, 200);
  const none = (await (await api("GET", "/api/projects")).json()) as any;
  assert.equal(none.projects.length, 0);
});

test("local evidence checks gate human verification", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { verifyEvidence } = await import("../src/core/verify.ts");
  const dir = mkdtempSync(join(tmpdir(), "cc-verify-"));
  const d2 = new SqliteDriver(":memory:");
  driver = d2;
  try {
    writeFileSync(join(dir, "README.md"), "hello");
    const unit = verifyEvidence(dir, [
      { type: "file", ref: "README.md" },
      { type: "file", ref: "missing.txt" },
    ]);
    assert.equal(unit.ok, false);
    assert.equal(unit.checks[0].ok, true);
    assert.equal(unit.checks[1].ok, false);
    const traversal = verifyEvidence(dir, [
      { type: "file", ref: "../outside.txt" },
      { type: "note", ref: "judged by human" },
    ]);
    assert.equal(traversal.checks[0].ok, false);
    assert.equal(traversal.checks[1].skipped, true);
    assert.equal(verifyEvidence(dir, [{ type: "commit", ref: "not-a-sha" }]).ok, false);
    assert.equal(verifyEvidence(join(dir, "nope"), [{ type: "file", ref: "README.md" }]).ok, false);

    const s2 = new SqlStore(d2);
    await s2.migrate();
    const app2 = createApp({ store: s2, verifyEvidence });
    const created = await createWorkspace(s2, "Verify ws");
    const token2 = created.token;
    const callRest = (method: string, path: string, body?: unknown) =>
      app2.request(path, {
        method,
        headers: {
          authorization: `Bearer ${token2}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await app2.request("/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token2}`, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const b = (await res.json()) as any;
      return { isError: b.result?.isError === true, text: (b.result?.content?.[0]?.text ?? "") as string };
    };

    const projRes = await callRest("POST", "/api/projects", { name: "Repo App", repoPath: dir });
    assert.equal(projRes.status, 201);
    const plan = await callTool("submit_plan", {
      project: "repo-app",
      goals: [{ key: "g", title: "Goal" }],
      tasks: [
        { title: "Task missing", goal: "g" },
        { title: "Task ok", goal: "g" },
      ],
    });
    assert.equal(plan.isError, false, plan.text);
    const [missingTask, okTask] = JSON.parse(plan.text).tasks;

    await callTool("start_task", { project: "repo-app", taskId: missingTask.id });
    await callTool("complete_task", {
      project: "repo-app",
      taskId: missingTask.id,
      summary: "s",
      evidence: [{ type: "file", ref: "missing.txt" }],
    });
    await callTool("start_task", { project: "repo-app", taskId: okTask.id });
    await callTool("complete_task", {
      project: "repo-app",
      taskId: okTask.id,
      summary: "s",
      evidence: [{ type: "file", ref: "README.md" }, { type: "test", ref: "npm test" }],
    });

    const fail = await callRest("POST", `/api/projects/repo-app/tasks/${missingTask.id}/verify`, {});
    assert.equal(fail.status, 409);
    const failBody = (await fail.json()) as any;
    assert.match(failBody.error, /Evidence check failed/);
    assert.ok(failBody.checks.some((c: any) => c.ok === false));

    const forced = await callRest("POST", `/api/projects/repo-app/tasks/${missingTask.id}/verify`, {
      force: true,
      note: "human override checked manually",
    });
    assert.equal(forced.status, 200);

    const ok = await callRest("POST", `/api/projects/repo-app/tasks/${okTask.id}/verify`, {});
    assert.equal(ok.status, 200);
    const okBody = (await ok.json()) as any;
    assert.equal(okBody.task.status, "verified");
    assert.ok(okBody.checks.some((c: any) => c.skipped === true));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent setup prompt names every MCP tool", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("web/src/agentPrompt.ts", "utf8");
  const list = await rpc("tools/list");
  const names = (list.body.result.tools as Array<{ name: string }>).map((t) => t.name);
  for (const name of names) {
    assert.ok(src.includes(name), `web/src/agentPrompt.ts does not mention tool ${name}`);
  }
  assert.equal(names.length, 33);
});

test("user prompts reach agents via inbox tools (dashboard REST + long-poll)", async () => {
  await api("POST", "/api/projects", { name: "Inbox App" });
  await tool("submit_plan", {
    project: "inbox-app",
    goals: [{ key: "g", title: "Goal" }],
    tasks: [{ title: "Task", goal: "g", weight: 1 }],
  });
  const sent = await api("POST", "/api/messages", { body: "Focus on the payment tests next" });
  assert.equal(sent.status, 201);
  const m1 = ((await sent.json()) as any).message;
  assert.equal(m1.status, "pending");
  const sent2 = await api("POST", "/api/messages", { body: "Project-specific instruction", project: "inbox-app" });
  assert.equal(sent2.status, 201);

  const inbox = await tool("get_inbox", { project: "inbox-app" });
  assert.equal(inbox.data.count, 2);
  const mWS = inbox.data.messages.find((m: any) => m.body === "Focus on the payment tests next");
  const mProj = inbox.data.messages.find((m: any) => m.body === "Project-specific instruction");
  assert.ok(mWS && mProj);
  assert.equal(mWS.status, "delivered");
  assert.equal(mWS.id, m1.id);
  // Un-acked prompts repeat as reminders until the agent confirms them with ack_message.
  const again = await tool("get_inbox", { project: "inbox-app" });
  assert.equal(again.data.count, 2);
  assert.ok(again.data.messages.every((m: any) => m.status === "delivered"));

  // Structured thread reply before ack: visible in the message view + activity feed, prompt stays open.
  const replied = await tool("reply_message", { messageId: mProj.id, body: "Tests are running — ETA 3 minutes." });
  assert.equal(replied.data.messageId, mProj.id);
  assert.equal(replied.data.body, "Tests are running — ETA 3 minutes.");
  const withReply = ((await (await api("GET", "/api/messages")).json()) as any).messages.find((m: any) => m.id === mProj.id);
  assert.equal(withReply.status, "delivered");
  assert.equal(withReply.replies.length, 1);
  assert.equal(withReply.replies[0].body, "Tests are running — ETA 3 minutes.");
  // REST reply endpoint works for agents using plain HTTP.
  const restReply = await api("POST", `/api/messages/${mProj.id}/replies`, { body: "Screenshot attached in next update." });
  assert.equal(restReply.status, 201);

  const acked = await tool("ack_message", { messageId: m1.id, note: "on it" });
  assert.equal(acked.data.status, "done");
  assert.equal(acked.data.ackNote, "on it");
  // Replying to an unknown prompt is a clean 404 via MCP, and the thread shows both replies.
  const missing = await tool("reply_message", { messageId: "msg_missing", body: "hello" });
  assert.equal(missing.isError, true);
  const ackedProject = await tool("ack_message", { messageId: mProj.id, note: "all done" });
  assert.equal(ackedProject.data.status, "done");
  assert.equal(ackedProject.data.replies.length, 2);

  const waiting = tool("wait_for_inbox", { project: "inbox-app", timeoutSeconds: 5 });
  await new Promise((r) => setTimeout(r, 250));
  await api("POST", "/api/messages", { body: "One more thing: rerun the lint" });
  const got = await waiting;
  assert.equal(got.data.count, 1);
  assert.equal(got.data.messages[0].body, "One more thing: rerun the lint");

  const list = ((await (await api("GET", "/api/messages")).json()) as any).messages;
  assert.ok(list.some((m: any) => m.id === m1.id && m.status === "done" && m.ackNote === "on it"));
  const act = ((await (await api("GET", "/api/activity")).json()) as any).events;
  assert.ok(
    act.some(
      (e: any) => e.type === "user_prompt" && e.project.slug === "inbox-app" && e.message.includes("Project-specific instruction"),
    ),
  );
  assert.ok(
    act.some((e: any) => e.type === "user_prompt_reply" && e.message.includes("Agent replied: Tests are running")),
  );
  // Activity full-text search filters by message / actor / task.
  const searched = ((await (await api("GET", "/api/activity?q=Tests%20are%20running")).json()) as any).events;
  assert.ok(searched.length >= 1 && searched.every((e: any) => JSON.stringify(e).toLowerCase().includes("tests are running")));
});

test("team swarm: gather sessions, add a goal, auto-divide tasks, claim atomically, hand off and preserve user goals in plans", async () => {
  // Alpha has a started task held by Agent One; Beta will gather every live session into one team.
  await api("POST", "/api/projects", { name: "Alpha", slug: "alpha" });
  await tool("submit_plan", {
    project: "alpha",
    goals: [{ key: "g", title: "Core" }],
    tasks: [{ title: "Alpha task", goal: "g", weight: 2 }],
  });
  const alphaTaskId = ((await (await api("GET", "/api/projects/alpha")).json()) as any).tasks[0].id;
  const s1 = (await tool("register_session", { agent: "Agent One", project: "alpha", taskId: alphaTaskId })).data;
  await tool("start_task", { project: "alpha", taskId: alphaTaskId, owner: "Agent One" });
  const s2 = (await tool("register_session", { agent: "Agent Two" })).data;
  const s3 = (await tool("register_session", { agent: "Agent Three" })).data;
  await api("POST", "/api/projects", { name: "Beta", slug: "beta" });

  // Gather all live sessions into Beta: Agent One's old task returns to Alpha's todo pool.
  const gatherRes = await api("POST", "/api/projects/beta/team/gather", {});
  assert.equal(gatherRes.status, 200);
  const gathered = (await gatherRes.json()) as any;
  assert.equal(gathered.added, 3);
  assert.equal(gathered.team.members.length, 3);
  assert.ok(gathered.team.coordinatorSessionId);
  const alphaAfter = (await (await api("GET", "/api/projects/alpha")).json()) as any;
  assert.equal(alphaAfter.tasks[0].status, "todo");
  assert.equal(alphaAfter.tasks[0].owner, "");
  const sessionsAfter = (await (await api("GET", "/api/sessions")).json()) as any;
  const moved = sessionsAfter.sessions.find((s: any) => s.id === s1.id);
  assert.equal(moved.project.slug, "beta");
  assert.equal(moved.taskId, null);

  // Add a user goal with swarm: true → coordinator + worker prompts queued per session.
  const goalRes = await api("POST", "/api/projects/beta/goals", {
    title: "Ship team chat",
    description: "Realtime chat with tests",
    swarm: true,
  });
  assert.equal(goalRes.status, 201);
  const goalBody = (await goalRes.json()) as any;
  assert.equal(goalBody.goal.source, "user");
  assert.equal(goalBody.dispatched, 3);
  assert.equal(goalBody.team.teamMode, true);
  const goalId = goalBody.goal.id;
  const coordinatorId = goalBody.coordinatorSessionId as string;
  assert.ok(coordinatorId);
  const sessions = [s1, s2, s3];
  for (const s of sessions) {
    const inbox = (await tool("get_inbox", { project: "beta", sessionId: s.id })).data;
    const swarmMsgs = inbox.messages.filter((m: any) => m.source === "swarm");
    assert.equal(swarmMsgs.length, 1, `session ${s.agent} should receive exactly one targeted swarm prompt`);
    if (s.id === coordinatorId) {
      assert.ok(swarmMsgs[0].body.includes("team coordinator"));
      assert.ok(swarmMsgs[0].body.includes(goalId));
    } else {
      assert.ok(swarmMsgs[0].body.includes("claim_next_task"));
      assert.ok(swarmMsgs[0].body.includes("waitSeconds 90"));
    }
  }

  // Coordinator splits the goal into three tasks (add_task keeps the user goal).
  const t1 = (await tool("add_task", { project: "beta", goal: goalId, title: "Design chat schema", description: "Tables + migrations", weight: 2 })).data.task;
  const t2 = (await tool("add_task", { project: "beta", goal: goalId, title: "Build chat API", description: "WebSocket endpoint", weight: 3 })).data.task;
  const t3 = (await tool("add_task", { project: "beta", goal: goalId, title: "Write chat tests", description: "Integration coverage", weight: 1 })).data.task;
  const betaDetail = (await (await api("GET", "/api/projects/beta")).json()) as any;
  assert.equal(betaDetail.goals.find((g: any) => g.id === goalId).taskCount, 3);

  // Atomic division: coordinator, worker A, worker B each get a distinct task.
  const c1 = (await tool("claim_next_task", { project: "beta", sessionId: coordinatorId, waitSeconds: 0 })).data;
  assert.equal(c1.claimed, true);
  assert.equal(c1.task.id, t1.id);
  assert.equal(c1.task.goalTitle, "Ship team chat");
  const workerA = sessions.find((s) => s.id !== coordinatorId)!;
  const workerB = sessions.find((s) => s.id !== coordinatorId && s.id !== workerA.id)!;
  const c2 = (await tool("claim_next_task", { project: "beta", sessionId: workerA.id, waitSeconds: 0 })).data;
  const c3 = (await tool("claim_next_task", { project: "beta", sessionId: workerB.id, waitSeconds: 0 })).data;
  assert.equal(c2.claimed, true);
  assert.equal(c3.claimed, true);
  assert.deepEqual(new Set([c1.task.id, c2.task.id, c3.task.id]), new Set([t1.id, t2.id, t3.id]));
  assert.equal(c2.task.owner, workerA.agent);
  // Calling claim_next_task while holding a task returns the held task instead of a second one.
  const again = (await tool("claim_next_task", { project: "beta", sessionId: coordinatorId, waitSeconds: 0 })).data;
  assert.equal(again.claimed, true);
  assert.equal(again.alreadyClaimed, true);
  assert.equal(again.task.id, t1.id);

  // Team status shows the roster, coordinator and task counts.
  const teamStatus = (await tool("team_status", { project: "beta" })).data;
  assert.equal(teamStatus.members.length, 3);
  assert.equal(teamStatus.coordinatorSessionId, coordinatorId);
  assert.equal(teamStatus.taskStats.inProgress, 3);
  assert.equal(teamStatus.taskStats.ready, 0);

  // Handoff guard: workerB is busy with t3, so handing t2 to them is rejected.
  const blockedHandoff = await tool("handoff_task", { project: "beta", taskId: t2.id, sessionId: workerA.id, toSessionId: workerB.id });
  assert.equal(blockedHandoff.isError, true);
  assert.match(blockedHandoff.text, /already working/i);

  // Release t2 back to the pool: session link cleared, task todo + unowned.
  const released = (await tool("handoff_task", { project: "beta", taskId: t2.id, sessionId: workerA.id })).data;
  assert.equal(released.released, true);
  assert.equal(released.task.status, "todo");
  assert.equal(released.task.owner, "");
  const sessionsMid = (await (await api("GET", "/api/sessions")).json()) as any;
  assert.equal(sessionsMid.sessions.find((s: any) => s.id === workerA.id).taskId, null);

  // Coordinator completes t1 and claims the released t2, then hands it to the now-free worker A.
  const done = (await tool("complete_task", { project: "beta", taskId: t1.id, summary: "Schema done", evidence: [{ type: "note", ref: "unit test" }] })).data;
  assert.equal(done.task.status, "done");
  const c4 = (await tool("claim_next_task", { project: "beta", sessionId: coordinatorId, waitSeconds: 0 })).data;
  assert.equal(c4.claimed, true);
  assert.equal(c4.task.id, t2.id);
  const handoff = (await tool("handoff_task", { project: "beta", taskId: t2.id, sessionId: coordinatorId, toSessionId: workerA.id, note: "Please add the WebSocket auth test." })).data;
  assert.equal(handoff.released, false);
  assert.equal(handoff.toSessionId, workerA.id);
  assert.equal(handoff.task.owner, workerA.agent);
  assert.equal(handoff.task.status, "in_progress");
  const handoffInbox = (await tool("get_inbox", { project: "beta", sessionId: workerA.id })).data;
  const handoffMsg = handoffInbox.messages.find((m: any) => m.source === "handoff");
  assert.ok(handoffMsg && handoffMsg.body.includes("Task handed off to you") && handoffMsg.body.includes(t2.title));
  const workerAAfter = (await (await api("GET", "/api/sessions")).json()) as any;
  assert.equal(workerAAfter.sessions.find((s: any) => s.id === workerA.id).taskId, t2.id);

  // add_goal MCP tool + assign/role/mode/remove REST endpoints.
  const agentGoal = (await tool("add_goal", { project: "beta", title: "Polish onboarding", description: "Nice first-run flow" })).data;
  assert.equal(agentGoal.goal.source, "user");
  const s4 = (await tool("register_session", { agent: "Agent Four" })).data;
  const assigned = (await (await api("POST", "/api/projects/beta/team/assign", { sessionId: s4.id, role: "tester" })).json()) as any;
  assert.equal(assigned.team.members.find((m: any) => m.sessionId === s4.id).role, "tester");
  const mode = (await (await api("POST", "/api/projects/beta/team/mode", { teamMode: true, coordinatorSessionId: s4.id })).json()) as any;
  assert.equal(mode.team.coordinatorSessionId, s4.id);
  assert.equal(mode.team.members.find((m: any) => m.sessionId === s4.id).role, "coordinator");
  const removed = (await (await api("POST", "/api/projects/beta/team/remove", { sessionId: s4.id })).json()) as any;
  assert.equal(removed.team.members.length, 3);
  const sessionsEnd = (await (await api("GET", "/api/sessions")).json()) as any;
  assert.equal(sessionsEnd.sessions.find((s: any) => s.id === s4.id).project, null);

  // Swarm dispatch on a project with no team yet auto-gathers every live session into it.
  await api("POST", "/api/projects", { name: "Delta", slug: "delta" });
  const autoRes = await api("POST", "/api/projects/delta/goals", { title: "Auto-gather goal", swarm: true });
  assert.equal(autoRes.status, 201);
  const auto = (await autoRes.json()) as any;
  assert.equal(auto.autoGathered, true);
  assert.equal(auto.team.members.length, 4);
  assert.equal(auto.dispatched, 4);
  assert.ok(auto.coordinatorSessionId);
  const betaAfter = (await (await api("GET", "/api/projects/beta")).json()) as any;
  assert.equal(betaAfter.team.members.length, 0);

  // claim_next_task long-polls: a worker waits while the coordinator adds a task, then claims it immediately.
  const deltaMembers = auto.team.members as any[];
  const waiter = deltaMembers.find((m) => m.sessionId !== auto.coordinatorSessionId);
  const pendingClaim = tool("claim_next_task", { project: "delta", sessionId: waiter.sessionId, waitSeconds: 5 });
  await new Promise((r) => setTimeout(r, 300));
  const lateTask = (await tool("add_task", { project: "delta", title: "Long-poll task", description: "Appears while a worker waits", weight: 1 })).data.task;
  const waited = (await pendingClaim).data;
  assert.equal(waited.claimed, true);
  assert.equal(waited.task.id, lateTask.id);
  assert.equal(waited.task.owner, waiter.agent);

  // submit_plan preserves a user-added goal and reuses it when the plan has the same goal title.
  await api("POST", "/api/projects", { name: "Gamma", slug: "gamma" });
  const userGoalRes = (await (await api("POST", "/api/projects/gamma/goals", { title: "User Goal" })).json()) as any;
  const userGoalId = userGoalRes.goal.id;
  const plan = (await tool("submit_plan", {
    project: "gamma",
    goals: [
      { key: "g", title: "User Goal" },
      { key: "h", title: "Plan Goal" },
    ],
    tasks: [
      { title: "Task A", goal: "g" },
      { title: "Task B", goal: "h" },
    ],
  })).data;
  assert.equal(plan.goals[0].id, userGoalId);
  const gammaDetail = (await (await api("GET", "/api/projects/gamma")).json()) as any;
  assert.equal(gammaDetail.goals.length, 2);
  assert.equal(gammaDetail.goals[0].id, userGoalId);
  assert.equal(gammaDetail.goals[0].source, "user");
  assert.equal(gammaDetail.goals[1].source, "plan");
  assert.equal(gammaDetail.tasks.find((t: any) => t.title === "Task A").goalId, userGoalId);
});

test("goal features: checklist tasks, priority, target date, swarm prompt mentions checklist, MCP add_goal", async () => {
  await api("POST", "/api/projects", { name: "Goal App", slug: "goal-app" });
  const res = await api("POST", "/api/projects/goal-app/goals", {
    title: "Ship checkout",
    description: "Checkout v1",
    priority: "high",
    targetDate: "2026-12-31",
    checklist: ["Add checkout API", "- Add checkout UI", "Write checkout tests"],
    swarm: false,
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as any;
  assert.equal(body.goal.priority, "high");
  assert.equal(body.goal.targetDate, "2026-12-31");
  assert.equal(body.checklistTasks, 3);
  assert.equal(body.dispatched, 0);
  const detail = (await (await api("GET", "/api/projects/goal-app")).json()) as any;
  assert.equal(detail.goals.length, 1);
  assert.equal(detail.goals[0].taskCount, 3);
  assert.equal(detail.goals[0].priority, "high");
  assert.equal(detail.tasks.length, 3);
  assert.ok(detail.tasks.every((t: any) => t.goalId === body.goal.id && t.status === "todo"));
  assert.ok(detail.tasks.every((t: any) => !t.title.startsWith("- ")));

  const ag = (await tool("add_goal", {
    project: "goal-app",
    title: "Polish docs",
    priority: "low",
    targetDate: "2027-01-15",
    checklist: ["Write README", "Add examples"],
  })).data;
  assert.equal(ag.goal.priority, "low");
  assert.equal(ag.goal.targetDate, "2027-01-15");
  assert.equal(ag.checklistTasks, 2);
  assert.ok(ag.goal.id);

  const bad = await api("POST", "/api/projects/goal-app/goals", { title: "Bad date", targetDate: "tomorrow" });
  assert.equal(bad.status, 400);

  const s1 = (await tool("register_session", { agent: "Goal Agent One", project: "goal-app" })).data;
  const s2 = (await tool("register_session", { agent: "Goal Agent Two", project: "goal-app" })).data;
  const swRes = await api("POST", "/api/projects/goal-app/goals", {
    title: "Launch billing",
    description: "Billing live",
    priority: "high",
    checklist: ["Add billing provider", "Add billing pages"],
    swarm: true,
  });
  assert.equal(swRes.status, 201);
  const sw = (await swRes.json()) as any;
  assert.equal(sw.checklistTasks, 2);
  assert.equal(sw.dispatched, 2);
  const coordId = sw.coordinatorSessionId as string;
  const workerId = coordId === s1.id ? s2.id : s1.id;
  const coordInbox = (await tool("get_inbox", { project: "goal-app", sessionId: coordId })).data;
  const coordMsg = coordInbox.messages.find((m: any) => m.source === "swarm");
  assert.ok(coordMsg.body.includes("already includes 2 checklist tasks"));
  assert.ok(coordMsg.body.includes("do not duplicate"));
  const workerInbox = (await tool("get_inbox", { project: "goal-app", sessionId: workerId })).data;
  const workerMsg = workerInbox.messages.find((m: any) => m.source === "swarm");
  assert.ok(workerMsg.body.includes("2 checklist tasks ready"));
  assert.ok(workerMsg.body.includes("waitSeconds 90"));
  const after = (await (await api("GET", "/api/projects/goal-app")).json()) as any;
  const launch = after.goals.find((g: any) => g.title === "Launch billing");
  assert.equal(launch.taskCount, 2);
  assert.equal(launch.priority, "high");
});

test("honest AI audit: weighted audited %, over-claimed gaps, staleness and request prompt", async () => {
  await api("POST", "/api/projects", { name: "Audit App", slug: "audit-app" });
  const plan = (await tool("submit_plan", {
    project: "audit-app",
    goals: [{ key: "g", title: "Core" }],
    tasks: [
      { title: "Task Done Claim", goal: "g", weight: 1 },
      { title: "Task Partial", goal: "g", weight: 2 },
      { title: "Task Todo", goal: "g", weight: 1 },
    ],
  })).data;
  const [t1, t2, t3] = plan.tasks.map((t: any) => t.id);
  await tool("start_task", { project: "audit-app", taskId: t1, owner: "builder" });
  await tool("complete_task", { project: "audit-app", taskId: t1, summary: "Claimed done", evidence: [{ type: "note", ref: "trust me" }] });
  await tool("start_task", { project: "audit-app", taskId: t2, owner: "builder" });
  const auditor = (await tool("register_session", { agent: "Auditor AI", project: "audit-app" })).data;

  const sub = (await tool("submit_audit", {
    project: "audit-app",
    sessionId: auditor.id,
    summary: "Checked repository files and tests honestly.",
    items: [
      { taskId: t1, verdict: "partial", percentDone: 40, findings: "UI scaffold only; no API and no tests", evidence: ["src/ui.tsx"] },
      { taskId: t2, verdict: "done", percentDone: 100, findings: "Implemented and tests pass", evidence: ["npm test"] },
      { taskId: t3, verdict: "not_done", percentDone: 0, findings: "Not started" },
    ],
  })).data;
  assert.equal(sub.auditedPercent, 60); // (1*40 + 2*100 + 1*0) / 4
  assert.equal(sub.claimedPercent, 25); // only t1 claimed done (weight 1 of 4)
  assert.equal(sub.verifiedPercent, 0);
  assert.equal(sub.tasksDone, 1);
  assert.equal(sub.tasksTotal, 3);
  assert.equal(sub.overclaimedCount, 1);
  assert.equal(sub.auditor, "Auditor AI");

  const gp = (await tool("get_project", { project: "audit-app" })).data;
  assert.equal(gp.audit.auditedPercent, 60);
  assert.equal(gp.audit.claimedPercent, 25);
  assert.equal(gp.audit.needsAudit, false);
  assert.ok(gp.audit.findings.some((f: any) => f.taskId === t1 && f.findings.includes("UI scaffold")));

  const ga = (await tool("get_audit", { project: "audit-app", historyLimit: 5 })).data;
  assert.equal(ga.latest.auditedPercent, 60);
  assert.equal(ga.latest.items.length, 3);
  assert.equal(ga.current.auditedPercent, 60);
  assert.equal(ga.current.deltaVsClaimed, 35);
  assert.equal(ga.stale, false);
  assert.equal(ga.needsAudit, false);

  // Must cover every active task.
  const incomplete = await tool("submit_audit", {
    project: "audit-app",
    sessionId: auditor.id,
    summary: "Missing tasks should fail",
    items: [{ taskId: t1, verdict: "done", percentDone: 100, findings: "x" }],
  });
  assert.equal(incomplete.isError, true);
  assert.match(incomplete.text, /Missing 2/);

  // Any later task change makes the audit stale until re-audited.
  await new Promise((r) => setTimeout(r, 10));
  await tool("start_task", { project: "audit-app", taskId: t3, owner: "builder2" });
  const stale = (await tool("get_audit", { project: "audit-app" })).data;
  assert.equal(stale.stale, true);
  assert.equal(stale.needsAudit, true);
  assert.ok(stale.staleReasons.length > 0);
  assert.ok(stale.changedTaskIds.includes(t3));
  const restAudit = (await (await api("GET", "/api/projects/audit-app/audit")).json()) as any;
  assert.equal(restAudit.audit.stale, true);

  // Requesting an audit queues a detailed prompt to the chosen live agent.
  const req = await api("POST", "/api/projects/audit-app/audit/request", { sessionId: auditor.id });
  assert.equal(req.status, 201);
  const reqBody = (await req.json()) as any;
  assert.equal(reqBody.sessionId, auditor.id);
  assert.equal(reqBody.auditTaskCount, 3);
  const inbox = (await tool("get_inbox", { project: "audit-app", sessionId: auditor.id })).data;
  const auditMsg = inbox.messages.find((m: any) => m.source === "audit");
  assert.ok(auditMsg && auditMsg.body.includes("Honest AI audit requested") && auditMsg.body.includes("submit_audit"));
  assert.ok(auditMsg.body.includes("do not trust claimed"));
  // MCP request_audit auto-picks a live session; activity records both events.
  const ra = (await tool("request_audit", { project: "audit-app" })).data;
  assert.ok(ra.sessionId && ra.messageId);
  const act = ((await (await api("GET", "/api/activity?project=audit-app")).json()) as any).events;
  assert.ok(act.some((e: any) => e.type === "audit_submitted" && e.message.includes("AI audit by Auditor AI")));
  assert.ok(act.some((e: any) => e.type === "audit_requested" && e.message.includes("Honest AI audit requested")));
  // Overview rollup includes the workspace honest audit summary.
  const overview = (await (await api("GET", "/api/overview")).json()) as any;
  assert.equal(overview.audit.projectsAudited, 1);
  assert.equal(overview.audit.tasksDone, 1);
  assert.equal(overview.audit.overclaimed, 1);
  assert.ok(overview.audit.auditedPercent !== null && overview.audit.auditedPercent > 0);
});

test("sub-agents: register and link helpers, counts for parents and teams, task claim, cycle guard", async () => {
  await api("POST", "/api/projects", { name: "Sub App", slug: "sub-app" });
  const plan = (await tool("submit_plan", {
    project: "sub-app",
    goals: [{ key: "g", title: "Goal" }],
    tasks: [
      { title: "Parent task", goal: "g", weight: 1 },
      { title: "Child task", goal: "g", weight: 1 },
    ],
  })).data;
  const [t1, t2] = plan.tasks.map((t: any) => t.id);
  const parent = (await tool("register_session", { agent: "Main Agent", project: "sub-app", taskId: t1 })).data;
  await tool("start_task", { project: "sub-app", taskId: t1, owner: "Main Agent" });

  const linked = (await tool("link_subagent", {
    parentSessionId: parent.id,
    agent: "Helper One",
    taskId: t2,
    role: "tester",
    note: "Writing tests",
  })).data;
  assert.equal(linked.linkedExisting, false);
  assert.equal(linked.child.parentSessionId, parent.id);
  assert.equal(linked.child.role, "tester");
  assert.equal(linked.child.taskId, t2);
  const childId = linked.child.sessionId as string;
  const detail1 = (await (await api("GET", "/api/projects/sub-app")).json()) as any;
  assert.equal(detail1.tasks.find((t: any) => t.id === t2).status, "in_progress");
  assert.equal(detail1.tasks.find((t: any) => t.id === t2).owner, "Helper One");

  const sessions1 = ((await (await api("GET", "/api/sessions")).json()) as any).sessions;
  assert.equal(sessions1.find((s: any) => s.id === parent.id).subagentCount, 1);

  // A sub-agent process can register itself directly with parentSessionId + role.
  const direct = (await tool("register_session", { agent: "Helper Two", parentSessionId: parent.id, role: "reviewer" })).data;
  assert.equal(direct.parentSessionId, parent.id);
  assert.equal(direct.parentAgent, "Main Agent");
  assert.equal(direct.role, "reviewer");
  assert.equal(direct.project.slug, "sub-app");

  // Link an existing live session as a sub-agent and move it onto the project.
  const side = (await tool("register_session", { agent: "Side Agent" })).data;
  const linkExisting = (await tool("link_subagent", {
    parentSessionId: parent.id,
    childSessionId: side.id,
    project: "sub-app",
    role: "researcher",
  })).data;
  assert.equal(linkExisting.linkedExisting, true);
  assert.equal(linkExisting.child.parentSessionId, parent.id);
  assert.equal(linkExisting.child.project.slug, "sub-app");

  const team = (await tool("team_status", { project: "sub-app" })).data;
  assert.equal(team.members.length, 4);
  assert.equal(team.summary.subAgents, 3);
  assert.equal(team.members.find((m: any) => m.sessionId === parent.id).subagentCount, 3);
  assert.ok(team.members.find((m: any) => m.sessionId === childId).isSubagent);
  assert.equal(team.members.find((m: any) => m.sessionId === childId).parentAgent, "Main Agent");

  // Cycles are rejected.
  const cycle = await tool("link_subagent", { parentSessionId: childId, childSessionId: parent.id });
  assert.equal(cycle.isError, true);
  assert.match(cycle.text, /cycle/i);

  const ls = (await tool("list_sessions", { project: "sub-app" })).data;
  assert.equal(ls.sessions.find((s: any) => s.sessionId === parent.id).subagentCount, 3);
  assert.equal(ls.sessions.find((s: any) => s.sessionId === childId).parentAgent, "Main Agent");
  assert.equal(ls.sessions.find((s: any) => s.sessionId === childId).isSubagent, true);
});

test("push monitor notifies on approval, reply, ack, stale agent, completion and rate limit without replaying history", async () => {
  const { createPushMonitor } = await import("../src/push-monitor.ts");
  const d2 = new SqliteDriver(":memory:");
  const s2 = new SqlStore(d2);
  await s2.migrate();
  const ws = await createWorkspace(s2, "Push WS");
  const app2 = createApp({ store: s2 });
  let rpcSeq = 0;
  async function call(name: string, args: Record<string, unknown> = {}) {
    const res = await app2.request("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${ws.token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcSeq, method: "tools/call", params: { name, arguments: args } }),
    });
    const body = (await res.json()) as any;
    if (body.result?.isError) throw new Error(`${name}: ${body.result.content?.[0]?.text}`);
    return JSON.parse(body.result.content[0].text);
  }
  async function rest(path: string, body: unknown) {
    const res = await app2.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${ws.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.ok(res.ok, `POST ${path} → ${res.status}`);
    return res.json();
  }
  const sends: Array<{ title: string; body: string; workspaceId?: string }> = [];
  let subs = 0;
  const push = {
    countForWorkspace: () => subs,
    send: async (payload: { title: string; body: string }, workspaceId?: string) => {
      sends.push({ title: payload.title, body: payload.body, workspaceId });
      return { sent: 1, removed: 0, failed: 0 };
    },
  };
  const monitor = createPushMonitor({ store: s2, workspaceId: ws.workspaceId, push, intervalMs: 100000 });
  try {
    await call("create_project", { name: "Push App", brief: "push monitor test" });
    const plan = await call("submit_plan", {
      project: "push-app",
      goals: [{ key: "g", title: "Goal" }],
      tasks: [{ title: "Ship it", goal: "g", weight: 1 }],
    });
    const taskId = plan.tasks[0].id;

    // No subscription → no sends and no work. First subscribed tick seeds silently.
    await monitor.tick();
    subs = 1;
    await monitor.tick();
    assert.equal(sends.length, 0, "seed tick must not replay history");

    // Approval request → push once.
    await call("request_permission", { project: "push-app", prompt: "May I deploy the release?" });
    await monitor.tick();
    assert.equal(sends.length, 1);
    assert.equal(sends[0].title, "Agent needs your input");
    assert.ok(sends[0].body.includes("May I deploy the release?"));
    assert.equal(sends[0].workspaceId, ws.workspaceId);
    await monitor.tick();
    assert.equal(sends.length, 1, "pending approval is not re-sent every tick");

    // Prompt thread: reply pushes, ack pushes, message itself does not.
    const { message } = (await rest("/api/messages", { body: "Please finish the checklist", project: "push-app" })) as any;
    await monitor.tick(); // records the new message
    assert.equal(sends.length, 1, "sending a prompt does not push");
    await call("get_inbox", { project: "push-app" });
    await call("reply_message", { messageId: message.id, body: "Halfway there — tests running." });
    await monitor.tick();
    assert.equal(sends.length, 2);
    assert.equal(sends[1].title, "Agent replied");
    assert.ok(sends[1].body.includes("Halfway there"));
    await monitor.tick();
    assert.equal(sends.length, 2, "same reply is not re-sent");
    await call("reply_message", { messageId: message.id, body: "Tests passed." });
    await monitor.tick();
    assert.equal(sends.length, 3, "second reply pushes again");
    await call("ack_message", { messageId: message.id, note: "Checklist complete" });
    await monitor.tick();
    assert.equal(sends.length, 4);
    assert.equal(sends[3].title, "Agent acknowledged your prompt");
    assert.ok(sends[3].body.includes("Checklist complete"));

    // Working agent that stops heartbeating → stale push; heartbeat clears it silently; no duplicate push.
    const sess = await call("register_session", { agent: "Push Test Agent", project: "push-app" });
    await monitor.tick(); // fresh session recorded
    assert.equal(sends.length, 4);
    await s2.updateSession(sess.id, { lastSeenAt: new Date(Date.now() - 12 * 60_000).toISOString() });
    await monitor.tick();
    assert.equal(sends.length, 5);
    assert.equal(sends[4].title, "Agent stopped checking in");
    assert.ok(sends[4].body.includes("Push Test Agent"));
    await monitor.tick();
    assert.equal(sends.length, 5, "stale alert is not repeated");
    await call("heartbeat_session", { sessionId: sess.id, status: "working" });
    await monitor.tick();
    await s2.updateSession(sess.id, { lastSeenAt: new Date(Date.now() - 12 * 60_000).toISOString() });
    await monitor.tick();
    assert.equal(sends.length, 6, "a fresh stale episode pushes again after recovery");
    await call("heartbeat_session", { sessionId: sess.id, status: "working" });
    await monitor.tick();

    // Completing the last task → project-complete push.
    await call("start_task", { project: "push-app", taskId });
    await call("complete_task", {
      project: "push-app",
      taskId,
      summary: "Done",
      evidence: [{ type: "note", ref: "push monitor test" }],
    });
    await monitor.tick();
    assert.equal(sends.length, 7);
    assert.equal(sends[6].title, "Push App is 100% complete");

    // Rate limit → push once.
    await call("report_rate_limit", { sessionId: sess.id, retryAfterMinutes: 30, window: "5-hour window", message: "quota hit" });
    await monitor.tick();
    assert.equal(sends.length, 8);
    assert.equal(sends[7].title, "Agent paused by rate limit");
    assert.ok(sends[7].body.includes("quota hit"));
    await monitor.tick();
    assert.equal(sends.length, 8);

    // Subscription removed → monitor resets; re-subscribing later seeds silently (no replay).
    subs = 0;
    await monitor.tick();
    subs = 1;
    await monitor.tick();
    assert.equal(sends.length, 8, "re-subscribe must not replay old transitions");
  } finally {
    d2.close();
  }
});

test("push service persists VAPID keys + subscriptions and prunes gone endpoints", async () => {
  const { PushService } = await import("../src/push.ts");
  const { mkdtempSync, rmSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "cc-push-"));
  try {
    const sent: Array<{ endpoint: string; body: any; ttl: number }> = [];
    let mode: "ok" | "gone" = "ok";
    const sender = async (sub: { endpoint: string }, payload: string, options: { TTL: number }) => {
      if (mode === "gone") {
        const err = new Error("Gone") as Error & { statusCode?: number };
        err.statusCode = 410;
        throw err;
      }
      sent.push({ endpoint: sub.endpoint, body: JSON.parse(payload), ttl: options.TTL });
      return {};
    };
    const svc = new PushService(dir, sender);
    svc.init();
    assert.ok(svc.publicKey.length > 40, "VAPID public key generated");
    assert.ok(existsSync(join(dir, "vapid-keys.json")));
    const firstKey = svc.publicKey;
    const epA = "https://push.example.test/sub-a";
    const epB = "https://push.example.test/sub-b";
    svc.addSubscription("ws_1", { endpoint: epA, keys: { p256dh: "p256dh-a", auth: "auth-a" } });
    svc.addSubscription("ws_1", { endpoint: epB, keys: { p256dh: "p256dh-b", auth: "auth-b" } });
    svc.addSubscription("ws_2", { endpoint: "https://push.example.test/sub-c", keys: { p256dh: "p256dh-c", auth: "auth-c" } });
    assert.equal(svc.count(), 3);
    assert.equal(svc.countForWorkspace("ws_1"), 2);
    assert.throws(() => svc.addSubscription("ws_1", { endpoint: "not-a-url", keys: {} }), /endpoint/);
    // Re-adding the same endpoint updates instead of duplicating.
    svc.addSubscription("ws_1", { endpoint: epA, keys: { p256dh: "p256dh-a2", auth: "auth-a2" } });
    assert.equal(svc.count(), 3);
    // Same browser keys with a rotated endpoint also replace the old record instead of duplicating the device.
    svc.addSubscription("ws_1", { endpoint: "https://push.example.test/sub-a-new", keys: { p256dh: "p256dh-a2", auth: "auth-a2" } });
    assert.equal(svc.count(), 3);
    assert.equal(svc.countForWorkspace("ws_1"), 2);

    const okRes = await svc.send({ title: "Agent needs your input", body: "Approve the deploy?" }, "ws_1");
    assert.deepEqual(okRes, { sent: 2, removed: 0, failed: 0 });
    assert.equal(sent.length, 2);
    assert.equal(sent[0].body.title, "Agent needs your input");
    assert.equal(sent[0].body.url, "/phone");
    assert.equal(sent[0].ttl, 3600);

    // Restart: keys and subscriptions survive, reloaded from disk.
    const svc2 = new PushService(dir, sender);
    svc2.init();
    assert.equal(svc2.publicKey, firstKey);
    assert.equal(svc2.count(), 3);

    // A 410 Gone from the relay removes only that stale subscription.
    mode = "gone";
    const goneRes = await svc2.send({ title: "Ping", body: "x" }, "ws_1");
    assert.deepEqual(goneRes, { sent: 0, removed: 2, failed: 0 });
    assert.equal(svc2.countForWorkspace("ws_1"), 0);
    assert.equal(svc2.countForWorkspace("ws_2"), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("harness catalog covers 50+ MCP clients with installable snippets", async () => {
  const { HARNESSES, harnessPromptLines } = await import("../web/src/harnesses.ts");
  const { buildAgentSetupPrompt } = await import("../web/src/agentPrompt.ts");
  assert.ok(HARNESSES.length >= 50, `expected 50+ harnesses, got ${HARNESSES.length}`);
  const ids = new Set(HARNESSES.map((h: { id: string }) => h.id));
  assert.equal(ids.size, HARNESSES.length, "duplicate harness ids");
  const ctx = { token: "cc_test", mcpUrl: "http://127.0.0.1:8787/mcp", apiBase: "http://127.0.0.1:8787" };
  for (const h of HARNESSES) {
    assert.ok(h.docs.startsWith("https://"), `${h.id} docs link must be https`);
    const code = h.code(ctx);
    assert.ok(code.length > 20, `${h.id} snippet too short`);
    if (code.includes(ctx.mcpUrl)) {
      // remote-only clients (cloud agents, browser-hosted chat apps) point at the engine endpoint
    } else assert.ok(code.includes("command-center-agent-mcp"), `${h.id} stdio snippet must run command-center-agent-mcp`);
    if (h.remote) assert.ok(h.remote(ctx).includes(ctx.mcpUrl), `${h.id} remote snippet must include the endpoint`);
  }
  const names = HARNESSES.map((h: { name: string }) => h.name);
  for (const expected of [
    "OpenHands",
    "Kimi Code CLI",
    "Mistral Vibe",
    "iFlow CLI",
    "Grok CLI",
    "Visual Studio",
    "JetBrains AI Assistant",
    "Xcode 26",
    "Eclipse",
    "GitHub Copilot coding agent",
    "Devin (cloud app)",
    "Claude Desktop",
    "LM Studio",
    "Cherry Studio",
    "LibreChat",
    "Open WebUI",
  ]) {
    assert.ok(names.some((n: string) => n.includes(expected)), `missing harness ${expected}`);
  }
  const prompt = buildAgentSetupPrompt({
    token: ctx.token,
    mcpUrl: ctx.mcpUrl,
    dashboardUrl: "http://localhost:5173",
    workspaceName: "Test",
    projects: [],
  });
  // Coding agents must be listed in the one-paste prompt; chat/cloud-only clients stay out of it.
  for (const name of ["OpenHands", "Kimi Code CLI", "Mistral Vibe", "iFlow CLI", "Grok CLI", "Visual Studio", "JetBrains AI Assistant", "Xcode 26", "Eclipse (GitHub Copilot)"]) {
    assert.ok(prompt.includes(name), `prompt missing harness ${name}`);
  }
  assert.ok(!prompt.includes("Open WebUI"), "chat apps should not be listed in the coding-agent prompt");
  assert.ok(!prompt.includes("Claude Desktop"), "Claude Desktop is a chat client, not a coding harness");
  assert.ok(harnessPromptLines().length >= 35);
});

test("wait_for_decision returns when the user answers", async () => {
  await api("POST", "/api/projects", { name: "Wait App" });
  const perm = await tool("request_permission", {
    project: "wait-app",
    prompt: "Allow deploy?",
  });
  const waiting = tool("wait_for_decision", { decisionId: perm.data.id, timeoutSeconds: 5 });
  await new Promise((r) => setTimeout(r, 200));
  const resolved = await api("POST", `/api/decisions/${perm.data.id}/resolve`, {
    status: "approved",
    response: "go ahead",
  });
  assert.equal(resolved.status, 200);
  const early = await waiting;
  assert.equal(early.isError, false, early.text);
  assert.equal(early.data.status, "approved");
  assert.equal(early.data.response, "go ahead");

  const perm2 = await tool("request_permission", { project: "wait-app", prompt: "Another question?" });
  const timedOut = await tool("wait_for_decision", { decisionId: perm2.data.id, timeoutSeconds: 0 });
  assert.equal(timedOut.data.status, "pending");
});
