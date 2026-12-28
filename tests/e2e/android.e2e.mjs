/**
 * Android app end-to-end test on a running emulator / USB device (optional).
 *
 * Requirements:
 *   - Android SDK platform-tools (adb) + a booted emulator or device with USB debugging
 *   - The release APK built: (cd android && gradle assembleRelease) or app-debug.apk
 *   - Built engine + web dashboard: npm run build --prefix web && npm run build
 *
 * Run:
 *   ANDROID_SERIAL=emulator-5554 node tests/e2e/android.e2e.mjs
 *   (optional ANDROID_APK=android/app/build/outputs/apk/release/app-release.apk)
 *
 * What it verifies:
 *   installs the APK, pairs through the commandcenter://pair deep link against a throwaway
 *   engine forwarded with `adb reverse`, checks the foreground WatchService, then (with the app
 *   in the background) triggers a permission request, prompt reply, ack, project completion,
 *   stale agent and rate limit — asserting each native notification and its Approve/Deny actions.
 *   Finally it restarts the engine, checks the "Pairing expired" notification, and triggers the
 *   repair flow (pair screen + notification cleared).
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = resolve(import.meta.dirname, "..", "..");
const serial = process.env.ANDROID_SERIAL || "";
if (!serial) {
  console.error("Set ANDROID_SERIAL (for example emulator-5554) to run the Android e2e test.");
  process.exit(2);
}
const sdk = process.env.ANDROID_HOME || join(process.env.LOCALAPPDATA || "", "Android", "Sdk");
const adb = process.env.ADB || join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb");
const apk =
  process.env.ANDROID_APK ||
  [join(root, "android", "app", "build", "outputs", "apk", "release", "app-release.apk"), join(root, "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk")].find(existsSync) ||
  "";
const engineEntry = join(root, "dist", "local.mjs");
const dashDir = join(root, "web", "dist");
const pkg = "dev.agenticpros.commandcenter";
const port = 18920 + Math.floor(Math.random() * 60);
const base = `http://127.0.0.1:${port}`;
const workDir = mkdtempSync(join(tmpdir(), "cc-android-e2e-"));
const dataFile = join(workDir, "e2e.sqlite");
const tokenFile = join(workDir, "token.txt");
const runId = Math.random().toString(36).slice(2, 7).toUpperCase();

if (!existsSync(adb)) fail(`adb not found at ${adb} (set ANDROID_HOME or ADB)`);
if (!apk) fail("No Android APK found - build it first: (cd android && gradle assembleRelease)");
if (!existsSync(engineEntry) || !existsSync(join(dashDir, "index.html"))) {
  fail("dist/local.mjs or web/dist is missing - run `npm run build --prefix web && npm run build` first.");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let engine = null;
let engineLog = "";
let token = "";

function fail(message) {
  console.error(`Android E2E failed: ${message}`);
  if (engineLog) console.error(`engine log:\n${engineLog}`);
  process.exitCode = 1;
  throw new Error(message);
}

function run(args, opts = {}) {
  try {
    return execFileSync(adb, ["-s", serial, ...args], { encoding: "utf8", timeout: opts.timeout ?? 30000, stdio: ["ignore", "pipe", "pipe"] }).toString();
  } catch (e) {
    if (opts.allowFail) return `${e.stdout ?? ""}${e.stderr ?? ""}`;
    throw new Error(`adb ${args.join(" ")} failed: ${e.message}\n${e.stdout ?? ""}\n${e.stderr ?? ""}`);
  }
}
const shell = (cmd, opts) => run(["shell", cmd], opts);
const hasPkg = () => /package:/.test(shell(`pm list packages ${pkg}`));

function startEngine() {
  engine = spawn(process.execPath, [engineEntry], {
    cwd: workDir,
    env: { ...process.env, PORT: String(port), DATA_FILE: dataFile, LOCAL_TOKEN_FILE: tokenFile, HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  engine.stdout.on("data", (d) => (engineLog += d.toString()));
  engine.stderr.on("data", (d) => (engineLog += d.toString()));
}

async function waitEngine() {
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${base}/health`)).ok) return;
    } catch {
      /* not yet */
    }
    await sleep(120);
  }
  fail("throwaway engine did not start");
}

async function pairCode() {
  const r = await fetch(`${base}/api/phone/pair`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
  });
  if (!r.ok) fail(`pair code failed: HTTP ${r.status}`);
  return (await r.json()).code;
}

