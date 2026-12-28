import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  addGoal,
  authenticateToken,
  createWorkspace,
  listAgentMessages,
  OpsError,
  pruneOldData,
  requestAudit,
  resolveDecision,
  sendAgentPrompt,
} from "./core/ops.ts";
import { verifyEvidence } from "./core/verify.ts";
import { createApp } from "./http/app.ts";
import { localHomeHtml } from "./local-page.ts";
import {
  buildPhoneState,
  claimPairCode,
  createPairCode,
  phoneDeviceFromToken,
  type PhoneDevice,
} from "./phone.ts";
import { createPushMonitor } from "./push-monitor.ts";
import { PushService } from "./push.ts";
import { SqlStore } from "./store/sql-store.ts";
import { SqliteDriver } from "./store/sqlite-driver.ts";

const port = Number(process.env.PORT ?? 8787);
const hostname = process.env.HOST ?? "0.0.0.0";
const dataFile = resolve(process.env.DATA_FILE ?? "./data/command-center.sqlite");
mkdirSync(dirname(dataFile), { recursive: true });

const driver = new SqliteDriver(dataFile);
const store = new SqlStore(driver);
await store.migrate();

// One stable local workspace so the dashboard can connect with zero setup.
const tokenFile = resolve(process.env.LOCAL_TOKEN_FILE ?? "./data/local-token.txt");
let localToken = "";
let localWorkspaceName = "";
let localWorkspaceId = "";
if (existsSync(tokenFile)) {
  const saved = readFileSync(tokenFile, "utf8").trim();
  if (saved) {
    const auth = await authenticateToken(store, saved);
    const ws = auth ? await store.getWorkspaceById(auth.workspaceId) : null;
    if (ws) {
      localToken = saved;
      localWorkspaceName = ws.name;
      localWorkspaceId = auth!.workspaceId;
    }
  }
}
if (!localToken) {
  const created = await createWorkspace(store, "Local workspace");
  localToken = created.token;
  localWorkspaceName = created.name;
  localWorkspaceId = created.workspaceId;
  mkdirSync(dirname(tokenFile), { recursive: true });
  writeFileSync(tokenFile, `${localToken}\n`, "utf8");
}

// Web Push (VAPID): optional closed-browser notifications for the paired phone over HTTPS.
// Keys and subscriptions live in JSON files beside the engine database; nothing leaves this machine
// except encrypted push payloads sent to the phone's browser push relay.
const pushService = new PushService(dirname(dataFile));
try {
  pushService.init();
} catch (err) {
  console.log(`  Push disabled: ${err instanceof Error ? err.message : String(err)}`);
}

const bootstrapSecret = process.env.BOOTSTRAP_SECRET ?? "dev-bootstrap-secret";
const allowedOrigins = (process.env.DASHBOARD_ORIGIN ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const apiApp = createApp({
  store,
  bootstrapSecret,
  localSession: {
    token: localToken,
    allowedOrigins,
    allowVercel: process.env.ALLOW_VERCEL_APP !== "0",
    pid: process.pid,
  },
  verifyEvidence,
});

// Retention: keep the SQLite file small. Configurable via env.
const prune = await pruneOldData(store, {
  eventsDays: Number(process.env.CC_EVENTS_RETENTION_DAYS ?? 90),
  snapshotsDays: Number(process.env.CC_SNAPSHOTS_RETENTION_DAYS ?? 180),
  sessionsDays: Number(process.env.CC_SESSIONS_RETENTION_DAYS ?? 30),
});
const prunedTotal = prune.removed.events + prune.removed.snapshots + prune.removed.sessions;
if (prunedTotal > 0) {
  console.log(
    `  Retention: removed ${prune.removed.events} old events, ${prune.removed.snapshots} old snapshots, ${prune.removed.sessions} old sessions`,
  );
}

function isTailscaleAddress(address: string, name: string): boolean {
  if (/tailscale/i.test(name)) return true;
  const parts = address.split(".").map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function lanIps(): string[] {
  const out: string[] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const e of entries ?? []) {
      if (e.family === "IPv4" && !e.internal && !isTailscaleAddress(e.address, name)) out.push(e.address);
    }
  }
  return out;
}

/** Tailscale (100.64.0.0/10) addresses let a paired phone reach the engine from anywhere the VPN is on. */
function tailscaleIps(): string[] {
  const out: string[] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const e of entries ?? []) {
      if (e.family === "IPv4" && !e.internal && isTailscaleAddress(e.address, name)) out.push(e.address);
    }
  }
  return out;
}

