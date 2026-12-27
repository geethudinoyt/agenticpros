export interface AgentPromptProject {
  slug: string;
  name: string;
  status: string;
  percent: number;
  verifiedPercent: number;
  remaining: number;
}

export interface AgentPromptOptions {
  token: string;
  mcpUrl: string;
  dashboardUrl: string;
  workspaceName: string;
  projects: AgentPromptProject[];
  currentSlug?: string;
}

/**
 * The universal hand-off prompt. It is written for any capable coding agent
 * (today's harnesses or future ones): it explains Command Center, gives the
 * endpoint + token, tells the agent how to register the remote MCP server in
 * whatever harness it is, how to call the same tools over plain HTTP when MCP
 * is unavailable or not hot-loadable, and what to do first (create the project
 * if missing, submit the plan, start working). It is generated from live
 * workspace state so existing projects are already known to the agent.
 */
export function buildAgentSetupPrompt(opts: AgentPromptOptions): string {
  const { token, mcpUrl, dashboardUrl, workspaceName, projects, currentSlug } = opts;

  const projectLines =
    projects.length === 0
      ? "  (no projects yet — Step 3 asks you to create one)"
      : projects
          .map((p) => {
            const marker = p.slug === currentSlug ? "  ← current project in the dashboard (prefer it if it matches your working directory)" : "";
            return `  - ${p.slug} — ${p.name} — ${p.status}, ${p.percent}% claimed, ${p.verifiedPercent}% verified, ${p.remaining} task(s) remaining${marker}`;
          })
          .join("\n");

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

  const localOpencodeConfig = JSON.stringify(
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

  const genericConfig = JSON.stringify(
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

  const indent = (text: string, spaces: number) =>
    text
      .split("\n")
      .map((line) => `${" ".repeat(spaces)}${line}`)
      .join("\n");

  return `# Command Center — connect yourself and start tracking

You are an AI coding agent. The user handed you this setup prompt so you can connect to their Command Center workspace, set it up in yourself, and start tracking real work. Command Center is the source of truth for project briefs, goals, weighted tasks and progress. The platform computes every percentage from task states; agents never report percentages.

## Connection details
- MCP endpoint (Streamable HTTP, stateless JSON-RPC 2.0): ${mcpUrl}
- Auth header on every request: Authorization: Bearer ${token}
- Dashboard for the human: ${dashboardUrl}
- Workspace: ${workspaceName}
- Existing projects:
${projectLines}

Keep the token private: put it in your user-level agent/MCP config or an environment variable. Never commit it to a repository or print it in logs.

## Step 1 — Register the MCP server in yourself (persistent setup)
Preferred — install the local stdio MCP package "command-center-agent-mcp" if npx can fetch it (or it is already installed). It starts the local engine when needed, reads this machine's token itself, registers and heartbeats your session automatically, attaches task context, and ends the session when you exit:

- Claude Code (one command):
    claude mcp add command-center -- npx -y command-center-agent-mcp

On Windows, if npx is not resolved directly, prefix it: claude mcp add command-center -- cmd /c npx -y command-center-agent-mcp

- OpenCode — merge the mcp block into opencode.json:
${indent(localOpencodeConfig, 4)}

- From a local checkout before the package is published, use the built file instead:
    node /absolute/path/to/command-center/dist/mcp.mjs
  (Claude Code: claude mcp add command-center -- node /absolute/path/to/command-center/dist/mcp.mjs)

Alternative — register the remote Streamable HTTP MCP server below; it needs no install and works right now. Use it if Step 1 above fails (for example the package is not published yet):

- Claude Code (run once):
    claude mcp add --transport http command-center "${mcpUrl}" --header "Authorization: Bearer ${token}"

- OpenCode — merge the mcp block into opencode.json:
${indent(opencodeConfig, 4)}

- Generic HTTP MCP config (adapt the key names to your client):
${indent(genericConfig, 4)}

If your harness uses another format, adapt the same fields. Prefer user-level config (or an environment variable for the token) so it is not committed with the project. If new MCP servers only load after a restart, do not stop here: finish this session using Step 2, and tell the user the native MCP tools will be available from the next session.

## Step 2 — Call the tools right now (works in every agent that can make HTTP calls)
Even without MCP support you can use every tool. The endpoint is plain JSON-RPC 2.0 over HTTP POST. Example with curl (use Node fetch, Python urllib/requests or any HTTP client if curl is missing):

  curl -sS "${mcpUrl}" \\
    -H "Authorization: Bearer ${token}" \\
    -H "Content-Type: application/json" \\
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

To call a tool, send:

  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_projects","arguments":{}}}'

The tool's answer is a JSON string inside result.content[0].text; result.isError=true means the call failed — read the message and fix the arguments. Tools: list_projects, create_project, get_project, get_progress, submit_plan, add_task, start_task, complete_task, verify_task, block_task, reopen_task, post_update, request_permission, check_decision, wait_for_decision, register_session, heartbeat_session, report_rate_limit, end_session, list_sessions.

## Step 3 — Attach this repo and start working
1. Call list_projects.
2. If no project fits this repository or the user's request (including when the workspace is empty), call create_project with a concise name, an optional slug, repoPath (the absolute path of the repository you are working in — enables local evidence checks), and a specific brief written from the codebase and the user's request: what it is, who it is for, must-have features, stack/constraints, and a definition of done. Then call get_project for the new project's slug.
3. Otherwise call get_project for the project that matches this repository or the user's request (with one project you can omit "project").
4. Read the returned project: brief, status, goals, tasks, pendingDecisions and nextStep.
5. If status is "planning": explore the repository first, then call submit_plan for that project with 2-6 goals and concrete tasks covering the brief end to end. Each task needs a title, description, checkable acceptance criteria, a weight from 1 to 5 for relative effort, and a rough estimate. Reference goals by their key. Give tasks that must run in order a key and list prerequisites in dependsOn (task keys); the server rejects unknown references or cycles and blocks start_task until prerequisites finish. Do not mark anything done in the plan.
6. If status is "active": do not resubmit the plan. Follow nextStep: pick the first todo task in nextActions (or continue an in_progress task), call start_task with owner set to your name, do the work, then call complete_task with a summary and at least one real evidence item (commit hash, test command/result, file path, URL, note).
7. If status is "complete": tell the user it is complete and ask what is next; use add_task for new work.

## Step 4 — Coordinate with parallel sessions
1. Right after choosing the project and task, call register_session with agent (e.g. "Claude Code / <model>") and the project slug; add taskId when known. Keep the returned sessionId.
2. Call heartbeat_session whenever you start a task, switch tasks, resume, or finish a meaningful step — and at least every few minutes while working (status "working", taskId, note). Call end_session with a short summary when you stop.
3. Call list_sessions at the start to see what other agents are doing across projects (the get_project result also lists active sessions). Prefer tasks nobody else is working on and never overwrite another session's work in progress.
4. If an API rate limit or usage quota pauses you (for example a 5-hour or 24-hour window), call report_rate_limit with your sessionId, resetAt (ISO 8601 time when the limit renews, if known) or retryAfterMinutes, window (e.g. "5-hour window"), and a short message. Then stop cleanly. When you resume, call heartbeat_session with status "working" so the dashboard clears the paused notice.
5. Sessions, rate limits and reset times are shown to the user on the Agents page and as pause notices across the dashboard. Report them accurately — do not invent reset times.

## Rules the platform enforces
- Never report a percentage yourself; progress is computed from weighted task states. Claimed and verified are separate.
- complete_task requires real evidence; only mark work done when its acceptance criteria are actually met.
- Use add_task for newly discovered work, block_task with a reason when stuck, and reopen_task to send work back to todo.
- Use request_permission for a decision, question or approval you genuinely need from the user. Only the user can resolve it. Right after request_permission, call wait_for_decision with its decisionId — it returns the moment the user clicks Approve / Deny / Send answer in the dashboard or paired phone (up to 120 seconds), so you can continue immediately. If it is still pending after the timeout, continue other work or stop and tell the user what you asked. You can also re-read the answer later with check_decision or wait_for_decision.
- Use post_update for notable findings. Re-read get_project after the user answers or when another agent may have changed things.
- If the user has not said what to do next and the brief is ambiguous, ask one concise question before making large assumptions; otherwise proceed autonomously.
- End your first reply with: what you connected, created or planned; the project slug; the computed progress; and anything waiting on the user.`;
}
