import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

/**
 * Integration test for the installable stdio MCP (dist/mcp.mjs): auto-starts a
 * local engine on a random port, registers a session from initialize.clientInfo,
 * tracks task context, pauses on report_rate_limit, and cleans up on disconnect.
 * Skipped when dist/mcp.mjs has not been built yet.
 */
test("command-center-agent-mcp auto-starts engine, registers a session and tracks work", async () => {
  const wrapper = join(process.cwd(), "dist", "mcp.mjs");
  if (!existsSync(wrapper)) {
    console.log("dist/mcp.mjs not built — run `npm run build` before tests (skipping wrapper test)");
    return;
  }
  const home = mkdtempSync(join(tmpdir(), "cc-wrap-"));
  const port = 18100 + Math.floor(Math.random() * 700);
  const url = `http://127.0.0.1:${port}`;
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [wrapper], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      CC_URL: url,
      COMMAND_CENTER_HOME: home,
      CC_HEARTBEAT_MS: "400",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let enginePid = 0;
  try {
    let buf = "";
    const pending = new Map<number, (m: any) => void>();
    let nextId = 1;
    child.stdout.on("data", (d) => {
      buf += String(d);
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)!(msg);
          pending.delete(msg.id);
        }
      }
    });
    const request = (method: string, params: unknown) =>
      new Promise<any>((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 20000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await request("tools/call", { name, arguments: args });
      assert.ok(!res.error, JSON.stringify(res.error));
      return {
        isError: !!res.result?.isError,
        data: res.result?.isError ? null : JSON.parse(res.result.content[0].text),
      };
    };

    const init = await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-code", version: "2.1.4" },
    });
    assert.equal(init.result.serverInfo.name, "command-center");

    const tokenFile = join(home, "local-token.txt");
    let token = "";
    for (let i = 0; i < 80 && !token; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
      if (existsSync(tokenFile)) token = readFileSync(tokenFile, "utf8").trim();
    }
    assert.ok(token, "wrapper did not auto-start a local engine");

    const local = (await (await fetch(`${url}/api/local-session`)).json()) as { pid?: number };
    enginePid = local.pid ?? 0;
    const api = async (path: string) =>
      (await fetch(`${url}${path}`, { headers: { authorization: `Bearer ${token}` } })).json() as Promise<any>;

    let sessions = (await api("/api/sessions")).sessions;
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].agent, "Claude Code (claude-code 2.1.4)");
    assert.equal(sessions[0].status, "working");

    const created = await call("create_project", { name: "Wrap App", brief: "wrapper test" });
    assert.equal(created.isError, false);
    const plan = await call("submit_plan", {
      project: "wrap-app",
      goals: [{ key: "g", title: "Goal" }],
      tasks: [
        { title: "Task one", goal: "g" },
        { title: "Task two", goal: "g" },
      ],
    });
    assert.equal(plan.isError, false);
    const t1 = plan.data.tasks[0].id;

    await call("start_task", { project: "wrap-app", taskId: t1 });
    sessions = (await api("/api/sessions")).sessions;
    assert.equal(sessions[0].project?.slug, "wrap-app");
    assert.equal(sessions[0].taskId, t1);

    const paused = await call("report_rate_limit", {
      project: "wrap-app",
      retryAfterMinutes: 30,
      window: "5-hour window",
      message: "test pause",
    });
    assert.equal(paused.isError, false);
    sessions = (await api("/api/sessions")).sessions;
    assert.equal(sessions[0].status, "rate_limited");
    assert.equal(sessions[0].rateLimitWindow, "5-hour window");

    child.stdin.end();
    let remaining = sessions.length;
    for (let i = 0; i < 40 && remaining > 0; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
      remaining = (await api("/api/sessions")).sessions.length;
    }
    assert.equal(remaining, 0, "session was not ended when stdin closed");
  } finally {
    if (enginePid) {
      try {
        process.kill(enginePid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 300));
    try {
      rmSync(home, { recursive: true, force: true });
    } catch {
      /* Windows file locks may linger briefly */
    }
  }
});