const apiUrl = `http://127.0.0.1:${port}`;
// Assets ship next to the entrypoint: src/local.ts → ../web/dist, dist/local.mjs → ../web/dist.
// Resolving from the module (not cwd) lets the installed CLI run from any directory.
const moduleDir = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(moduleDir, "../web/dist");
const publicDir = resolve(moduleDir, "../web/public");
const hasDist = existsSync(resolve(distDir, "index.html"));
const hostedUrl = (process.env.DASHBOARD_URL ?? "").trim();
const localDashboardUrl = hasDist ? `${apiUrl}/app/` : hostedUrl || "http://127.0.0.1:5173/";

const root = new Hono();

// Branded landing page + optional built dashboard
root.get("/", (c) =>
  c.html(
    localHomeHtml({
      workspaceName: localWorkspaceName,
      apiUrl,
      mcpUrl: `${apiUrl}/mcp`,
      dashboardUrl: localDashboardUrl,
      hostedUrl: hasDist ? hostedUrl : "",
      dataFile,
    }),
  ),
);
if (hasDist) {
  root.get("/app", (c) => c.redirect("/app/"));
  root.use(
    "/app/*",
    serveStatic({
      root: distDir,
      rewriteRequestPath: (p) => p.replace(/^\/app/, "") || "/",
    }),
  );
  root.get("/app/*", serveStatic({ path: resolve(distDir, "index.html") }));
}

// --------------------------- phone companion --------------------------------
// Pair once from the dashboard (Pair phone). The phone talks only to this engine.

// The hosted/Vite dashboard calls /api/phone/pair from another origin; the phone page is same-origin.
root.use(
  "/api/phone/*",
  cors({
    origin: "*",
    allowHeaders: ["Authorization", "Content-Type", "x-phone-token"],
    allowMethods: ["GET", "POST", "OPTIONS"],
    maxAge: 86400,
  }),
);

const phonePagePath = () =>
  existsSync(resolve(distDir, "phone.html"))
    ? resolve(distDir, "phone.html")
    : resolve(publicDir, "phone.html");
root.get("/phone", (c) => c.html(readFileSync(phonePagePath(), "utf8")));
root.get("/phone/", (c) => c.html(readFileSync(phonePagePath(), "utf8")));

// Add to Home Screen: manifest + icons ship in web/public (dev) and web/dist (built / npm package).
function phoneAsset(name: string): string | null {
  for (const dir of [distDir, publicDir]) {
    const file = resolve(dir, name);
    if (existsSync(file)) return file;
  }
  return null;
}
root.get("/phone.webmanifest", (c) => {
  const file = phoneAsset("phone.webmanifest");
  if (!file) return c.json({ error: "Not found" }, 404);
  c.header("content-type", "application/manifest+json; charset=utf-8");
  c.header("cache-control", "public, max-age=300");
  return c.body(readFileSync(file, "utf8"));
});
root.get("/phone-sw.js", (c) => {
  const file = phoneAsset("phone-sw.js");
  if (!file) return c.json({ error: "Not found" }, 404);
  c.header("content-type", "application/javascript; charset=utf-8");
  c.header("cache-control", "no-cache");
  c.header("service-worker-allowed", "/");
  return c.body(readFileSync(file, "utf8"));
});
const PHONE_ICONS: Array<[string, string]> = [
  ["/phone-icon-180.png", "phone-icon-180.png"],
  ["/phone-icon-192.png", "phone-icon-192.png"],
  ["/phone-icon-512.png", "phone-icon-512.png"],
  ["/phone-icon-maskable-512.png", "phone-icon-maskable-512.png"],
];
for (const [route, file] of PHONE_ICONS) {
  root.get(route, (c) => {
    const path = phoneAsset(file);
    if (!path) return c.json({ error: "Not found" }, 404);
    const bytes = new Uint8Array(readFileSync(path));
    return c.body(bytes, 200, {
      "content-type": "image/png",
      "cache-control": "public, max-age=86400",
    });
  });
}

function phoneAuth(c: { req: { header: (name: string) => string | undefined } }): PhoneDevice | null {
  return phoneDeviceFromToken(c.req.header("x-phone-token") ?? c.req.header("authorization"));
}

