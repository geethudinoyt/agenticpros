#!/usr/bin/env node
/**
 * stdio -> remote MCP bridge.
 *
 * For harnesses that only support local (stdio) MCP servers. Reads newline-delimited
 * JSON-RPC on stdin and forwards each message to the hosted Streamable HTTP endpoint.
 *
 *   CC_URL=http://127.0.0.1:8787 CC_TOKEN=cc_... npm run bridge
 */
import { createInterface } from "node:readline";

const base = (process.env.CC_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const token = (process.env.CC_TOKEN ?? "").trim();
const endpoint = `${base}/mcp`;

if (!token) {
  console.error("command-center bridge: set CC_TOKEN to your workspace token (and optionally CC_URL).");
  process.exit(1);
}

function write(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function errorFor(id: unknown, message: string, code = -32000): void {
  if (id === undefined) return; // notification: no response
  write({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  void (async () => {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const id =
      message && typeof message === "object" && "id" in message
        ? (message as { id?: unknown }).id
        : undefined;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify(message),
      });
      if (res.status === 202) return; // notification accepted
      const body = await res.text();
      if (!body.trim()) {
        if (!res.ok) errorFor(id, `Bridge request failed (${res.status})`);
        return;
      }
      // The server answers with a single-line JSON document; forward it unchanged.
      process.stdout.write(`${body.replace(/\r?\n/g, "")}\n`);
    } catch (err) {
      errorFor(id, `Bridge failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  })();
});

rl.on("close", () => {
  // Let in-flight requests flush naturally.
  process.stdin.pause();
});
