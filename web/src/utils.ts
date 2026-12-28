function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "—";
  const s = Math.floor(Math.max(0, Date.now() - t) / 1000);
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function formatPct(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function formatShortDate(input: string | number | Date): string {
  const d = new Date(input);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return `${date}, ${time}`;
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function downloadCsv(
  filename: string,
  header: string[],
  rows: Array<Array<string | number>>,
): void {
  const esc = (v: string | number) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const csv = [header, ...rows].map((r) => r.map(esc).join(",")).join("\r\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const EVENT_LABEL: Record<string, string> = {
  project_created: "Project created",
  project_updated: "Project updated",
  plan_submitted: "Plan submitted",
  task_added: "Task added",
  task_started: "Started",
  task_completed: "Completed",
  task_verified: "Verified",
  task_blocked: "Blocked",
  task_reopened: "Reopened",
  task_cancelled: "Cancelled",
  update: "Update",
  decision_requested: "Asked you",
  decision_resolved: "You answered",
  rate_limit: "Rate limited",
  user_prompt: "Prompt sent",
  user_prompt_reply: "Agent replied",
  user_prompt_ack: "Prompt acknowledged",
  goal_added: "Goal added",
  team_joined: "Team joined",
  team_gathered: "Team gathered",
  team_removed: "Team updated",
  team_updated: "Team updated",
  team_dispatched: "Team dispatched",
  task_handed_off: "Task handed off",
  task_released: "Task released",
  goal_checklist_added: "Checklist added",
  subagent_registered: "Sub-agent registered",
  subagent_linked: "Sub-agent linked",
  audit_requested: "Audit requested",
  audit_submitted: "AI audit",
};

export type Tone = "green" | "accent" | "amber" | "blue" | "muted";

export function eventTone(type: string): Tone {
  if (
    type === "task_verified" ||
    type === "decision_resolved" ||
    type === "user_prompt_ack" ||
    type === "team_dispatched" ||
    type === "audit_submitted" ||
    type === "subagent_registered"
  )
    return "green";
  if (type === "task_blocked" || type === "decision_requested" || type === "rate_limit" || type === "audit_requested") return "amber";
  if (
    type === "task_completed" ||
    type === "plan_submitted" ||
    type === "user_prompt" ||
    type === "user_prompt_reply" ||
    type === "goal_added" ||
    type === "goal_checklist_added" ||
    type === "team_joined" ||
    type === "team_gathered" ||
    type === "subagent_linked"
  )
    return "accent";
  if (type === "task_started" || type === "task_handed_off") return "blue";
  return "muted";
}

/** Copy text with a graceful fallback for browsers that block the async clipboard. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to execCommand */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export const SESSION_STATUS_LABEL: Record<string, string> = {
  working: "Working",
  idle: "Connected",
  waiting: "Waiting",
  rate_limited: "Rate limited",
  stopped: "Ended",
};

export function formatDuration(ms: number): string {
  if (ms <= 0) return "now";
  const totalMin = Math.ceil(ms / 60_000);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h < 24) return m ? `${h}h ${m}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

/** Human text for a rate limit reset timestamp, relative to now. */
export function resetTimeText(iso: string | null, now = Date.now()): string {
  if (!iso) return "when the limit renews";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "when the limit renews";
  const remaining = t - now;
  if (remaining <= 0) return "window reset — waiting for the agent to resume";
  const d = new Date(t);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const label = sameDay
    ? `at ${time}`
    : `on ${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
  return `${label} (in ${formatDuration(remaining)})`;
}

/** Short remaining time until an ISO timestamp, e.g. "2h 18m" or "reset". */
export function remainingCompact(iso: string | null, now = Date.now()): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "—";
  const ms = t - now;
  if (ms <= 0) return "reset";
  return formatDuration(ms);
}

/** Compact elapsed time since an ISO timestamp, e.g. "12m", "2h 5m". */
export function sinceCompact(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "—";
  const ms = now - t;
  if (ms < 45_000) return "now";
  return formatDuration(ms);
}

export {
  timeAgo,
  formatPct,
  formatShortDate,
  formatDateTime,
  formatClock,
  downloadCsv,
  copyText,
};