root.post("/api/phone/pair", async (c) => {
  const header = c.req.header("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  const auth = await authenticateToken(store, m?.[1]);
  if (!auth) return c.json({ error: "Unauthorized: workspace token required." }, 401);
  const pair = createPairCode(auth.workspaceId);
  const ips = lanIps();
  const tailscale = tailscaleIps();
  // PUBLIC_URL = HTTPS tunnel / reverse proxy origin (cloudflared, ngrok, Tailscale Funnel…) — works away from home.
  const publicUrl = (process.env.PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  const lanUrls = (ips.length ? ips : ["127.0.0.1"]).map(
    (ip) => `http://${ip}:${port}/phone?code=${pair.code}`,
  );
  const tailscaleUrls = tailscale.map((ip) => `http://${ip}:${port}/phone?code=${pair.code}`);
  const publicUrls = publicUrl ? [`${publicUrl}/phone?code=${pair.code}`] : [];
  // Best link first: public HTTPS (anywhere + system notifications) → Tailscale (anywhere) → same Wi-Fi.
  const urls = [...publicUrls, ...tailscaleUrls, ...lanUrls];
  c.header("cache-control", "no-store");
  return c.json({
    code: pair.code,
    expiresAt: pair.expiresAt,
    urls,
    lanUrls,
    tailscaleUrls,
    publicUrls,
    publicUrl,
    port,
    ips,
    tailscaleIps: tailscale,
  });
});

root.post("/api/phone/claim", async (c) => {
  let body: { code?: string; name?: string } = {};
  try {
    body = (await c.req.json()) as { code?: string; name?: string };
  } catch {
    /* handled below */
  }
  const device = claimPairCode(String(body?.code ?? ""), body?.name);
  if (!device) {
    return c.json(
      { error: "Invalid or expired pairing code. Create a new code from the dashboard." },
      404,
    );
  }
  c.header("cache-control", "no-store");
  return c.json({ token: device.token, name: device.name });
});

root.get("/api/phone/state", async (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  c.header("cache-control", "no-store");
  return c.json(await buildPhoneState(store, device.workspaceId));
});

// Remote control from the phone: list + send prompts for agents, and a fast SSE revision stream.
root.get("/api/phone/messages", async (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  c.header("cache-control", "no-store");
  return c.json({ messages: await listAgentMessages(store, device.workspaceId, 30) });
});

root.post("/api/phone/messages", async (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  let body: { body?: string; project?: string | null; sessionId?: string | null } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    /* handled below */
  }
  try {
    const message = await sendAgentPrompt(store, device.workspaceId, {
      body: String(body?.body ?? ""),
      project: body?.project ?? null,
      sessionId: body?.sessionId ?? null,
      source: "phone",
    });
    c.header("cache-control", "no-store");
    return c.json({ message }, 201);
  } catch (err) {
    if (err instanceof OpsError) return c.json({ error: err.message }, err.status as 400);
    throw err;
  }
});

// Remote goal composer from the phone: adds a goal and (by default) dispatches the project's team.
root.post("/api/phone/goals", async (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  let body: {
    project?: string;
    title?: string;
    description?: string;
    priority?: string;
    targetDate?: string;
    checklist?: string[];
    swarm?: boolean;
    coordinatorSessionId?: string | null;
  } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    /* handled below */
  }
  if (!String(body?.project ?? "").trim()) return c.json({ error: "Pick a project for the goal." }, 400);
  try {
    const result = await addGoal(store, device.workspaceId, String(body.project), {
      title: String(body?.title ?? ""),
      description: String(body?.description ?? ""),
      priority: body?.priority,
      targetDate: body?.targetDate,
      checklist: Array.isArray(body?.checklist) ? body.checklist : [],
      swarm: body?.swarm !== false,
      coordinatorSessionId: body?.coordinatorSessionId ?? null,
      actor: "user",
    });
    c.header("cache-control", "no-store");
    return c.json(result, 201);
  } catch (err) {
    if (err instanceof OpsError) return c.json({ error: err.message }, err.status as 400);
    throw err;
  }
});

// Ask a live agent (chosen by the engine) to run an honest AI audit of a project from the phone.
root.post("/api/phone/audit", async (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  let body: { project?: string; sessionId?: string | null } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    /* handled below */
  }
  if (!String(body?.project ?? "").trim()) return c.json({ error: "Pick a project to audit." }, 400);
  try {
    const result = await requestAudit(store, device.workspaceId, String(body.project), {
      sessionId: body?.sessionId ?? null,
      requestedBy: "user",
    });
    c.header("cache-control", "no-store");
    return c.json(result, 201);
  } catch (err) {
    if (err instanceof OpsError) return c.json({ error: err.message }, err.status as 400);
    throw err;
  }
});

