import { useEffect, useMemo, useState } from "react";
import { API_BASE } from "../api";
import { HARNESSES, HARNESS_GROUPS, type Harness } from "../harnesses";
import { IconCheck, IconCopy, IconSpark } from "../icons";
import { CopyBlock } from "../ui";
import type { ProjectSummary } from "../types";
import { HandoffPromptPreview } from "./Overview";
import { PageHead } from "./shared";

const DEFAULT_HARNESS = "claude-code";

export const LOOP_STEPS: Array<{ title: string; body: string }> = [
  {
    title: "Read the brief",
    body: "The agent calls get_project first. It sees the brief, goals, tasks, acceptance criteria, pending decisions and nextStep.",
  },
  {
    title: "Submit a plan",
    body: "While the project is planning, the agent calls submit_plan with goals and weighted tasks. The plan locks once work starts; new work is added with add_task.",
  },
  {
    title: "Work and report",
    body: "start_task before working. complete_task only when acceptance criteria are met, with at least one concrete evidence item: commit, test, file or URL.",
  },
  {
    title: "You review and verify",
    body: "Claimed work (lavender) is separate from verified work (green). Check the evidence and press Mark verified, or ask a separate reviewer agent to call verify_task.",
  },
  {
    title: "Ask when blocked",
    body: "request_permission creates a pending decision for you. Only the user can resolve it. wait_for_decision then holds the request open until the user clicks Approve / Deny / Send answer on the dashboard or paired phone (up to 120s), so the agent can continue right away; check_decision reads the answer later if it timed out.",
  },
  {
    title: "Reach you on your phone",
    body: "Pair an Android phone from the dashboard (Pair phone): it opens a private page served by this same local engine, shows goals and progress live, lets you approve requests, and alerts you with sound/vibration when an agent needs you or a project reaches 100%.",
  },
  {
    title: "Coordinate sessions",
    body: "register_session at the start, heartbeat_session while working, report_rate_limit when a quota pauses the agent, end_session at the finish — so the Agents page and every other session know what is running.",
  },
];

export const RULES = [
  "Agents cannot set percentages. Progress is weighted task completion computed by the platform.",
  "A task cannot be completed without a summary and at least one evidence item.",
  "Blocked tasks need a written reason; the dashboard surfaces every blocked task.",
  "Only you can resolve permission requests, decisions and questions.",
  "Verified is a separate state from claimed done — verification needs a human or reviewer agent.",
  "Sessions are visible across projects; rate limits show a pause with reset time and quota window.",
];