let rpcId = 0;
async function mcp(name, args = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
  });
  const j = await res.json();
  if (j.error || j.result?.isError) throw new Error(`${name}: ${j.result?.content?.[0]?.text || JSON.stringify(j.error)}`);
  return JSON.parse(j.result.content[0].text);
}

async function rest(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

function notifications() {
  return shell("dumpsys notification --noredact", { timeout: 20000 });
}

async function waitNotification(needle, label, timeoutMs = 20000) {
  const start = Date.now();
  let last = "";
  while (Date.now() - start < timeoutMs) {
    last = notifications();
    if (last.includes(needle)) return Date.now() - start;
    await sleep(700);
  }
  fail(`notification "${label ?? needle}" did not appear within ${timeoutMs}ms\nlast dumpsys snippet:\n${last.split("\n").filter((l) => /commandcenter|android.title|android.text|tag=/.test(l)).slice(-40).join("\n")}`);
}

async function waitService(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (/WatchService/.test(shell("dumpsys activity services dev.agenticpros.commandcenter"))) return;
    await sleep(500);
  }
  fail("WatchService foreground service is not running after pairing");
}

function screenMetrics() {
  const size = shell("wm size");
  const m = /(?:Override|Physical) size: (\d+)x(\d+)/.exec(size) ?? /Physical size: (\d+)x(\d+)/.exec(size);
  const w = m ? Number(m[1]) : 1080;
  const h = m ? Number(m[2]) : 1920;
  const d = Number((/Physical density: (\d+)/.exec(shell("wm density")) ?? [0, 420])[1]);
  return { w, h, density: d / 160 };
}

/** Tap the "Unpair app" button in the phone page's Android card (coordinates in dp from the top-left). */
function tapUnpair() {
  const { w, density } = screenMetrics();
  const x = Math.round(w - 49.5 * density);
  const y = Math.round(237 * density);
  shell(`input tap ${x} ${y}`);
}

