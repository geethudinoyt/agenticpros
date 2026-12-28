/**
 * End-to-end phone companion test (optional, needs Chrome/Edge installed):
 *
 *   npm run build --prefix web && npm run build     # builds the dashboard + engine
 *   npm run test:e2e
 *
 * Starts a throwaway local engine (temp data dir + random port), creates a
 * project/plan/session over MCP, opens the built dashboard, pairs a phone from
 * the "Pair phone" dialog, approves a permission request on the phone (the
 * waiting agent's wait_for_decision resolves) and checks the 100% alert.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "..", "..");
const port = 18500 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${port}`;
const workDir = mkdtempSync(join(tmpdir(), "cc-e2e-"));
const dataFile = join(workDir, "e2e.sqlite");
const tokenFile = join(workDir, "token.txt");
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
  env: { ...process.env, PORT: String(port), DATA_FILE: dataFile, LOCAL_TOKEN_FILE: tokenFile, HOST: "0.0.0.0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let engineLog = "";
engine.stdout.on("data", (d) => (engineLog += d.toString()));
engine.stderr.on("data", (d) => (engineLog += d.toString()));

let browser;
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
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  let rpcId = 0;
  async function tool(name, args) {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    }).then((r) => r.json());
    const text = res.result?.content?.[0]?.text ?? "";
    if (res.error || res.result?.isError) throw new Error(`${name}: ${text || JSON.stringify(res.error)}`);
    return JSON.parse(text);
  }

  // 2 · seed work over MCP: one project, one goal, one task, two agent sessions, one rate-limited
  const project = await tool("create_project", { name: "E2E App", brief: "Phone companion end-to-end test." });
  const slug = project.project.slug;
  const plan = await tool("submit_plan", {
    project: slug,
    goals: [{ key: "g", title: "Ship the feature" }],
    tasks: [{ key: "t", title: "Build the feature", goal: "g", weight: 1 }],
  });
  const taskId = plan.tasks[0].id;
  const session = await tool("register_session", { agent: "E2E Agent", project: slug });
  const paused = await tool("register_session", { agent: "Paused Agent", project: slug });
  await tool("report_rate_limit", {
    sessionId: paused.sessionId,
    project: slug,
    window: "5-hour window",
    retryAfterMinutes: 90,
    message: "E2E quota pause",
  });
  void session;

  // local-session: loopback works
  const localStatus = (await fetch(`${base}/api/local-session`)).status;

  // 2b · Add to Home Screen: manifest + icons are served by the engine
  const manifestRes = await fetch(`${base}/phone.webmanifest`);
  const manifest = await manifestRes.json().catch(() => null);
  const iconChecks = {};
  for (const icon of ["/phone-icon-180.png", "/phone-icon-192.png", "/phone-icon-512.png", "/phone-icon-maskable-512.png"]) {
    const ir = await fetch(`${base}${icon}`);
    iconChecks[icon] = `${ir.status} ${ir.headers.get("content-type")}`;
  }
  const phoneHtml = await (await fetch(`${base}/phone`)).text();
  const swRes = await fetch(`${base}/phone-sw.js`);
  const swText = await swRes.text();
  const swOk = swRes.status === 200 && (swRes.headers.get("content-type") || "").includes("javascript") && swText.includes("notificationclick");
  const pwa = {
    manifestStatus: manifestRes.status,
    manifestName: manifest?.name,
    startUrl: manifest?.start_url,
    display: manifest?.display,
    icons: manifest?.icons?.length ?? 0,
    iconChecks,
    htmlLinksManifest: phoneHtml.includes('rel="manifest"'),
    htmlLinksAppleIcon: phoneHtml.includes('rel="apple-touch-icon"'),
    serviceWorker: swOk,
  };
  if (
    manifestRes.status !== 200 ||
    manifest?.start_url !== "/phone" ||
    manifest?.display !== "standalone" ||
    (manifest?.icons?.length ?? 0) < 3 ||
    !pwa.htmlLinksManifest ||
    !pwa.htmlLinksAppleIcon ||
    !swOk ||
    !Object.values(iconChecks).every((v) => v.startsWith("200 image/png"))
  ) {
    fail(`PWA assets broken: ${JSON.stringify(pwa)}`);
  }

  // 3 · browser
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
  const errors = [];
  const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const desktop = await desktopCtx.newPage();
  desktop.on("pageerror", (e) => errors.push(`desktop: ${e}`));
  await desktop.goto(`${base}/app/#/`, { waitUntil: "domcontentloaded" });
  await desktop.waitForSelector(".grid-kpis", { timeout: 15000 });

  // Pair phone from the dashboard modal
  await desktop.getByRole("button", { name: "Pair phone" }).click();
  await desktop.waitForSelector(".pair-code", { timeout: 8000 });
  const code = (await desktop.locator(".pair-code").innerText()).trim();
  if (!/^[A-Z0-9]{6}$/.test(code)) fail(`unexpected pairing code "${code}"`);
  const qr = await desktop.evaluate(() => {
    const img = document.querySelector(".pair-qr img");
    return img ? { present: true, src: img.getAttribute("src") || "" } : { present: false, src: "" };
  });
  if (!qr.present || !qr.src.startsWith("data:image/svg+xml")) fail(`pair QR missing: ${JSON.stringify(qr)}`);
  const urls = await desktop.locator(".modal .copy-frame code").allInnerTexts();
  const lanUrl = urls.find((u) => u.includes("/phone?code="));
  if (!lanUrl) fail("pair dialog did not show a phone link");

  // Open the phone page. Prefer the LAN link; fall back to loopback if the LAN address is unreachable here.
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const phone = await phoneCtx.newPage();
  phone.on("pageerror", (e) => errors.push(`phone: ${e}`));
  const fallbackUrl = `${base}/phone?code=${code}`;
  await phone.goto(lanUrl, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
  if (!(await phone.locator("#main:not(.hidden)").count())) {
    await phone.goto(fallbackUrl, { waitUntil: "domcontentloaded" });
  }
  await phone.waitForSelector("#main:not(.hidden)", { timeout: 12000 });
  await phone.waitForFunction(() => document.querySelectorAll("#content .proj-row").length >= 1, null, { timeout: 12000 });
  const initial = {
    overall: (await phone.locator("#content .overall .num").innerText()).trim(),
    project: (await phone.locator("#content .proj-row").first().innerText()).replace(/\s+/g, " ").trim(),
    hasRateLimitBanner: (await phone.locator("#content .banner").innerText()).includes("Rate limited"),
    hasAgent: (await phone.locator("#content").innerText()).includes("E2E Agent"),
  };
  if (initial.overall !== "0%") fail(`expected 0% before work, got ${initial.overall} (${JSON.stringify(initial)})`);
  if (!initial.hasRateLimitBanner || !initial.hasAgent) fail("phone state missing rate-limit banner or agent");

  // Enable alerts
  await phone.locator("#alertBtn").click();
  await phone.waitForFunction(() => document.querySelector("#alertBtn")?.classList.contains("on"), null, { timeout: 4000 });
  const keepAliveSrc = await phone.locator("#keepAlive").evaluate((el) => (el.getAttribute("src") || "").slice(0, 5));
  const testAlertVisible = await phone.locator("#testAlert").evaluate((el) => !el.classList.contains("hidden"));
  if (!keepAliveSrc.startsWith("blob:") || !testAlertVisible) fail("background keep-alive / test alert button not active");
  await phone.locator("#testAlert").click();
  await phone.waitForFunction(() => document.querySelector("#alertsHere")?.textContent?.includes("Test alert"), null, { timeout: 4000 });
  const phoneKeepAlive = { keepAliveSrc, testAlertVisible, testAlertShown: true };

  // 4 · permission request → phone alert + card → Approve → wait_for_decision resolves
  const prompt = `E2E approval ${Date.now()}: allow the deploy?`;
  const perm = await tool("request_permission", { project: slug, prompt });
  const waiting = tool("wait_for_decision", { decisionId: perm.id, timeoutSeconds: 25 });
  await phone.waitForFunction((text) => document.querySelector("#content")?.textContent?.includes(text), prompt, { timeout: 12000 });
  await phone.waitForFunction((text) => document.querySelector("#alertsHere")?.textContent?.includes(text), "Agent needs your input", { timeout: 6000 });
  const card = phone.locator("#content .card.decision", { hasText: prompt }).first();
  await card.locator('[data-act="approved"]').scrollIntoViewIfNeeded();
  await card.locator('[data-act="approved"]').click();
  const resolved = await waiting;
  if (resolved.status !== "approved") fail(`wait_for_decision returned "${resolved.status}" instead of approved`);
  await phone.waitForFunction(
    (text) => !Array.from(document.querySelectorAll("#content .card.decision")).some((c) => c.textContent.includes(text)),
    prompt,
    { timeout: 10000 },
  );

  // 4b · remote prompt from the phone → agent inbox → ack → phone updates fast (SSE)
  await phone.locator(".quick-chip", { hasText: "Run tests" }).click();
  const quickVal = await phone.locator("#promptText").inputValue();
  if (quickVal !== "Run the tests and report the results as evidence.") fail(`quick chip did not fill prompt: ${quickVal}`);
  await phone.locator("#promptText").fill("E2E phone prompt: add the changelog entry");
  await phone.locator("#promptSend").click();
  await phone.waitForFunction(() => document.querySelector("#promptList")?.textContent?.includes("E2E phone prompt"), null, { timeout: 6000 });
  const promptListPending = (await phone.locator("#promptList").innerText()).replace(/\s+/g, " ").trim();
  if (!/waiting for agent/i.test(promptListPending)) fail(`phone prompt status not pending: ${promptListPending.slice(0, 160)}`);
  const inbox = await tool("wait_for_inbox", { project: slug, timeoutSeconds: 8 });
  if (inbox.count !== 1 || inbox.messages[0].body !== "E2E phone prompt: add the changelog entry") {
    fail(`phone prompt not in agent inbox: ${JSON.stringify(inbox)}`);
  }
  // Structured reply lands in the phone prompt thread before the final ack.
  await tool("reply_message", { messageId: inbox.messages[0].id, body: "Checklist drafted; running the suite now." });
  await phone.waitForFunction(() => document.querySelector("#promptList")?.textContent?.includes("Checklist drafted; running the suite now."), null, { timeout: 6000 });
  const replyShownOnPhone = (await phone.locator("#promptList .msg-reply").count()) >= 1;
  const ackStart = Date.now();
  await tool("ack_message", { messageId: inbox.messages[0].id, note: "changelog updated" });
  await phone.waitForFunction(() => document.querySelector("#promptList")?.textContent?.includes("changelog updated"), null, { timeout: 6000 });
  const ackLatencyMs = Date.now() - ackStart;
  const phonePrompt = {
    sent: true,
    pendingStatusShown: true,
    inboxCount: inbox.count,
    replyShownOnPhone,
    ackLatencyMs,
    ackShownOnPhone: true,
    ackText: (await phone.locator("#promptList").innerText()).replace(/\s+/g, " ").trim().slice(0, 200),
  };
  if (!replyShownOnPhone) fail(`thread reply not shown on phone: ${JSON.stringify(phonePrompt)}`);

  // 4b2 · add a goal for the team from the phone (goal composer → POST /api/phone/goals)
  const goalTitle = "E2E goal from phone";
  // Use a fresh project so checklist tasks don't change the main e2e project's 100% completion check later.
  const goalProjectSlug = "phone-goal-app";
  const mkProject = await fetch(`${base}/api/projects`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "Phone Goal App", slug: goalProjectSlug }),
  });
  if (!mkProject.ok) fail(`could not create phone goal project: HTTP ${mkProject.status}`);
  await phone.waitForFunction((slug) => [...document.querySelectorAll("#goalProject option")].some((o) => o.value === slug), goalProjectSlug, { timeout: 8000 });
  await phone.locator("#goalProject").selectOption(goalProjectSlug);
  await phone.locator("#goalTitle").fill(goalTitle);
  await phone.locator("#goalDesc").fill("Added via the mobile goal composer");
  await phone.locator("#goalChecklist").fill("Phone checklist task one\nPhone checklist task two");
  await phone.locator("#goalPriority").selectOption("high");
  await phone.locator("#goalSend").click();
  await phone.waitForFunction(() => document.querySelector("#goalState")?.textContent?.includes("Goal added"), null, { timeout: 6000 });
  const phoneGoalState = (await phone.locator("#goalState").innerText()).trim();
  const goalProject = await phone.locator("#goalProject").inputValue();
  const detailAfterGoal = await fetch(`${base}/api/projects/${encodeURIComponent(goalProject)}`, {
    headers: { authorization: `Bearer ${token}` },
  }).then((r) => r.json());
  const savedPhoneGoal = detailAfterGoal.goals.find((g) => g.title === goalTitle);
  if (
    !savedPhoneGoal ||
    savedPhoneGoal.source !== "user" ||
    savedPhoneGoal.priority !== "high" ||
    !savedPhoneGoal.description.includes("mobile goal composer") ||
    savedPhoneGoal.taskCount !== 2
  ) {
    fail(`phone goal did not reach the project: ${JSON.stringify(detailAfterGoal.goals)}`);
  }
  if (!phoneGoalState.includes("2 checklist tasks")) fail(`phone goal state missing checklist count: ${phoneGoalState}`);
  const phoneGoalTasks = detailAfterGoal.tasks.filter((t) => t.goalId === savedPhoneGoal.id);
  if (phoneGoalTasks.length !== 2) fail(`phone checklist tasks missing: ${JSON.stringify(phoneGoalTasks.map((t) => t.title))}`);
  // Run an honest AI audit request from the phone.
  await phone.locator("#auditBtn").click();
  await phone.waitForFunction(() => document.querySelector("#auditState")?.textContent?.includes("Honest audit requested"), null, { timeout: 8000 });
  const auditStateText = (await phone.locator("#auditState").innerText()).trim();
  const auditMsgs = (await fetch(`${base}/api/messages?limit=80`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json())).messages.filter(
    (m) => m.source === "audit" && m.project?.slug === goalProjectSlug,
  );
  if (auditMsgs.length !== 1 || !auditMsgs[0].body.includes("submit_audit")) fail(`phone audit prompt missing: ${JSON.stringify(auditMsgs)}`);
  const phoneGoal = {
    added: true,
    project: goalProject,
    state: phoneGoalState,
    source: savedPhoneGoal.source,
    priority: savedPhoneGoal.priority,
    checklistTasks: phoneGoalTasks.length,
    auditState: auditStateText.slice(0, 120),
  };
  // Remove the temporary goal project so the later "project reaches 100%" check covers only the main e2e project.
  const delGoalProject = await fetch(`${base}/api/projects/${goalProjectSlug}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
  });
  if (!delGoalProject.ok) fail(`could not clean up phone goal project: HTTP ${delGoalProject.status}`);

  // 4c · secure context (localhost) system notifications: permission remembered + activation notification
  const nCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await nCtx.grantPermissions(["notifications"], { origin: base });
  await nCtx.addInitScript(() => {
    window.__shown = [];
    try {
      const orig = ServiceWorkerRegistration.prototype.showNotification;
      ServiceWorkerRegistration.prototype.showNotification = function (title, opts) {
        try { window.__shown.push(String(title)); } catch (e) {}
        return orig.call(this, title, opts);
      };
    } catch (e) {}
    // Stub the browser push service (real subscriptions need a live push relay) so the
    // subscribe → persist → test-push flow can be exercised end to end.
    try {
      PushManager.prototype.getSubscription = async function () { return null; };
      PushManager.prototype.subscribe = async function () {
        const endpoint = "https://push.invalid/e2e-subscription";
        const sub = {
          endpoint,
          options: { userVisibleOnly: true },
          toJSON() { return { endpoint, keys: { p256dh: "p256dh-e2e", auth: "auth-e2e" } }; },
          unsubscribe: async () => true,
        };
        return sub;
      };
    } catch (e) {}
  });
  const nPage = await nCtx.newPage();
  nPage.on("pageerror", (e) => errors.push(`notify: ${e}`));
  const pair2 = await fetch(`${base}/api/phone/pair`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
  }).then((r) => r.json());
  await nPage.goto(`${base}/phone?code=${pair2.code}`, { waitUntil: "domcontentloaded" });
  await nPage.waitForSelector("#main:not(.hidden)", { timeout: 10000 });
  await nPage.waitForFunction(() => document.querySelector("#content .proj-row"), null, { timeout: 10000 });
  const notifStateBefore = (await nPage.locator("#notifState").innerText()).trim();
  const sysBtnVisibleWhenGranted = await nPage.locator("#sysNotifBtn").evaluate((el) => !el.classList.contains("hidden"));
  const swReady = await nPage.evaluate(async () => {
    try {
      const reg = await navigator.serviceWorker.ready;
      return Boolean(reg && reg.showNotification);
    } catch {
      return false;
    }
  });
  await nPage.locator("#alertBtn").click();
  await nPage.waitForFunction(() => document.querySelector("#notifState")?.textContent?.includes("System notifications: on"), null, { timeout: 5000 });
  await nPage.waitForFunction(() => (window.__shown || []).some((t) => t.toLowerCase().includes("system notifications are activated")), null, { timeout: 6000 });
  // Web Push subscription is created right after permission is granted, persisted on the engine, and testable.
  await nPage.waitForFunction(() => document.querySelector("#pushState")?.textContent?.includes("Background push: on"), null, { timeout: 8000 });
  const pushStateOn = (await nPage.locator("#pushState").innerText()).trim();
  const pushTestVisible = await nPage.locator("#pushTestBtn").evaluate((el) => !el.classList.contains("hidden"));
  const phoneToken = await nPage.evaluate(() => localStorage.getItem("cc_phone_token"));
  const pushSubsOnEngine = await fetch(`${base}/api/phone/push/key`, { headers: { "x-phone-token": phoneToken } }).then((r) => r.json());
  await nPage.locator("#pushTestBtn").click();
  await nPage.waitForFunction(() => document.querySelector("#pushState")?.textContent?.includes("Test push requested"), null, { timeout: 15000 });
  const pushTestText = (await nPage.locator("#pushState").innerText()).trim();
  const shownNotifications = await nPage.evaluate(() => window.__shown || []);
  const notifStateAfter = (await nPage.locator("#notifState").innerText()).trim();
  const phonePush = { pushStateOn, pushTestVisible, subscriptions: pushSubsOnEngine.subscriptions, pusherReady: Boolean(pushSubsOnEngine.publicKey), pushTestText };
  await nCtx.close();
  const phoneNotify = { notifStateBefore, sysBtnVisibleWhenGranted, swReady, shownNotifications, notifStateAfter, phonePush };
  if (!swReady || sysBtnVisibleWhenGranted || pushSubsOnEngine.subscriptions !== 1 || !pushTestVisible) {
    fail(`secure notification/push flow broken: ${JSON.stringify(phoneNotify)}`);
  }

  // 5 · complete the only task → project 100% → phone alert
  await tool("start_task", { project: slug, taskId });
  await tool("complete_task", { project: slug, taskId, summary: "Done in e2e", evidence: [{ type: "note", ref: "e2e" }] });
  await phone.waitForFunction(() => document.querySelector("#alertsHere")?.textContent?.includes("100% complete"), null, { timeout: 12000 });
  const finalOverall = (await phone.locator("#content .overall .num").innerText()).trim();
  if (finalOverall !== "100%") fail(`expected 100% after completion, got ${finalOverall}`);
  const alertText = (await phone.locator("#alertsHere").innerText()).replace(/\s+/g, " ").trim();

  if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
  console.log(
    JSON.stringify(
      {
        ok: true,
        code,
        lanUrl,
        localSessionLoopback: localStatus,
        phoneKeepAlive,
        phonePrompt,
        phoneGoal,
        phoneNotify,
        phonePush,
        pwa,
        phone: { initial, finalOverall },
        approval: { waitedForUser: true, resolved: resolved.status, cardRemoved: true },
        completionAlert: alertText.slice(0, 160),
        errors,
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close().catch(() => {});
  engine.kill();
  await sleep(300);
  rmSync(workDir, { recursive: true, force: true });
  if (process.exitCode) console.error(`engine log:\n${engineLog}`);
}
