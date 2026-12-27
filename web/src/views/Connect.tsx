import { useEffect, useState } from "react";
import { API_BASE } from "../api";
import { IconCheck, IconCopy, IconSpark } from "../icons";
import { CopyBlock } from "../ui";
import type { ProjectSummary } from "../types";
import { HandoffPromptPreview } from "./Overview";
import { PageHead } from "./shared";

export type HarnessTab = "auto" | "claude" | "opencode" | "http";

export const TABS: Array<{ key: HarnessTab; label: string }> = [
  { key: "auto", label: "Auto install (stdio)" },
  { key: "claude", label: "Claude Code · remote" },
  { key: "opencode", label: "OpenCode · remote" },
  { key: "http", label: "Any remote MCP" },
];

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
  const [tab, setTab] = useState<HarnessTab>("auto");
  const mcpUrl = `${API_BASE}/mcp`;

  useEffect(() => {
    if (!slug && projects[0]) setSlug(projects[0].project.slug);
  }, [projects, slug]);

  const promptProject = slug || "<project-slug>";
  const prompt =
    `You are working on project "${promptProject}" tracked in Command Center (MCP server "command-center"). ` +
    `At the start of this session call the get_project tool. If the project is in "planning" status, inspect the codebase and call submit_plan with concrete goals and tasks (each with acceptance criteria, a weight from 1 to 5 and a rough estimate). ` +
    `Then follow nextStep exactly: call start_task before working, call complete_task with real evidence (commit, test result, file path) only when acceptance criteria are met, block_task when stuck, and request_permission when you need my approval. ` +
    `Never report percentages yourself.`;

  const opencodeConfig = JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      mcp: {
        "command-center": {
          type: "remote",
          url: mcpUrl,
          headers: { Authorization: `Bearer ${token}` },
          enabled: true,
        },
      },
    },
    null,
    2,
  );
  const httpConfig = JSON.stringify(
    {
      mcpServers: {
        "command-center": {
          type: "http",
          url: mcpUrl,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
  const claudeCommand = `claude mcp add --transport http command-center ${mcpUrl} \\\n  --header "Authorization: Bearer ${token}"`;
  const localMcpConfig = JSON.stringify(
    {
      mcp: {
        "command-center": {
          type: "local",
          command: ["npx", "-y", "command-center-agent-mcp"],
          enabled: true,
        },
      },
    },
    null,
    2,
  );
  const autoSnippet = [
    "# Claude Code — stdio MCP (auto-starts the engine + manages the session)",
    "claude mcp add command-center -- npx -y command-center-agent-mcp",
    "",
    "# From a local checkout (works before the package is published):",
    "claude mcp add command-center -- node /absolute/path/to/command-center/dist/mcp.mjs",
    "",
    "# OpenCode — merge into opencode.json",
    localMcpConfig,
    "",
    "# Before publishing, use  \"command\": [\"node\", \"/absolute/path/to/command-center/dist/mcp.mjs\"]",
  ].join("\n");

  let snippet = "";
  let snippetNote = "";
  switch (tab) {
    case "auto":
      snippet = autoSnippet;
      snippetNote =
        "The stdio MCP package command-center-agent-mcp starts the local engine itself (127.0.0.1:8787, data in ~/.command-center), reads the machine token, registers a session from the agent's initialize info, heartbeats it, follows task context, pauses on rate limits and ends it on exit. Install it once and the dashboard (Vercel or /app/) sees the session immediately. On Windows, prefix npx with cmd /c if your client doesn't resolve .cmd shims. The raw bridge (node dist/bridge.mjs) still works if you only want forwarding.";
      break;
    case "claude":
      snippet = claudeCommand;
      snippetNote =
        "Run once on the machine where Claude Code runs (engine already running). Then start a session in the project and tell it to call get_project.";
      break;
    case "opencode":
      snippet = opencodeConfig;
      snippetNote =
        "Merge into opencode.json (project or global). The MCP server shows up as command-center in every session.";
      break;
    case "http":
      snippet = httpConfig;
      snippetNote =
        "Any client that speaks Streamable HTTP MCP can connect. Use the endpoint and Authorization header from the left if your client asks for fields instead of JSON.";
      break;
  }

  return (
    <>
      <PageHead
        title="Connect agents"
        sub="Install the local MCP (auto engine + session tracking), or point any coding agent at the remote endpoint with your workspace token. One connection works for every project — the agent picks it by slug."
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
          <section className="card card-pad">
            <div className="card-head card-head-tight">
              <div>
                <h2 className="card-title">Register with your agent</h2>
                <p className="card-sub">Pick your harness. Escaping and header syntax differ per client.</p>
              </div>
            </div>
            <div className="tabs" role="tablist" aria-label="Agent harness">
              {TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  className={`tab ${tab === t.key ? "active" : ""}`}
                  onClick={() => setTab(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <CopyBlock value={snippet} />
            <p className="tab-note">{snippetNote}</p>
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
                <p className="card-sub">20 tools — the same for every harness.</p>
              </div>
            </div>
            <div className="tool-grid">
              {[
                ["list_projects", "All projects + progress"],
                ["create_project", "Create a project + brief"],
                ["get_project", "Brief, goals, tasks, nextStep + sessions"],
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
                ["register_session", "Announce an agent session"],
                ["heartbeat_session", "Keep session live + status"],
                ["report_rate_limit", "Pause notice + reset time"],
                ["end_session", "Close the session"],
                ["list_sessions", "See what other agents do"],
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