root.get("/api/phone/stream", (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  const workspaceId = device.workspaceId;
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
      await stream.sleep(600);
    }
  });
});

// Web Push: VAPID public key + subscription management + a test push (phone-token authenticated).
root.get("/api/phone/push/key", (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  c.header("cache-control", "no-store");
  return c.json({ publicKey: pushService.publicKey, subscriptions: pushService.countForWorkspace(device.workspaceId) });
});

root.post("/api/phone/push/subscribe", async (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  let body: unknown = null;
  try {
    body = await c.req.json();
  } catch {
    /* handled below */
  }
  try {
    pushService.addSubscription(device.workspaceId, body);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Invalid subscription." }, 400);
  }
  c.header("cache-control", "no-store");
  return c.json({ ok: true, subscriptions: pushService.countForWorkspace(device.workspaceId) }, 201);
});

root.post("/api/phone/push/unsubscribe", async (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  let body: { endpoint?: string } = {};
  try {
    body = (await c.req.json()) as { endpoint?: string };
  } catch {
    /* handled below */
  }
  if (body?.endpoint) pushService.removeSubscription(body.endpoint);
  return c.json({ ok: true, subscriptions: pushService.countForWorkspace(device.workspaceId) });
});

root.post("/api/phone/push/test", async (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  const result = await pushService.send(
    {
      title: "Command Center push is working",
      body: "Background push notifications are enabled — alerts can reach this phone even when the tab is closed.",
      tag: "cc-push-test",
    },
    device.workspaceId,
  );
  c.header("cache-control", "no-store");
  return c.json({ ...result, subscriptions: pushService.countForWorkspace(device.workspaceId) });
});

root.post("/api/phone/decisions/:id/resolve", async (c) => {
  const device = phoneAuth(c);
  if (!device) return c.json({ error: "Phone is not paired with this engine." }, 401);
  let body: { status?: string; response?: string } = {};
  try {
    body = (await c.req.json()) as { status?: string; response?: string };
  } catch {
    /* handled below */
  }
  const allowed = ["approved", "denied", "answered"] as const;
  if (!allowed.includes(body.status as (typeof allowed)[number])) {
    return c.json({ error: "status must be approved, denied or answered." }, 400);
  }
  try {
    const decision = await resolveDecision(store, device.workspaceId, c.req.param("id"), {
      status: body.status as (typeof allowed)[number],
      response: body.response ?? "",
    });
    return c.json({ decision });
  } catch (err) {
    if (err instanceof OpsError) return c.json({ error: err.message }, err.status as 400);
    throw err;
  }
});

// API + MCP app for everything else
root.route("/", apiApp);

const pushMonitor = createPushMonitor({ store, workspaceId: localWorkspaceId, push: pushService });
const stopPushMonitor = pushMonitor.start();

serve({ fetch: root.fetch, port, hostname }, (info) => {
  const ips = lanIps();
  console.log("");
  console.log("  Command Center — local engine");
  console.log(`  Local home:   http://127.0.0.1:${info.port}/`);
  if (hasDist) console.log(`  Dashboard:    http://127.0.0.1:${info.port}/app/`);
  if (hostedUrl) console.log(`  Hosted UI:    ${hostedUrl}`);
  console.log(`  API + MCP:    http://127.0.0.1:${info.port}  (MCP: /mcp)`);
  if (ips.length > 0) {
    console.log(`  Phone page:   http://${ips[0]}:${info.port}/phone  (pair from dashboard → Pair phone)`);
  }
  console.log(`  Workspace:    ${localWorkspaceName}`);
  console.log(`  Data:         ${dataFile}`);
  console.log(`  Token file:   ${tokenFile}  (the dashboard connects automatically)`);
  console.log(
    `  Web Push:     ${pushService.publicKey ? "ready (VAPID keys local; HTTPS phone page can subscribe)" : "disabled"}`,
  );
  if (!process.env.BOOTSTRAP_SECRET) {
    console.log(`  Dev bootstrap secret: ${bootstrapSecret}`);
  }
  console.log("");
});

function shutdown() {
  try {
    stopPushMonitor();
    driver.close();
  } finally {
    process.exit(0);
  }
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