try {
  startEngine();
  await waitEngine();
  token = readFileSync(tokenFile, "utf8").trim();

  // 1. install + grant notifications + pair through the custom-scheme deep link
  run(["uninstall", pkg], { allowFail: true });
  run(["install", apk], { timeout: 90000 });
  shell(`pm grant ${pkg} android.permission.POST_NOTIFICATIONS`);
  run(["reverse", `tcp:${port}`, `tcp:${port}`]);
  const code = await pairCode();
  const deepLink = `commandcenter://pair?base=${encodeURIComponent(base)}&code=${code}`;
  shell(`am start -W -S -a android.intent.action.VIEW -d '${deepLink}' ${pkg}`, { timeout: 30000 });
  await waitService();
  let watchSeen = false;
  for (let i = 0; i < 24 && !watchSeen; i += 1) {
    await sleep(500);
    if (notifications().includes("Watching Local workspace")) watchSeen = true;
  }
  if (!watchSeen) fail("foreground watching notification missing");
  const serviceState = shell("dumpsys activity services dev.agenticpros.commandcenter");
  if (!/isForeground=true/.test(serviceState)) fail("WatchService is not in the foreground");

  // 2. seed a project/plan/session
  const suffix = runId;
  await mcp("create_project", { name: `Droid ${suffix}`, brief: "Android notification e2e", slug: `droid-${suffix.toLowerCase()}` });
  const project = `droid-${suffix.toLowerCase()}`;
  const plan = await mcp("submit_plan", {
    project,
    goals: [{ key: "g", title: "Ship Android alerts" }],
    tasks: [{ title: "Verify notifications", goal: "g", weight: 1 }],
  });
  const taskId = plan.tasks[0].id;
  const sess = await mcp("register_session", { agent: `Droid Bot ${suffix}`, project, taskId, note: "wiring alerts" });
  const sessionId = sess.id;
  await sleep(3500); // let the service record the seeded state silently

  // 3. permission request → high-priority notification with Approve / Deny actions
  const promptText = `Allow background checks ${suffix}?`;
  await mcp("request_permission", { project, taskId, prompt: promptText });
  const tDecision = await waitNotification(promptText, "decision");
  const decisionDump = notifications();
  if (!/actions=2/.test(decisionDump)) fail("permission notification has no Approve/Deny actions");

  // 4. move the app to the background: native notifications must still arrive
  shell("input keyevent KEYCODE_HOME");
  await sleep(1500);
  await rest("POST", "/api/messages", { body: `Finish Android verification ${suffix}`, project });
  const inbox = await mcp("get_inbox", { project, sessionId });
  const message = inbox.messages.find((m) => m.body === `Finish Android verification ${suffix}`);
  if (!message) fail(`prompt not found in agent inbox: ${JSON.stringify(inbox)}`);
  await sleep(3600); // service records the new prompt (no alert expected)

  await mcp("reply_message", { messageId: message.id, body: `Build succeeded ${suffix}; verifying signing.` });
  const tReply = await waitNotification(`Build succeeded ${suffix}`, "reply");
  await sleep(3600);
  await mcp("ack_message", { messageId: message.id, note: `Verified and ready ${suffix}` });
  const tAck = await waitNotification(`Verified and ready ${suffix}`, "ack");

  // 5. project completion
  await mcp("start_task", { project, taskId });
  await mcp("complete_task", { project, taskId, summary: "All alerts verified", evidence: [{ type: "note", ref: "android e2e" }] });
  const tComplete = await waitNotification(`${`Droid ${suffix}`} is 100% complete`, "complete");
  await sleep(300);

  // 6. stale working agent (age the session directly in SQLite, then heartbeat to recover)
  const db = new DatabaseSync(dataFile);
  db.exec("PRAGMA busy_timeout = 5000");
  db.prepare("UPDATE agent_sessions SET last_seen_at = ? WHERE id = ?").run(new Date(Date.now() - 12 * 60_000).toISOString(), sessionId);
  db.close();
  const tStale = await waitNotification(`Droid Bot ${suffix}`, "stale agent");
  if (!notifications().includes("Agent stopped checking in")) fail("stale notification title missing");
  await mcp("heartbeat_session", { sessionId, status: "working", note: "back online" });
  await sleep(3600);

  // 7. rate limit
  await mcp("report_rate_limit", { sessionId, retryAfterMinutes: 30, window: "5-hour window", message: `Phone test pause ${suffix}` });
  const tRate = await waitNotification(`Phone test pause ${suffix}`, "rate limit");

  // 8. unpair via app UI: bring the app forward, tap "Unpair app" twice; native pair screen returns
  shell(`am start -n ${pkg}/.MainActivity`);
  await sleep(3000);
  let unpaired = false;
  for (let attempt = 0; attempt < 3 && !unpaired; attempt += 1) {
    tapUnpair();
    await sleep(900);
    tapUnpair();
    await sleep(1400);
    unpaired = !/WatchService/.test(shell("dumpsys activity services dev.agenticpros.commandcenter"));
    if (!unpaired) await sleep(700);
  }
  if (!unpaired) fail("WatchService still running after unpair");
  if (notifications().includes("Watching Local workspace")) fail("watching notification still present after unpair");
  // The app falls back to the native pair screen; the native URL field is not in the WebView, so no "Watching" text remains.
  await sleep(500);

  // 9. pairing-expired flow: pair again, restart the engine (phone tokens live in memory), expect repair notification
  const code2 = await pairCode();
  const deepLink2 = `commandcenter://pair?base=${encodeURIComponent(base)}&code=${code2}`;
  shell(`am start -W -S -a android.intent.action.VIEW -d '${deepLink2}' ${pkg}`);
  await waitService();
  await sleep(2000);
  engine.kill();
  await sleep(700);
  startEngine();
  await waitEngine();
  token = readFileSync(tokenFile, "utf8").trim();
  const tRepair = await waitNotification("Pairing expired", "repair");
  let repairCleared = false;
  for (let i = 0; i < 20 && !repairCleared; i += 1) {
    if (i === 0 || i === 6) shell(`am start -n ${pkg}/.MainActivity -a dev.agenticpros.commandcenter.action.REPAIR`);
    await sleep(500);
    if (!notifications().includes("Pairing expired")) repairCleared = true;
  }
  if (!repairCleared) fail("repair notification was not cleared by the repair screen");

  console.log(
    JSON.stringify(
      {
        ok: true,
        serial,
        apk,
        pairedViaDeepLink: true,
        foregroundService: true,
        alerts: {
          decisionMs: tDecision,
          replyMs: tReply,
          ackMs: tAck,
          completeMs: tComplete,
          staleMs: tStale,
          rateLimitMs: tRate,
          approvalActions: 2,
          repairMs: tRepair,
        },
        backgroundDelivered: true,
        unpairStopsService: true,
        pairingExpiredHandled: true,
      },
      null,
      2,
    ),
  );
} finally {
  try {
    engine?.kill();
  } catch {
    /* ignore */
  }
  try {
    run(["reverse", `--remove`, `tcp:${port}`], { allowFail: true });
  } catch {
    /* ignore */
  }
  await sleep(400);
  try {
    rmSync(workDir, { recursive: true, force: true });
  } catch {
    /* Windows may hold the sqlite file briefly */
  }
}