export function ConnectView({
  token,
  projects,
  defaultSlug,
  agentPrompt,
  onCopyPrompt,
}: {
  token: string;
  projects: ProjectSummary[];
  defaultSlug?: string;
  agentPrompt: string;
  onCopyPrompt: () => void;
}) {
  const [slug, setSlug] = useState(defaultSlug ?? projects[0]?.project.slug ?? "");
  const [harnessId, setHarnessId] = useState(DEFAULT_HARNESS);
  const [harnessQuery, setHarnessQuery] = useState("");
  const mcpUrl = `${API_BASE}/mcp`;
  const ctx = useMemo(() => ({ token, mcpUrl, apiBase: API_BASE }), [token, mcpUrl]);

  useEffect(() => {
    if (!slug && projects[0]) setSlug(projects[0].project.slug);
  }, [projects, slug]);

  const harness: Harness = HARNESSES.find((h) => h.id === harnessId) ?? HARNESSES[0];
  const filteredHarnesses = useMemo(() => {
    const q = harnessQuery.trim().toLowerCase();
    if (!q) return HARNESSES;
    return HARNESSES.filter((h) =>
      `${h.name} ${h.group} ${h.where} ${h.keywords ?? ""}`.toLowerCase().includes(q),
    );
  }, [harnessQuery]);
  const visibleGroups = HARNESS_GROUPS.filter((g) => filteredHarnesses.some((h) => h.group === g));

  const promptProject = slug || "<project-slug>";
  const prompt =
    `You are working on project "${promptProject}" tracked in Command Center (MCP server "command-center"). ` +
    `At the start of this session call the get_project tool. If the project is in "planning" status, inspect the codebase and call submit_plan with concrete goals and tasks (each with acceptance criteria, a weight from 1 to 5 and a rough estimate). ` +
    `Then follow nextStep exactly: call start_task before working, call complete_task with real evidence (commit, test result, file path) only when acceptance criteria are met, block_task when stuck, and request_permission when you need my approval. ` +
    `Never report percentages yourself.`;

  return (
    <>
      <PageHead
        title="Connect agents"
        sub={`Setup for ${HARNESSES.length} MCP clients — coding agents, IDEs and assistant apps all use the same local MCP (auto-starts the engine + session tracking). Pick your client, paste the snippet, paste the one-paste prompt, done.`}
      />

      <section className="card card-pad handoff-connect">
        <div className="handoff-slim-badge">
          <IconSpark size={15} />
        </div>
        <div className="handoff-slim-text">
          <strong>One-paste setup prompt</strong>
          <span>
            Easiest way to onboard any agent (including future or non-MCP agents): copy this prompt and
            send it as the first message. It explains the platform, registers the MCP server in the
            agent, falls back to plain HTTP calls when MCP is unavailable, creates or picks the project,
            submits a plan and starts working.
          </span>
        </div>
        <div className="handoff-slim-actions">
          <button className="btn btn-primary" onClick={onCopyPrompt}>
            <IconCopy size={14} /> Copy setup prompt
          </button>
        </div>
        <HandoffPromptPreview prompt={agentPrompt} />
      </section>

      <div className="connect-grid">
        <div className="stack">
          <section className="card card-pad">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">
                  <span className="step-n">1</span> Endpoint &amp; token
                </h2>
                <p className="card-sub">
                  Streamable HTTP MCP, stateless. Every request carries your workspace token.
                </p>
              </div>
            </div>
            <div className="stack stack-sm">
              <CopyBlock label="MCP endpoint" value={mcpUrl} />
              <CopyBlock
                label="Authorization header"
                value={`Authorization: Bearer ${token}`}
                hint="Same token as the dashboard — keep it secret"
              />
            </div>
          </section>

          <section className="card card-pad">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">
                  <span className="step-n">2</span> Task prompt
                </h2>
                <p className="card-sub">
                  Paste into the agent chat or into AGENTS.md / CLAUDE.md. It tells the agent to read
                  state before acting.
                </p>
              </div>
              <select
                className="select select-sm"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                aria-label="Project for the task prompt"
              >
                {projects.length === 0 && <option value="">No projects yet</option>}
                {projects.map((p) => (
                  <option key={p.project.slug} value={p.project.slug}>
                    {p.project.name}
                  </option>
                ))}
              </select>
            </div>
            <CopyBlock value={prompt} />
          </section>

          <section className="card card-pad">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">
                  <span className="step-n">3</span> How the loop works
                </h2>
                <p className="card-sub">The MCP server instructions repeat this to the agent on connect.</p>
              </div>
            </div>
            <ol className="loop">
              {LOOP_STEPS.map((s, i) => (
                <li key={s.title}>
                  <span className="loop-n">{i + 1}</span>
                  <div>
                    <strong>{s.title}</strong>
                    <p>{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <section className="card card-pad">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">What the platform enforces</h2>
                <p className="card-sub">Progress is computed, not self-reported.</p>
              </div>
            </div>
            <ul className="rules">
              {RULES.map((r) => (
                <li key={r}>
                  <IconCheck size={14} /> <span>{r}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div className="stack">
          <section className="card card-pad harness-card">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">Register with your agent</h2>
                <p className="card-sub">
                  Pick your harness — {HARNESSES.length} documented. The stdio wrapper is recommended for all of them
                  (auto-starts the local engine, no token needed); remote HTTP is shown where supported.
                </p>
              </div>
            </div>
            <div className="harness-picker">
              <input
                className="input harness-search"
                placeholder="Search agents & IDEs — Antigravity, Qoder, Devin, Command Code, Kilo, Zed, Hermes…"
                value={harnessQuery}
                onChange={(e) => setHarnessQuery(e.target.value)}
                aria-label="Search harnesses"
              />
              <div className="harness-groups" role="group" aria-label="Choose your agent or IDE">
                {visibleGroups.map((group) => (
                  <div className="harness-group" key={group}>
                    <span className="harness-group-label">{group}</span>
                    <div className="harness-chips">
                      {filteredHarnesses
                        .filter((h) => h.group === group)
                        .map((h) => (
                          <button
                            key={h.id}
                            type="button"
                            className={`harness-chip ${harness.id === h.id ? "active" : ""}`}
                            onClick={() => setHarnessId(h.id)}
                            aria-pressed={harness.id === h.id}
                            title={h.where}
                          >
                            {h.name}
                          </button>
                        ))}
                    </div>
                  </div>
                ))}
                {filteredHarnesses.length === 0 && (
                  <p className="harness-empty">
                    No harness matches “{harnessQuery}”. Pick “Any other MCP client (stdio)” and use the stdio command.
                  </p>
                )}
              </div>
            </div>
            <div className="harness-detail">
              <div className="harness-detail-head">
                <h3>{harness.name}</h3>
                <span className="harness-badge">{harness.group}</span>
              </div>
              <p className="harness-how">{harness.how}</p>
              <dl className="harness-facts">
                <div>
                  <dt>Where</dt>
                  <dd>
                    <code>{harness.where}</code>
                  </dd>
                </div>
              </dl>
              <div className="stack stack-sm">
                <CopyBlock
                  label="Stdio wrapper (recommended) — auto-starts the engine, tracks the session"
                  value={harness.code(ctx)}
                />
                {harness.remote && (
                  <CopyBlock
                    label="Remote HTTP endpoint (optional — engine must be running)"
                    value={harness.remote(ctx)}
                  />
                )}
              </div>
              {harness.note && <p className="tab-note">{harness.note}</p>}
              <p className="tab-note">
                Windows tip: if the client cannot launch <code>npx</code> directly, use command <code>cmd</code> with
                args <code>["/c","npx","-y","command-center-agent-mcp"]</code>. Local checkout instead of npm:{" "}
                <code>node /path/to/command-center/dist/mcp.mjs</code>. Docs:{" "}
                <a href={harness.docs} target="_blank" rel="noreferrer noopener" className="link-inline">
                  MCP setup for {harness.name} ↗
                </a>
              </p>
            </div>
          </section>

          <section className="card card-pad">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">Workspace at a glance</h2>
                <p className="card-sub">What agents will see when they connect.</p>
              </div>
            </div>
            <dl className="kv-list">
              <div>
                <dt>Projects</dt>
                <dd>{projects.length}</dd>
              </div>
              <div>
                <dt>Active</dt>
                <dd>{projects.filter((p) => p.project.status === "active").length}</dd>
              </div>
              <div>
                <dt>Waiting for a plan</dt>
                <dd>{projects.filter((p) => p.project.status === "planning").length}</dd>
              </div>
              <div>
                <dt>Endpoint</dt>
                <dd className="dd-mono">{mcpUrl.replace(/^https?:\/\//, "")}</dd>
              </div>
            </dl>
          </section>

          <section className="card card-pad">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">MCP tools exposed</h2>
                <p className="card-sub">33 tools - the same for every harness.</p>
              </div>
            </div>
            <div className="tool-grid">
              {[
                ["list_projects", "All projects + progress"],
                ["create_project", "Create a project + brief"],
                ["get_project", "Brief, goals, tasks, nextStep, sessions + team"],
                ["get_progress", "Compact numbers"],
                ["submit_plan", "Goals + weighted tasks"],
                ["add_task", "Add discovered work"],
                ["start_task", "todo → in progress"],
                ["complete_task", "Claimed done + evidence"],
                ["verify_task", "Reviewer marks verified"],
                ["block_task", "Blocked + reason"],
                ["reopen_task", "Send back to todo"],
                ["post_update", "Note in activity feed"],
                ["request_permission", "Ask the user"],
                ["check_decision", "Read the answer"],
                ["wait_for_decision", "Wait for the user's answer"],
                ["get_inbox", "Read prompts sent from dashboard or phone"],
                ["wait_for_inbox", "Long-poll for the next user prompt"],
                ["reply_message", "Progress note / question in a prompt thread"],
                ["ack_message", "Confirm a prompt was handled"],
                ["register_session", "Announce an agent session"],
                ["heartbeat_session", "Keep session live + status"],
                ["report_rate_limit", "Pause notice + reset time"],
                ["end_session", "Close the session"],
                ["list_sessions", "See what other agents do"],
                ["add_goal", "Add a goal without resetting the plan"],
                ["join_team", "Join this project's agent team"],
                ["team_status", "Roster, coordinator, ready task pool"],
                ["claim_next_task", "Atomically take the next runnable task"],
                ["handoff_task", "Pass a task to a teammate or the pool"],
                ["submit_audit", "Honest AI audit: per-task % + findings"],
                ["get_audit", "Latest audit, gaps and staleness"],
                ["request_audit", "Ask a live agent to audit reality"],
                ["link_subagent", "Track helper agents under your session"],
              ].map(([name, desc]) => (
                <div className="tool-item" key={name}>
                  <code>{name}</code>
                  <span>{desc}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
