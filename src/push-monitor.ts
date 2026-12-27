/**
 * Background Web Push monitor.
 *
 * Compares phone-visible workspace state every few seconds and sends a push when something needs
 * the user: new approval request, new rate limit, project reaching 100%, an agent reply or ack on
 * a prompt, or an agent that stopped checking in while marked working/waiting. The first tick with
 * at least one subscription seeds silently, so history is never replayed to a newly subscribed phone.
 */
import { buildPhoneState } from "./phone.ts";
import type { PushPayload, SendResult } from "./push.ts";
import type { SqlStore } from "./store/sql-store.ts";

export interface PushMonitorTarget {
  countForWorkspace(workspaceId: string): number;
  send(payload: PushPayload, workspaceId?: string): Promise<SendResult>;
}

export interface PushMonitorOptions {
  store: SqlStore;
  workspaceId: string;
  push: PushMonitorTarget;
  /** Poll interval in ms (default 4000). */
  intervalMs?: number;
}

export interface PushMonitor {
  /** Run one comparison now (exposed for tests; also what the timer calls). */
  tick(): Promise<void>;
  /** Start the periodic loop; returns a stop function. */
  start(): () => void;
}

export function createPushMonitor({ store, workspaceId, push, intervalMs = 4000 }: PushMonitorOptions): PushMonitor {
  let initialized = false;
  let busy = false;
  let knownDecisions = new Set<string>();
  let knownRate = new Set<string>();
  let knownStatus = new Map<string, string>();
  let knownMsg = new Map<string, string>();
  let knownReplies = new Map<string, number>();
  let knownStale = new Set<string>();

  async function tick(): Promise<void> {
    if (push.countForWorkspace(workspaceId) === 0) {
      // No subscribed device: forget state so the next subscription seeds silently.
      initialized = false;
      return;
    }
    if (busy) return;
    busy = true;
    try {
      const state = await buildPhoneState(store, workspaceId);
      const decisions = new Set(state.pendingDecisions.map((d) => d.id));
      const rate = new Set(state.rateLimited.map((r) => `${r.agent}|${r.projectName ?? ""}|${r.resetAt ?? ""}`));
      const status = new Map(state.projects.map((p) => [p.slug, p.status]));
      const msgs = new Map(state.messages.map((m) => [m.id, m.status]));
      const replies = new Map(state.messages.map((m) => [m.id, m.replies.length]));
      const stale = new Set(
        state.sessions
          .filter((s) => s.isStale && (s.status === "working" || s.status === "waiting"))
          .map((s) => s.id),
      );

      if (!initialized) {
        initialized = true;
        knownDecisions = decisions;
        knownRate = rate;
        knownStatus = status;
        knownMsg = msgs;
        knownReplies = replies;
        knownStale = stale;
        return;
      }

      const jobs: Array<Promise<unknown>> = [];
      const notify = (title: string, body: string, tag?: string) => {
        jobs.push(
          push
            .send({ title, body: body.slice(0, 500), tag, url: "/phone" }, workspaceId)
            .catch(() => undefined),
        );
      };

      for (const d of state.pendingDecisions) {
        if (knownDecisions.has(d.id)) continue;
        const prefix = d.project?.name ? `${d.project.name} — ` : "";
        notify("Agent needs your input", `${prefix}${d.prompt}`, `cc-decision-${d.id}`);
      }
      for (const r of state.rateLimited) {
        const k = `${r.agent}|${r.projectName ?? ""}|${r.resetAt ?? ""}`;
        if (knownRate.has(k)) continue;
        notify(
          "Agent paused by rate limit",
          `${r.agent}${r.projectName ? ` — ${r.projectName}` : ""}: ${r.message || "quota reached. Progress resumes automatically."}`,
          `cc-rate-${k}`,
        );
      }
      for (const p of state.projects) {
        const was = knownStatus.get(p.slug);
        if (p.status === "complete" && was && was !== "complete") {
          notify(
            `${p.name} is 100% complete`,
            "Every task is claimed done. Open the dashboard to verify the evidence.",
            `cc-complete-${p.slug}`,
          );
        }
      }
      for (const m of state.messages) {
        const was = knownMsg.get(m.id);
        if (was === undefined) continue;
        const prevReplies = knownReplies.get(m.id) ?? 0;
        if (m.replies.length > prevReplies) {
          const latest = m.replies[m.replies.length - 1];
          const prefix = m.projectName ? `${m.projectName} — ` : "";
          notify("Agent replied", `${prefix}${latest.body}`, `cc-reply-${m.id}-${m.replies.length}`);
        }
        if (was !== "done" && m.status === "done") {
          const prefix = m.projectName ? `${m.projectName} — ` : "";
          notify("Agent acknowledged your prompt", `${prefix}${m.ackNote || m.body.slice(0, 140)}`, `cc-ack-${m.id}`);
        }
      }
      for (const s of state.sessions) {
        if (!stale.has(s.id) || knownStale.has(s.id)) continue;
        notify(
          "Agent stopped checking in",
          `${s.agent}${s.projectName ? ` · ${s.projectName}` : ""} has not sent a heartbeat for over 5 minutes. Open Command Center to see what it was doing.`,
          `cc-stale-${s.id}`,
        );
      }

      if (jobs.length > 0) await Promise.all(jobs);
      knownDecisions = decisions;
      knownRate = rate;
      knownStatus = status;
      knownMsg = msgs;
      knownReplies = replies;
      knownStale = stale;
    } catch {
      /* transient store error: try again next tick */
    } finally {
      busy = false;
    }
  }

  return {
    tick,
    start() {
      const timer = setInterval(() => void tick(), Math.max(250, intervalMs));
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
