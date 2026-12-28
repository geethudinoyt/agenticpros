/**
 * Desktop browser flows (optional, needs Chrome/Edge installed):
 *
 *   npm run build --prefix web && npm run build
 *   npm run test:e2e:desktop        # or npm run test:e2e for phone + desktop
 *
 * Starts a throwaway engine (temp data dir + random port), seeds the demo
 * workspace, then drives the built dashboard at /app/ through:
 * range selector, sidebar task search, cancel task, activity filter,
 * edit project, evidence checks (file/commit pass, missing file fails 409),
 * delete project and SSE live refresh.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "..", "..");
const port = 18820 + Math.floor(Math.random() * 150);
const base = `http://127.0.0.1:${port}`;
const workDir = mkdtempSync(join(tmpdir(), "cc-e2e-desktop-"));
const dataDir = join(workDir, "data");
mkdirSync(dataDir, { recursive: true });
const dataFile = join(dataDir, "command-center.sqlite");
const tokenFile = join(dataDir, "local-token.txt");
const engineEntry = join(root, "dist", "local.mjs");
const dashDir = join(root, "web", "dist");

if (!existsSync(engineEntry)) fail("dist/local.mjs is missing — run `npm run build` first.");
if (!existsSync(join(dashDir, "index.html"))) fail("web/dist is missing — run `npm run build --prefix web` first.");

function fail(message) {
  console.error(`E2E failed: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const engine = spawn(process.execPath, [engineEntry], {
  cwd: workDir,
  env: { ...process.env, PORT: String(port), DATA_FILE: dataFile, LOCAL_TOKEN_FILE: tokenFile, HOST: "127.0.0.1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let engineLog = "";
engine.stdout.on("data", (d) => (engineLog += d.toString()));
engine.stderr.on("data", (d) => (engineLog += d.toString()));

let browser;
let repoDir = "";
try {
  // 1 · wait for engine
  let up = false;
  for (let i = 0; i < 80 && !up; i += 1) {
    try {
      up = (await fetch(`${base}/health`)).ok;
    } catch {
      /* not up yet */
    }
    if (!up) await sleep(150);
  }
  if (!up) fail(`engine did not start:\n${engineLog}`);
  const token = readFileSync(tokenFile, "utf8").trim();
  const R = {};

  // 1b · launch browser and verify the first-visit setup prompt on an empty workspace (no sessions yet)
  const channels = process.env.E2E_CHANNEL ? [process.env.E2E_CHANNEL] : ["chrome", "msedge", undefined];
  for (const channel of channels) {
    try {
      browser = await chromium.launch(channel ? { channel, headless: true } : { headless: true });
      break;
    } catch {
      /* try next browser */
    }
  }
  if (!browser) fail("no Chrome/Edge/Chromium available (set E2E_CHANNEL to a Playwright channel)");
  {
    const ctx0 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const p0 = await ctx0.newPage();
    await p0.goto(`${base}/app/#/`, { waitUntil: "domcontentloaded" });
    await p0.waitForSelector(".modal", { timeout: 12000 });
    const welcomeText = (await p0.locator(".modal").innerText()).replace(/\s+/g, " ");
    if (!welcomeText.includes("Connect your first AI agent") || !/Copy setup prompt/i.test(welcomeText)) {
      fail(`welcome modal missing setup prompt: ${welcomeText.slice(0, 160)}`);
    }
    R.welcome = {
      title: "Connect your first AI agent",
      harnessChips: await p0.locator(".welcome-harnesses .kpi-chip").count(),
      copyButton: await p0.getByRole("button", { name: /Copy setup prompt/i }).count(),
    };
    await p0.getByRole("button", { name: "Not now" }).click();
    await p0.waitForFunction(() => document.querySelectorAll(".modal").length === 0, null, { timeout: 5000 });
    R.welcome.dismissed = true;
    await ctx0.close();
  }

  // 2 · seed the demo workspace into this throwaway engine
  const seed = spawnSync(
    process.execPath,
    [join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "scripts", "seed.ts")],
    {
      cwd: workDir,
      env: { ...process.env, CC_URL: base, CC_TOKEN: token, DATA_FILE: dataFile },
      encoding: "utf8",
      timeout: 90000,
    },
  );
  if (seed.status !== 0) fail(`seed failed:\n${seed.stdout}\n${seed.stderr}`);

  // 3 · MCP + REST helpers
  let rpcId = 0;
  async function tool(name, args) {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    }).then((r) => r.json());
    const text = res.result?.content?.[0]?.text ?? "";
    if (res.error || res.result?.isError) throw new Error(`${name}: ${text || JSON.stringify(res.error)}`);
    return JSON.parse(text);
  }
  async function api(method, path, body) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  // 4 · a project with a real temp repo to exercise evidence checks from the UI
  repoDir = join(workDir, "repo");
  mkdirSync(repoDir, { recursive: true });
  writeFileSync(join(repoDir, "note.md"), "hello evidence\n");
  execFileSync("git", ["init", "-q"], { cwd: repoDir });
  execFileSync("git", ["add", "note.md"], { cwd: repoDir });
  execFileSync("git", ["-c", "user.name=E2E", "-c", "user.email=e2e@example.com", "commit", "-q", "-m", "Initial evidence commit"], {
    cwd: repoDir,
  });
  const commitHash = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();

  const created = await api("POST", "/api/projects", { name: "Verify Demo", brief: "Original brief text", repoPath: repoDir });
  if (created.status >= 300) fail(`create project failed: ${created.status}`);
  const plan = await tool("submit_plan", {
    project: "verify-demo",
    goals: [{ key: "g", title: "Demo goal" }],
    tasks: [
      { title: "Write notes", goal: "g", weight: 1 },
      { title: "Commit work", goal: "g", weight: 1 },
      { title: "Fix absent file", goal: "g", weight: 1 },
      { title: "Temp chore", goal: "g", weight: 1 },
    ],
  });
  const taskByTitle = (title) => {
    const t = plan.tasks.find((x) => x.title === title);
    if (!t) throw new Error(`plan task missing: ${title}`);
    return t;
  };
  const complete = async (title, summary, evidence) => {
    const t = taskByTitle(title);
    await tool("start_task", { project: "verify-demo", taskId: t.id });
    await tool("complete_task", { project: "verify-demo", taskId: t.id, summary, evidence });
  };
  await complete("Write notes", "notes written", [
    { type: "file", ref: "note.md" },
    { type: "test", ref: "npm test" },
  ]);
  await complete("Commit work", "committed", [{ type: "commit", ref: commitHash }]);
  await complete("Fix absent file", "claims fixed", [{ type: "file", ref: "missing.txt" }]);

  // 5 · browser page for the dashboard flows
  const pageErrors = [];
  const consoleErrors = [];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("dialog", (d) => d.accept());

  await page.goto(`${base}/app/#/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".grid-kpis", { timeout: 15000 });
  await page.waitForTimeout(500);

  // flow 1 · range selector + persistence
  const rangeBefore = await page.locator(".chart-card .card-sub").innerText();
  if (!rangeBefore.includes("last 14 days")) fail(`unexpected initial range label: ${rangeBefore}`);
  await page.locator(".range-tab", { hasText: "30d" }).click();
  await page.waitForFunction(() => document.querySelector(".chart-card .card-sub")?.textContent?.includes("30 days"), null, { timeout: 8000 });
  R.range = {
    before: rangeBefore.trim(),
    after: (await page.locator(".chart-card .card-sub").innerText()).trim(),
    stored: await page.evaluate(() => localStorage.getItem("cc_range")),
    active: (await page.locator(".range-tab.active").innerText()).trim(),
    chartSvg: await page.locator(".chart-card .chart-wrap svg").count(),
  };
  if (R.range.stored !== "30" || R.range.active !== "30d" || R.range.chartSvg === 0) fail(`range selector broken: ${JSON.stringify(R.range)}`);

  R.visuals = {
    kpiVisuals: await page.locator(".kpi-visual").count(),
    projectSparks: await page.locator(".project-card .spark-svg").count(),
    projectGoalBars: await page.locator(".project-card .pc-goal").count(),
    liveChip: await page.locator(".chip-live").count(),
  };
  if (R.visuals.kpiVisuals < 5 || R.visuals.projectSparks < 1 || R.visuals.projectGoalBars < 1 || R.visuals.liveChip !== 1) {
    fail(`overview visuals missing: ${JSON.stringify(R.visuals)}`);
  }

  // flow 1a2 · graph zoom: wheel zoom, zoom buttons, drag pan, double-click, keyboard + reset
  const gChart = page.locator(".completion-chart").first();
  await gChart.waitFor({ state: "visible", timeout: 8000 });
  await gChart.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector(".completion-chart .chart-line"), null, { timeout: 8000 });
  await page.waitForTimeout(800);
  const gBox = await gChart.boundingBox();
  if (!gBox) fail("chart bounding box missing");
  const zoomLevel = () => gChart.evaluate((el) => Number(el.dataset.zoomLevel || "1"));
  const zoomedFlag = () => gChart.evaluate((el) => el.dataset.zoomed);
  if ((await zoomedFlag()) !== "false") fail("chart starts zoomed");
  await page.mouse.move(gBox.x + gBox.width * 0.6, gBox.y + gBox.height * 0.5);
  await page.mouse.wheel(0, -320);
  await page.waitForFunction(() => Number(document.querySelector(".completion-chart")?.dataset.zoomLevel || "1") > 1.15, null, { timeout: 5000 });
  const wheelLevel = await zoomLevel();
  const badge = (await gChart.locator(".chart-zoom-badge").innerText()).trim();
  const hint = (await gChart.locator(".chart-zoom-hint").innerText()).trim();
  await gChart.locator('button[aria-label="Zoom in graph"]').click();
  await page.waitForFunction((prev) => Number(document.querySelector(".completion-chart")?.dataset.zoomLevel || "1") > prev + 0.1, wheelLevel, { timeout: 5000 });
  const buttonLevel = await zoomLevel();
  const beforePan = await gChart.evaluate((el) => Number(el.dataset.viewStart));
  await page.mouse.move(gBox.x + gBox.width * 0.65, gBox.y + gBox.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(gBox.x + gBox.width * 0.35, gBox.y + gBox.height * 0.5, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction((prev) => Number(document.querySelector(".completion-chart")?.dataset.viewStart) > prev + 1000, beforePan, { timeout: 5000 });
  const afterPan = await gChart.evaluate((el) => Number(el.dataset.viewStart));
  const ticksWhileZoomed = (await gChart.locator(".chart-tick").allTextContents()).filter((t) => !t.endsWith("%"));
  await gChart.locator('button[aria-label="Zoom out graph"]').click();
  await page.waitForFunction((prev) => Number(document.querySelector(".completion-chart")?.dataset.zoomLevel || "1") < prev - 0.05, buttonLevel, { timeout: 5000 });
  const outLevel = await zoomLevel();
  await gChart.locator('button[aria-label="Reset graph zoom"]').click();
  await page.waitForFunction(() => document.querySelector(".completion-chart")?.dataset.zoomed === "false", null, { timeout: 5000 });
  const resetLevel = await zoomLevel();
  await page.mouse.dblclick(gBox.x + gBox.width * 0.5, gBox.y + gBox.height * 0.5);
  await page.waitForFunction(() => document.querySelector(".completion-chart")?.dataset.zoomed === "true", null, { timeout: 5000 });
  const dblLevel = await zoomLevel();
  await gChart.locator('button[aria-label="Reset graph zoom"]').click();
  await page.waitForFunction(() => document.querySelector(".completion-chart")?.dataset.zoomed === "false", null, { timeout: 5000 });
  await gChart.focus();
  await page.keyboard.press("+");
  await page.waitForFunction(() => document.querySelector(".completion-chart")?.dataset.zoomed === "true", null, { timeout: 5000 });
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("0");
  await page.waitForFunction(() => document.querySelector(".completion-chart")?.dataset.zoomed === "false", null, { timeout: 5000 });
  R.chartZoom = {
    wheelLevel: Number(wheelLevel.toFixed(2)),
    badge,
    zoomInLevel: Number(buttonLevel.toFixed(2)),
    panned: afterPan > beforePan,
    zoomOutLevel: Number(outLevel.toFixed(2)),
    resetLevel,
    doubleClickLevel: dblLevel,
    keyboardWorks: true,
    hint,
    ticksWhileZoomed,
  };
  if (!(buttonLevel > wheelLevel && outLevel < buttonLevel && resetLevel === 1 && dblLevel > 1 && hint.length > 5)) {
    fail(`chart zoom broken: ${JSON.stringify(R.chartZoom)}`);
  }

  // flow 1b · command palette (Ctrl K): search, open project, close
  await page.keyboard.press("Control+k");
  await page.waitForSelector(".palette", { timeout: 5000 });
  await page.locator(".palette-input").fill("pulse");
  await page.waitForFunction(
    () => [...document.querySelectorAll(".palette-row")].some((r) => r.textContent?.includes("Pulse Mobile")),
    null,
    { timeout: 6000 },
  );
  await page.locator(".palette-row", { hasText: "Pulse Mobile" }).first().click();
  await page.waitForFunction(() => document.querySelector(".page-title")?.textContent?.includes("Pulse Mobile"), null, { timeout: 8000 });
  if ((await page.locator(".palette").count()) !== 0) fail("command palette stayed open after picking a project");
  R.palette = { navigatedTitle: (await page.locator(".page-title").innerText()).replace(/\s+/g, " ").trim(), closed: true };
  await page.locator(".nav-item", { hasText: "Overview" }).click();
  await page.waitForSelector(".grid-kpis", { timeout: 8000 });
  await page.waitForTimeout(400);

  // flow 2 · sidebar task search → project navigation
  await page.locator(".side-search-input").fill("streak");
  await page.waitForSelector(".side-task-item", { timeout: 6000 });
  const searchItems = await page.locator(".side-task-item").allInnerTexts();
  if (!searchItems.some((t) => t.includes("Daily check-in and streak calculation"))) fail(`task search missed: ${JSON.stringify(searchItems)}`);
  await page.locator(".side-task-item", { hasText: "Daily check-in and streak calculation" }).click();
  await page.waitForFunction(() => document.querySelector(".page-title")?.textContent?.includes("Pulse Mobile"), null, { timeout: 8000 });
  R.search = {
    navigatedTitle: (await page.locator(".page-title").innerText()).replace(/\s+/g, " ").trim(),
    queryCleared: (await page.locator(".side-search-input").inputValue()) === "",
  };
  if (!R.search.queryCleared) fail("search query was not cleared after navigation");

  // flow 3 · cancel a task from the project page
  const remindersRow = page.locator(".task", { hasText: "Local notification reminders" });
  await remindersRow.scrollIntoViewIfNeeded();
  await remindersRow.getByRole("button", { name: "Cancel task" }).click();
  await page.waitForFunction(
    () => [...document.querySelectorAll(".task")].some((t) => t.textContent?.includes("Local notification reminders") && t.classList.contains("task-cancelled")),
    null,
    { timeout: 8000 },
  );
  R.cancelTask = { toast: (await page.locator(".toast").innerText().catch(() => "")).replace(/\s+/g, " ").trim() };

  // flow 4 · activity filter for sessions & rate limits
  await page.locator(".nav-item", { hasText: "Activity" }).click();
  await page.waitForSelector(".table tbody tr .type-tag", { timeout: 10000 });
  await page.locator('select[aria-label="Filter activity by type"]').selectOption("sessions");
  await page.waitForFunction(
    () => {
      const tags = [...document.querySelectorAll(".table tbody tr .type-tag")].map((t) => t.textContent?.trim() ?? "");
      return tags.length > 0 && tags.some((t) => t === "Rate limited");
    },
    null,
    { timeout: 8000 },
  );
  R.activity = {
    tags: [...new Set(await page.locator(".table tbody tr .type-tag").allInnerTexts())],
    firstMessage: (await page.locator(".table tbody tr .td-message").first().innerText().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 120),
  };

  // flow 5 · project edit modal, evidence checks, cancel, delete
  await page.goto(`${base}/app/#/p/verify-demo`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".completion-card", { timeout: 10000 });
  await page.getByRole("button", { name: "Edit project" }).click();
  await page.waitForSelector(".modal");
  const modalName = await page.locator(".modal input").nth(0).inputValue();
  const modalRepo = await page.locator(".modal input").nth(1).inputValue();
  if (modalName !== "Verify Demo" || modalRepo !== repoDir) fail(`edit modal prefill wrong: name="${modalName}" repo="${modalRepo}"`);
  await page.locator(".modal textarea").fill("Updated brief via UI");
  await page.locator(".modal").getByRole("button", { name: "Save changes" }).click();
  await page.waitForFunction(() => document.querySelector(".page-sub")?.textContent?.includes("Updated brief via UI"), null, { timeout: 8000 });
  if ((await page.locator(".modal").count()) !== 0) fail("edit modal did not close after saving");
  R.editProject = { namePrefilled: true, repoPathPrefilled: true, briefSaved: true };

  // flow 5a · "Copy task prompt" builds a state-aware multi-agent handoff prompt
  await page.getByRole("button", { name: /Copy task prompt/i }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("Copied!")), null, { timeout: 5000 });
  const taskPrompt = await page.evaluate(() => navigator.clipboard.readText());
  R.taskPrompt = {
    copied: taskPrompt.includes('project "verify-demo"') && taskPrompt.includes("get_project") && taskPrompt.includes("nextStep"),
    mentionsSessionEtiquette: taskPrompt.includes("register_session") && taskPrompt.includes("complete_task"),
    length: taskPrompt.length,
  };
  if (!R.taskPrompt.copied || !R.taskPrompt.mentionsSessionEtiquette) fail(`task prompt wrong: ${taskPrompt.slice(0, 200)}`);

  // flow 5a2 · dashboard prompt composer → agent inbox → ack note shown in the prompt history
  await page.locator(".prompt-input").fill("Dashboard prompt: verify the notes evidence");
  await page.locator(".prompt-card").getByRole("button", { name: /Send prompt/i }).click();
  await page.waitForFunction(
    () => document.querySelector(".prompt-card")?.textContent?.includes("Dashboard prompt: verify the notes evidence"),
    null,
    { timeout: 6000 },
  );
  const inbox2 = await tool("get_inbox", { project: "verify-demo" });
  const gotMsg = inbox2.messages.find((m) => m.body === "Dashboard prompt: verify the notes evidence");
  if (!gotMsg) fail(`dashboard prompt not in agent inbox: ${JSON.stringify(inbox2)}`);
  await tool("reply_message", { messageId: gotMsg.id, body: "Found the notes evidence; checking links next." });
  await page.waitForFunction(() => document.querySelector(".prompt-card .pmsg-reply")?.textContent?.includes("Found the notes evidence"), null, { timeout: 8000 });
  const replyShownInComposer = (await page.locator(".prompt-card .pmsg-reply").count()) >= 1;
  await tool("ack_message", { messageId: gotMsg.id, note: "ack from e2e" });
  await page.waitForFunction(() => document.querySelector(".prompt-card")?.textContent?.includes("ack from e2e"), null, { timeout: 8000 });
  if (!replyShownInComposer) fail("thread reply did not appear in the project prompt composer");
  R.projectPrompt = { sent: true, deliveredToAgent: true, replyShown: true, ackShown: true };

  // flow 5b · task board view toggle, status filter from the Task mix bars, and back to list
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await page.waitForSelector(".task-board .kb-card", { timeout: 6000 });
  R.board = { columns: await page.locator(".kb-col").count(), cards: await page.locator(".kb-card").count() };
  if (R.board.cards !== 4 || R.board.columns !== 5) fail(`task board wrong: ${JSON.stringify(R.board)}`);
  await page.locator('.mix-col[data-status="todo"]').scrollIntoViewIfNeeded();
  await page.locator('.mix-col[data-status="todo"]').click();
  await page.waitForFunction(() => document.querySelectorAll(".kb-col").length === 1, null, { timeout: 5000 });
  if ((await page.locator(".kb-card").count()) !== 1) fail("board status filter did not limit cards");
  await page.locator(".task-filter-bar").getByRole("button", { name: "Show all tasks" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".kb-col").length === 5, null, { timeout: 5000 });
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.waitForSelector(".goal .task-list .task", { timeout: 6000 });

  // flow 5c · clicking the "To do" bar in the Task mix shows only todo tasks in the list
  await page.locator('.mix-col[data-status="todo"]').click();
  await page.waitForSelector(".task-filter-bar", { timeout: 5000 });
  const filteredTitles = await page.locator(".task-list .task .task-title").allInnerTexts();
  R.taskFilter = {
    bar: (await page.locator(".task-filter-bar").innerText()).replace(/\s+/g, " ").trim(),
    titles: filteredTitles,
    pressed: await page.locator('.mix-col[data-status="todo"]').getAttribute("aria-pressed"),
  };
  if (filteredTitles.length !== 1 || filteredTitles[0] !== "Temp chore") fail(`todo filter wrong: ${JSON.stringify(filteredTitles)}`);
  await page.locator(".task-filter-bar").getByRole("button", { name: "Show all tasks" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".task-list .task").length === 4, null, { timeout: 6000 });

  const rowA = page.locator(".task", { hasText: "Write notes" });
  await rowA.scrollIntoViewIfNeeded();
  await rowA.getByRole("button", { name: "Mark verified" }).click();
  await page.waitForFunction(
    () => [...document.querySelectorAll(".task")].some((t) => t.textContent?.includes("Write notes") && t.classList.contains("task-verified")),
    null,
    { timeout: 10000 },
  );
  R.verifyFileAndTest = (await page.locator(".toast").innerText().catch(() => "")).replace(/\s+/g, " ").trim();

  const rowCommit = page.locator(".task", { hasText: "Commit work" });
  await rowCommit.scrollIntoViewIfNeeded();
  await rowCommit.getByRole("button", { name: "Mark verified" }).click();
  await page.waitForFunction(
    () => [...document.querySelectorAll(".task")].some((t) => t.textContent?.includes("Commit work") && t.classList.contains("task-verified")),
    null,
    { timeout: 10000 },
  );
  R.verifyCommit = { commitHash: commitHash.slice(0, 10), verified: true };

  const rowB = page.locator(".task", { hasText: "Fix absent file" });
  await rowB.scrollIntoViewIfNeeded();
  await rowB.getByRole("button", { name: "Mark verified" }).click();
  await page.waitForFunction(
    () => [...document.querySelectorAll(".task")].some((t) => t.textContent?.includes("Fix absent file") && t.querySelector(".form-error")),
    null,
    { timeout: 10000 },
  );
  const failError = (await rowB.locator(".form-error").innerText()).replace(/\s+/g, " ").trim();
  const rowBClass = (await rowB.getAttribute("class")) ?? "";
  if (!failError.includes("missing.txt")) fail(`evidence failure message wrong: ${failError}`);
  if (!rowBClass.includes("task-done") || rowBClass.includes("task-verified")) fail(`task should stay claimed after failed check: ${rowBClass}`);
  R.verifyMissingFile = { error: failError.slice(0, 160), stayedClaimed: true };

  const rowC = page.locator(".task", { hasText: "Temp chore" });
  await rowC.scrollIntoViewIfNeeded();
  await rowC.getByRole("button", { name: "Cancel task" }).click();
  await page.waitForFunction(
    () => [...document.querySelectorAll(".task")].some((t) => t.textContent?.includes("Temp chore") && t.classList.contains("task-cancelled")),
    null,
    { timeout: 8000 },
  );

  await page.getByRole("button", { name: "Edit project" }).click();
  await page.waitForSelector(".modal");
  await page.locator(".modal").getByRole("button", { name: "Delete project" }).click();
  await page.waitForSelector(".grid-kpis", { timeout: 10000 });
  await page.waitForTimeout(500);
  R.deleteProject = {
    onOverview: page.url().includes("#/"),
    projectGone: (await page.locator(".project-card", { hasText: "Verify Demo" }).count()) === 0,
    projectsNow: await page.locator(".project-card").count(),
  };
  if (!R.deleteProject.projectGone || !R.deleteProject.onOverview) fail(`delete project failed: ${JSON.stringify(R.deleteProject)}`);

  // flow 6 · SSE live refresh: an API change appears without a manual reload
  const t0 = Date.now();
  await tool("post_update", { project: "taskflow", message: "SSE live update probe 42" });
  await page.waitForFunction(() => document.body.innerText.includes("SSE live update probe 42"), null, { timeout: 8000 });
  R.sse = { latencyMs: Date.now() - t0 };

  // flow 6b · activity full-text search (backend ?q= + UI input)
  await page.locator(".nav-item", { hasText: "Activity" }).first().click();
  await page.waitForSelector(".table tbody tr", { timeout: 8000 });
  // The previous visit's type filter (Sessions & rate limits) was remembered and restored — clear it first.
  const restoredTypeFilter = await page.locator('select[aria-label="Filter activity by type"]').inputValue();
  if (restoredTypeFilter !== "all") {
    await page.getByRole("button", { name: "Clear filters" }).click();
    await page.waitForFunction(() => document.querySelector('select[aria-label="Filter activity by type"]')?.value === "all", null, { timeout: 5000 });
  }
  R.activityFilterRestored = { type: restoredTypeFilter };
  await page.locator(".activity-search").fill("SSE live update probe 42");
  await page.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll(".table tbody tr .td-message")];
      return rows.length > 0 && rows.every((r) => r.textContent?.includes("SSE live update probe"));
    },
    null,
    { timeout: 6000 },
  );
  R.activitySearch = { rows: await page.locator(".table tbody tr").count(), filtered: true };

  // flow 6b2 · saved activity filters: save the current filter, reload, clear, re-apply from the chip
  await page.locator(".saved-filters-row").getByRole("button", { name: /Save filter/i }).click();
  await page.locator(".saved-filter-form input").fill("SSE probe saved");
  await page.locator(".saved-filter-form").getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll(".saved-filter-chip")].some((c) => c.textContent?.includes("SSE probe saved")), null, { timeout: 5000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(".saved-filter-chip", { timeout: 10000 });
  await page.waitForFunction(() => (document.querySelector(".activity-search"))?.value === "SSE live update probe 42", null, { timeout: 8000 });
  const restoredLastFilter = await page.locator(".activity-search").inputValue();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.waitForFunction(() => (document.querySelector(".activity-search"))?.value === "", null, { timeout: 5000 });
  await page.locator(".saved-filter-apply", { hasText: "SSE probe saved" }).click();
  await page.waitForFunction(() => {
    const input = document.querySelector(".activity-search");
    const rows = [...document.querySelectorAll(".table tbody tr .td-message")];
    return input && input.value === "SSE live update probe 42" && rows.length > 0 && rows.every((r) => r.textContent?.includes("SSE live update probe"));
  }, null, { timeout: 8000 });
  R.savedFilter = {
    restoredLastFilter,
    saved: true,
    persistedAfterReload: (await page.locator(".saved-filter-chip").count()) >= 1,
    reapplied: true,
  };

  // flow 6c · companion CLI (dist/command-center.mjs): status / prompt / messages / spawn
  const cliEnv = { ...process.env, CC_URL: base, CC_TOKEN: token };
  const cli = (...a) => spawnSync(process.execPath, [join(root, "dist", "command-center.mjs"), ...a], { env: cliEnv, encoding: "utf8", timeout: 20000 });
  const cliStatus = cli("status");
  if (cliStatus.status !== 0 || !cliStatus.stdout.includes("Workspace:")) fail(`cli status failed: ${cliStatus.stderr || cliStatus.stdout}`);
  const cliPrompt = cli("prompt", "CLI prompt: check the release checklist", "--project", "taskflow");
  if (cliPrompt.status !== 0 || !cliPrompt.stdout.includes("Prompt queued")) fail(`cli prompt failed: ${cliPrompt.stderr || cliPrompt.stdout}`);
  const cliMessages = cli("messages");
  if (cliMessages.status !== 0 || !cliMessages.stdout.includes("CLI prompt: check the release checklist")) fail(`cli messages failed: ${cliMessages.stderr || cliMessages.stdout}`);
  const cliSpawn = cli("spawn", "taskflow");
  if (cliSpawn.status !== 0 || !cliSpawn.stdout.includes('project "taskflow"') || !cliSpawn.stdout.includes("get_project")) fail(`cli spawn failed: ${cliSpawn.stderr || cliSpawn.stdout}`);
  const cliDoctor = cli("doctor");
  if (cliDoctor.status !== 0 || !cliDoctor.stdout.includes("reachable")) fail(`cli doctor failed: ${cliDoctor.stderr || cliDoctor.stdout}`);
  R.cli = { status: true, prompt: true, messages: true, spawn: true, doctor: true };

  // flow 6d · pin a project from the sidebar: it moves to the top and survives a reload
  await page.locator(".nav-item", { hasText: "Overview" }).first().click();
  await page.waitForSelector(".side-project-wrap", { timeout: 8000 });
  const wraps = page.locator(".side-project-wrap");
  const wrapCount = await wraps.count();
  if (wrapCount < 2) fail(`need at least 2 projects to test pinning, got ${wrapCount}`);
  const lastWrap = wraps.nth(wrapCount - 1);
  const pinSlug = await lastWrap.getAttribute("data-project");
  await lastWrap.locator(".side-pin").click();
  await page.waitForFunction((slug) => {
    const first = document.querySelector(".side-project-wrap");
    return first && first.getAttribute("data-project") === slug && first.getAttribute("data-pinned") === "true";
  }, pinSlug, { timeout: 5000 });
  const pinnedFromSidebar = await page.evaluate(() => JSON.parse(localStorage.getItem("cc_pinned_projects") || "[]"));
  const firstPinnedAfterClick = await wraps.first().getAttribute("data-project");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(".side-project-wrap", { timeout: 10000 });
  await page.waitForFunction((slug) => document.querySelector(".side-project-wrap")?.getAttribute("data-project") === slug, pinSlug, { timeout: 8000 });
  const firstPinnedAfterReload = await page.locator(".side-project-wrap").first().getAttribute("data-project");
  const firstPinnedFlag = await page.locator(".side-project-wrap").first().getAttribute("data-pinned");
  if (firstPinnedAfterReload !== pinSlug || firstPinnedFlag !== "true" || !pinnedFromSidebar.includes(pinSlug)) {
    fail(`pin flow broken: ${JSON.stringify({ pinSlug, pinnedFromSidebar, firstPinnedAfterClick, firstPinnedAfterReload, firstPinnedFlag })}`);
  }
  // unpin again and confirm normal ordering returns
  await page.locator(".side-project-wrap").first().locator(".side-pin").click();
  await page.waitForFunction((slug) => {
    const first = document.querySelector(".side-project-wrap");
    return first && first.getAttribute("data-pinned") !== "true";
  }, pinSlug, { timeout: 5000 });
  R.pins = { pinSlug, movedToTop: firstPinnedAfterClick === pinSlug, persistedAfterReload: true, unpinWorks: true };

  // flow 6e · per-session health alert: a working agent that stops heartbeating shows the stale banner, clears on check-in
  const staleSess = await tool("register_session", { agent: "Stale Check Agent", project: "taskflow", note: "running a long migration" });
  const staleId = staleSess.id;
  const rawDb = new DatabaseSync(dataFile);
  rawDb.exec("PRAGMA busy_timeout = 5000");
  rawDb.prepare("UPDATE agent_sessions SET last_seen_at = ? WHERE id = ?").run(new Date(Date.now() - 12 * 60_000).toISOString(), staleId);
  rawDb.close();
  await page.locator(".nav-item", { hasText: "Agents" }).first().click();
  await page.waitForSelector(".health-banner", { timeout: 12000 });
  const healthText = (await page.locator(".health-banner").innerText()).replace(/\s+/g, " ").trim();
  if (!healthText.includes("Stale Check Agent") || !healthText.includes("stopped checking in")) {
    fail(`health banner missing the stale agent: ${healthText}`);
  }
  const staleCount = await page.locator(".health-banner").getAttribute("data-stale-count");
  await tool("heartbeat_session", { sessionId: staleId, status: "working", note: "still working — back online" });
  await page.waitForFunction(() => !document.querySelector(".health-banner"), null, { timeout: 10000 });
  await tool("end_session", { sessionId: staleId, summary: "health check done" });
  R.healthAlert = { bannerShown: true, staleCount: Number(staleCount), clearedAfterHeartbeat: true };

  // flow 6f · Team / swarm: gather sessions into one project, add an agent, prompt one member, add a goal that dispatches the team
  const teamProj = await api("POST", "/api/projects", { name: "Team Flow", slug: "team-flow" });
  if (teamProj.status !== 201) fail(`create team project failed: ${JSON.stringify(teamProj)}`);
  await page.goto(`${base}/app/#/p/team-flow`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".team-card", { timeout: 10000 });
  const teamEmpty = (await page.locator(".team-card").innerText()).replace(/\s+/g, " ");
  if (!teamEmpty.includes("No agents on this team yet")) fail(`empty team state missing: ${teamEmpty.slice(0, 140)}`);
  await page.locator(".team-card .team-head-actions").getByRole("button", { name: /Gather all/i }).click();
  await page.waitForFunction(() => document.querySelectorAll(".team-card .team-member").length >= 3, null, { timeout: 10000 });
  const gatheredCount = await page.locator(".team-card .team-member").count();
  // A new live session started later can be added individually from the Add agents modal.
  const lateSess = await tool("register_session", { agent: "Late Agent" });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll(".team-card .team-head-actions button")].find((x) => x.textContent?.includes("Add agents"));
    return b && !b.disabled && b.textContent?.includes("1");
  }, null, { timeout: 10000 });
  await page.locator(".team-card .team-head-actions").getByRole("button", { name: /Add agents/i }).click();
  await page.waitForSelector(".modal .team-add-row", { timeout: 5000 });
  const lateRow = page.locator(".modal .team-add-row", { hasText: "Late Agent" });
  if ((await lateRow.count()) !== 1) fail("Late Agent missing from Add agents modal");
  await lateRow.getByRole("button", { name: "Add" }).click();
  await page.waitForFunction((n) => document.querySelectorAll(".team-card .team-member").length === n, gatheredCount + 1, { timeout: 8000 });
  const modalStillOpen = await page.locator(".modal").count();
  if (modalStillOpen) await page.locator(".modal").getByRole("button", { name: "Done" }).click().catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll(".modal").length === 0, null, { timeout: 5000 });
  const teamAfterAdd = (await (await api("GET", "/api/projects/team-flow")).body).team;
  if (teamAfterAdd.members.length !== gatheredCount + 1) fail(`team members after add wrong: ${JSON.stringify(teamAfterAdd.summary)}`);
  if (!teamAfterAdd.members.some((m) => m.agent === "Late Agent")) fail("Late Agent was not added to the team");
  // Prompt one specific teammate through the project composer target selector.
  await page.locator(".team-member", { hasText: "Late Agent" }).getByRole("button", { name: "Prompt" }).click();
  await page.waitForFunction(() => (document.querySelector('select[aria-label="Prompt target"]'))?.value?.startsWith("s:"), null, { timeout: 5000 });
  const targetedSessionValue = await page.locator('select[aria-label="Prompt target"]').inputValue();
  const lateId = lateSess.data?.id ?? lateSess.id;
  if (targetedSessionValue !== `s:${lateId}`) fail(`prompt target did not select Late Agent: ${targetedSessionValue} vs ${lateId}`);
  await page.locator(".prompt-card .prompt-input").fill("Targeted hello to Late Agent");
  await page.locator(".prompt-card").getByRole("button", { name: /Send prompt/i }).click();
  await page.waitForFunction(() => document.querySelector(".prompt-card")?.textContent?.includes("Targeted hello to Late Agent"), null, { timeout: 8000 });
  const msgsAfterPrompt = (await (await api("GET", "/api/messages?limit=50")).body).messages;
  const targetedMsg = msgsAfterPrompt.find((m) => m.body === "Targeted hello to Late Agent");
  if (!targetedMsg || targetedMsg.sessionId !== lateId) fail(`targeted prompt not session-scoped: ${JSON.stringify(targetedMsg)}`);
  // Add a goal with Swarm mode: coordinator is assigned and every team member gets a swarm prompt.
  await page.locator('.team-goal-form input[aria-label="New goal title"]').fill("Team goal from UI");
  await page.locator('.team-goal-form textarea[aria-label="New goal details"]').fill("Ship it together with tests");
  await page.locator('.team-goal-form textarea[aria-label="New goal checklist"]').fill("- Checklist task one\n- Checklist task two");
  await page.locator('.team-goal-form select[aria-label="Goal priority"]').selectOption("high");
  await page.locator('.team-goal-form input[aria-label="Goal target date"]').fill("2026-12-31");
  await page.locator(".team-goal-form").getByRole("button", { name: /Add goal & assign team/i }).click();
  await page.waitForSelector(".team-card .team-member.is-coordinator", { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector(".team-card")?.textContent?.includes("Swarm mode"), null, { timeout: 6000 });
  const detailAfterGoal = (await api("GET", "/api/projects/team-flow")).body;
  const teamAfterGoal = detailAfterGoal.team;
  if (!teamAfterGoal.coordinatorSessionId || teamAfterGoal.teamMode !== true) fail(`team state after goal wrong: ${JSON.stringify(teamAfterGoal)}`);
  if (!teamAfterGoal.members.some((m) => m.isCoordinator)) fail("no coordinator member after goal dispatch");
  const uiGoal = detailAfterGoal.goals.find((g) => g.title === "Team goal from UI");
  if (!uiGoal || uiGoal.priority !== "high" || uiGoal.targetDate !== "2026-12-31") {
    fail(`goal priority/target date not saved: ${JSON.stringify(uiGoal)}`);
  }
  const checklistTasks = detailAfterGoal.tasks.filter((t) => t.goalId === uiGoal.id);
  if (checklistTasks.length !== 2 || !checklistTasks.some((t) => t.title === "Checklist task one") || !checklistTasks.some((t) => t.title === "Checklist task two")) {
    fail(`goal checklist tasks missing: ${JSON.stringify(checklistTasks.map((t) => t.title))}`);
  }
  // The checklist tasks are already claimable and the coordinator prompt mentions them.
  const readyTaskIds = detailAfterGoal.team.readyTasks.map((t) => t.id);
  if (!checklistTasks.every((t) => readyTaskIds.includes(t.id))) fail("checklist tasks not in the ready pool");
  const allAfterGoal = (await (await api("GET", "/api/messages?limit=80")).body).messages;
  const swarmPrompts = allAfterGoal.filter((m) => m.source === "swarm" && m.project?.slug === "team-flow");
  if (swarmPrompts.length !== teamAfterGoal.members.length) {
    fail(`expected ${teamAfterGoal.members.length} swarm prompts, got ${swarmPrompts.length}`);
  }
  const coordPrompt = swarmPrompts.find((m) => m.sessionId === teamAfterGoal.coordinatorSessionId);
  if (!coordPrompt || !coordPrompt.body.includes("team coordinator") || !coordPrompt.body.includes("add_task") || !coordPrompt.body.includes("already includes 2 checklist tasks")) {
    fail("coordinator swarm prompt missing instructions");
  }
  const workerPrompt = swarmPrompts.find((m) => m.sessionId !== teamAfterGoal.coordinatorSessionId);
  if (!workerPrompt || !workerPrompt.body.includes("claim_next_task") || !workerPrompt.body.includes("waitSeconds 90")) {
    fail("worker swarm prompt missing claim_next_task instructions");
  }
  // Toggle swarm mode off and back on through the UI button.
  await page.locator(".team-card .team-head-actions").getByRole("button", { name: /Swarm mode: on/i }).click();
  await page.waitForFunction(() => document.querySelector(".team-card .team-head-actions")?.textContent?.includes("Swarm mode: off"), null, { timeout: 6000 });
  await page.locator(".team-card .team-head-actions").getByRole("button", { name: /Swarm mode: off/i }).click();
  await page.waitForFunction(() => document.querySelector(".team-card .team-head-actions")?.textContent?.includes("Swarm mode: on"), null, { timeout: 6000 });
  R.team = {
    gatheredCount,
    totalAfterAdd: teamAfterAdd.members.length,
    targetedPrompt: true,
    goalDispatched: swarmPrompts.length,
    coordinator: teamAfterGoal.coordinatorAgent,
    coordinatorPromptHasInstructions: true,
    workerPromptHasClaim: true,
    swarmToggleWorks: true,
    checklistTasks: checklistTasks.length,
    goalPriority: uiGoal.priority,
    goalTargetDate: uiGoal.targetDate,
  };

  // flow 6g · Honest AI audit (request from UI → agent submit_audit → honest % vs claimed, stale) + sub-agent hierarchy
  const auditProj = await api("POST", "/api/projects", { name: "Audit Flow", slug: "audit-flow" });
  if (auditProj.status !== 201) fail(`create audit project failed: ${JSON.stringify(auditProj)}`);
  const auditPlan = await tool("submit_plan", {
    project: "audit-flow",
    goals: [{ key: "g", title: "Rock solid" }],
    tasks: [
      { title: "Real UI", goal: "g", weight: 1 },
      { title: "Real API", goal: "g", weight: 2 },
    ],
  });
  const [auditT1, auditT2] = auditPlan.tasks.map((t) => t.id);
  await tool("start_task", { project: "audit-flow", taskId: auditT1, owner: "builder" });
  await tool("complete_task", { project: "audit-flow", taskId: auditT1, summary: "UI claimed done", evidence: [{ type: "note", ref: "looks fine" }] });
  await tool("start_task", { project: "audit-flow", taskId: auditT2, owner: "builder" });
  await tool("complete_task", { project: "audit-flow", taskId: auditT2, summary: "API implemented", evidence: [{ type: "note", ref: "tests pass" }] });
  const auditAgent = await tool("register_session", { agent: "Audit Agent", project: "audit-flow", status: "working" });
  const uiParent = await tool("register_session", { agent: "UI Parent", project: "audit-flow", note: "coordinating work" });
  const uiHelper = await tool("link_subagent", { parentSessionId: uiParent.id, agent: "UI Helper", project: "audit-flow", role: "tester", note: "checks the UI" });
  const helperId = uiHelper.child.sessionId;
  await page.goto(`${base}/app/#/p/audit-flow`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".audit-card", { timeout: 10000 });
  const auditBefore = {
    hasAudit: await page.locator(".audit-card").getAttribute("data-has-audit"),
    emptyText: (await page.locator(".audit-empty").innerText()).replace(/\s+/g, " ").slice(0, 120),
    runBtn: await page.locator(".audit-card").getByRole("button", { name: /Run first AI audit/i }).count(),
  };
  if (auditBefore.hasAudit !== "false" || auditBefore.runBtn !== 1) fail(`unexpected initial audit state: ${JSON.stringify(auditBefore)}`);
  await page.locator(".audit-card").getByRole("button", { name: /Run first AI audit/i }).click();
  await page.waitForTimeout(700);
  const auditReqMsgs = (await (await api("GET", "/api/messages?limit=100")).body).messages.filter(
    (m) => m.source === "audit" && m.project?.slug === "audit-flow",
  );
  if (auditReqMsgs.length !== 1 || !auditReqMsgs[0].body.includes("submit_audit") || !auditReqMsgs[0].sessionId) {
    fail(`audit request prompt not queued correctly: ${JSON.stringify(auditReqMsgs.map((m) => m.sessionId))}`);
  }
  const auditSubmit = await tool("submit_audit", {
    project: "audit-flow",
    sessionId: auditAgent.id,
    summary: "Inspected the repo: the UI is only a stub, the API is complete and tested.",
    items: [
      { taskId: auditT1, verdict: "partial", percentDone: 30, findings: "Only a stub — core UI logic and tests are missing.", evidence: ["src/ui/stub.ts"] },
      { taskId: auditT2, verdict: "done", percentDone: 100, findings: "API implemented and tests pass.", evidence: ["npm test"] },
    ],
  });
  if (auditSubmit.auditedPercent !== 76.7 || auditSubmit.claimedPercent !== 100 || auditSubmit.overclaimedCount !== 1) {
    fail(`unexpected audit numbers: ${JSON.stringify({ a: auditSubmit.auditedPercent, c: auditSubmit.claimedPercent, o: auditSubmit.overclaimedCount })}`);
  }
  await page.waitForSelector('.audit-card[data-has-audit="true"]', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector(".audit-card")?.dataset.auditedPercent === "76.7", null, { timeout: 8000 });
  const auditUi = {
    audited: await page.locator(".audit-card").getAttribute("data-audited-percent"),
    fresh: (await page.locator(".audit-status.fresh").innerText()).trim(),
    score: (await page.locator(".audit-score-num").innerText()).replace(/\s+/g, " ").trim(),
    delta: (await page.locator(".audit-delta").innerText()).replace(/\s+/g, " ").trim(),
    overclaimed: (await page.locator(".audit-count.bad").innerText()).replace(/\s+/g, " ").trim(),
    finding: (await page.locator(".audit-item.is-incomplete .audit-finding").innerText()).trim(),
    itemPct: (await page.locator(".audit-item.is-incomplete .audit-item-pct").innerText()).trim(),
  };
  if (!auditUi.fresh.toLowerCase().includes("fresh") || !auditUi.score.includes("76.7") || !auditUi.delta.includes("-23.3") || !auditUi.overclaimed.includes("1") || !auditUi.finding.includes("Only a stub") || auditUi.itemPct !== "30% real") {
    fail(`audit panel UI wrong: ${JSON.stringify(auditUi)}`);
  }
  // Overview rollup shows the honest audit strip.
  await page.goto(`${base}/app/#/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".overview-audit", { timeout: 12000 });
  await page.waitForFunction(() => Number(document.querySelector(".overview-audit")?.getAttribute("data-audit-projects") || 0) >= 1, null, { timeout: 12000 });
  const overviewAudit = {
    projects: Number(await page.locator(".overview-audit").getAttribute("data-audit-projects")),
    text: (await page.locator(".overview-audit").innerText()).replace(/\s+/g, " ").slice(0, 180),
  };
  if (overviewAudit.projects < 1 || !overviewAudit.text.includes("actually done") || !overviewAudit.text.includes("projects audited")) {
    fail(`overview audit strip wrong: ${JSON.stringify(overviewAudit)}`);
  }
  // A task change after the audit makes it stale until re-audited.
  await tool("add_task", { project: "audit-flow", title: "Post-audit task", description: "Added after the audit", weight: 1 });
  await page.goto(`${base}/app/#/p/audit-flow`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('.audit-card[data-stale="true"]', { timeout: 10000 });
  const auditStale = {
    status: (await page.locator(".audit-status.stale").innerText()).trim(),
    note: (await page.locator(".audit-stale-note").innerText()).replace(/\s+/g, " ").trim(),
    runBtn: (await page.locator(".audit-card").getByRole("button", { name: /Run AI audit/i }).innerText()).trim(),
  };
  if (!auditStale.status.toLowerCase().includes("stale") || !auditStale.note.includes("changed or added") || !auditStale.runBtn.includes("Run AI audit")) {
    fail(`stale audit UI wrong: ${JSON.stringify(auditStale)}`);
  }
  // Team panel shows the sub-agent nested under its parent with counts.
  const subMember = page.locator(`.team-member[data-session="${helperId}"]`);
  if ((await subMember.getAttribute("data-subagent")) !== "true") fail("sub-agent member not flagged");
  const subMemberText = (await subMember.innerText()).replace(/\s+/g, " ");
  if (!subMemberText.includes("UI Helper") || !subMemberText.includes("Sub-agent of UI Parent")) {
    fail(`sub-agent team row wrong: ${subMemberText}`);
  }
  const parentMemberText = (await page.locator(`.team-member[data-session="${uiParent.id}"]`).innerText()).replace(/\s+/g, " ");
  if (!parentMemberText.includes("1 sub-agent")) fail(`parent sub-agent count missing: ${parentMemberText}`);
  // Agents page exposes hierarchy and pills too.
  await page.locator(".nav-item", { hasText: "Agents" }).first().click();
  await page.waitForSelector('.session-card[data-subagent="true"]', { timeout: 8000 });
  const subCardText = (await page.locator(`.session-card[data-session="${helperId}"]`).innerText()).replace(/\s+/g, " ");
  const parentCardText = (await page.locator(`.session-card[data-session="${uiParent.id}"]`).innerText()).replace(/\s+/g, " ");
  if (!subCardText.includes("Sub-agent of UI Parent")) fail(`agents sub-agent card missing label: ${subCardText.slice(0, 120)}`);
  if (!parentCardText.includes("1 sub-agent")) fail(`agents parent card missing sub-agent count: ${parentCardText.slice(0, 120)}`);
  R.auditFlow = {
    auditBefore,
    promptQueued: true,
    auditUi,
    overviewAuditProjects: overviewAudit.projects,
    auditStale,
    subagentNestedInTeam: true,
    subagentOnAgentsPage: true,
  };

  // flow 7 · Connect agents page: harness catalog covers every named IDE, searchable, with real snippets
  await page.goto(`${base}/app/#/connect`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".harness-chip", { timeout: 10000 });
  const harnessCount = await page.locator(".harness-chip").count();
  const chipNames = (await page.locator(".harness-chip").allInnerTexts()).join(" | ");
  const requiredHarnesses = [
    "Google Antigravity", "Qoder", "Devin CLI", "Command Code", "Claude Code", "OpenCode", "Kilo Code", "Zed", "Hermes Agent",
    "Cursor", "Windsurf", "Cline", "Roo Code", "Continue", "GitHub Copilot (VS Code)", "Kiro (AWS)", "Trae", "Amp", "Goose (Block)",
    "Crush (Charm)", "Factory Droid", "Warp", "JetBrains Junie", "OpenHands", "Kimi Code CLI", "Mistral Vibe", "iFlow CLI",
    "Grok CLI", "Visual Studio", "JetBrains AI Assistant", "Xcode 26", "Eclipse (GitHub Copilot)", "coding agent (cloud)",
    "Devin (cloud app)", "Claude Desktop", "LM Studio", "Cherry Studio", "LibreChat", "AnythingLLM", "Open WebUI", "Raycast",
  ];
  const missingHarnesses = requiredHarnesses.filter((n) => !chipNames.includes(n));
  if (harnessCount < 50 || missingHarnesses.length > 0) fail(`harness catalog incomplete (${harnessCount}): missing ${missingHarnesses.join(", ")}`);
  await page.locator(".harness-chip", { hasText: "Qoder" }).click();
  await page.waitForFunction(() => document.querySelector(".harness-detail h3")?.textContent === "Qoder", null, { timeout: 5000 });
  const qoderCode = await page.locator(".harness-detail .copy-frame code").first().innerText();
  if (!qoderCode.includes("command-center-agent-mcp")) fail("Qoder snippet missing stdio command");
  await page.locator(".harness-detail .copy-frame code").nth(1).waitFor({ timeout: 3000 });
  // Chat-client entry renders too (not just coding IDEs)
  await page.locator(".harness-search").fill("lm studio");
  await page.waitForFunction(() => document.querySelectorAll(".harness-chip").length === 1, null, { timeout: 5000 });
  await page.locator(".harness-chip", { hasText: "LM Studio" }).click();
  await page.waitForFunction(() => document.querySelector(".harness-detail h3")?.textContent === "LM Studio", null, { timeout: 5000 });
  await page.locator(".harness-search").fill("hermes");
  await page.waitForFunction(() => document.querySelectorAll(".harness-chip").length === 1, null, { timeout: 5000 });
  await page.locator(".harness-chip", { hasText: "Hermes Agent" }).click();
  await page.waitForFunction(() => document.querySelector(".harness-detail")?.textContent?.includes(".hermes/config.yaml"), null, { timeout: 5000 });
  R.harnesses = { count: harnessCount, required: requiredHarnesses.length, qoderSnippet: true, searchFilters: true };

  // The missing-file check is an expected 409; anything else is a real problem.
  const unexpectedConsole = consoleErrors.filter((t) => !/409|Failed to load resource/i.test(t));
  if (pageErrors.length || unexpectedConsole.length) {
    fail(`page errors: ${JSON.stringify({ pageErrors, unexpectedConsole })}`);
  }
  console.log(JSON.stringify({ ok: true, R, pageErrors, consoleErrors }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  engine.kill();
  await sleep(400);
  try {
    rmSync(workDir, { recursive: true, force: true });
  } catch {
    /* Windows may keep the sqlite file locked for a moment */
  }
  if (process.exitCode) console.error(`engine log:\n${engineLog}`);
}
