import { harnessPromptLines } from "./harnesses.ts";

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

  const harnessLines = harnessPromptLines();
  const mcpServersGeneric = JSON.stringify(
    { mcpServers: { "command-center": { command: "npx", args: ["-y", "command-center-agent-mcp"] } } },
    null,
    2,
  );
  const remoteStandard = JSON.stringify(
    { mcpServers: { "command-center": { url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } },
    null,
    2,
  );
  const remoteOpenCode = JSON.stringify(
    { mcp: { "command-center": { type: "remote", url: mcpUrl, headers: { Authorization: `Bearer ${token}` }, enabled: true } } },
    null,
    2,
  );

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
Preferred route for every harness: add the local stdio MCP package **command-center-agent-mcp** (published on npm). It starts the local engine on demand, reads this machine's token itself, registers and heartbeats your session, follows your task, pauses on rate limits and ends the session when you exit. Generic command: \`npx -y command-center-agent-mcp\` (on Windows, if npx is not resolved directly use command \`cmd\` with args \`["/c", "npx", "-y", "command-center-agent-mcp"]\`).

How to add it in your harness — find the one that matches you and use user/global scope so nothing is committed into the repo:
${harnessLines.join("\n")}

If your harness is not in this list, use the same stdio command with whatever MCP config format your client supports (add a server named "command-center"). The generic JSON shape is:
${mcpServersGeneric}

Alternative — remote Streamable HTTP MCP (no install; the local engine must already be running): endpoint ${mcpUrl} with header "Authorization: Bearer ${token}". Examples:
- Claude Code: claude mcp add --scope user --transport http command-center "${mcpUrl}" --header "Authorization: Bearer ${token}"
- OpenCode (opencode.json):
${remoteOpenCode}
- Standard JSON clients (Cursor, Windsurf, Cline, Roo, Kiro, Devin, Devin-style mcpServers; Windsurf/Antigravity use "serverUrl" instead of "url"):
${remoteStandard}
- Gemini CLI / Qwen Code use "httpUrl" instead of "url" in mcpServers.

If your harness only loads new MCP servers after a restart, do not stop here: finish this session using Step 2, and tell the user the native MCP tools will be available from the next session. Before relying on the native tools, confirm tools/list shows the 23 Command Center tools.

## Step 2 — Call the tools right now (works in every agent that can make HTTP calls)
Even without MCP support you can use every tool. The endpoint is plain JSON-RPC 2.0 over HTTP POST. Example with curl (use Node fetch, Python urllib/requests or any HTTP client if curl is missing):

  curl -sS "${mcpUrl}" \\
    -H "Authorization: Bearer ${token}" \\
    -H "Content-Type: application/json" \\
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

To call a tool, send:

  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_projects","arguments":{}}}'

The tool's answer is a JSON string inside result.content[0].text; result.isError=true means the call failed — read the message and fix the arguments. Tools: list_projects, create_project, get_project, get_progress, submit_plan, add_task, start_task, complete_task, verify_task, block_task, reopen_task, post_update, request_permission, check_decision, wait_for_decision, get_inbox, wait_for_inbox, reply_message, ack_message, register_session, heartbeat_session, report_rate_limit, end_session, list_sessions, add_goal, join_team, team_status, claim_next_task, handoff_task, submit_audit, get_audit, request_audit, link_subagent.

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
2. Call heartbeat_session whenever you start a task, switch tasks, resume, or finish a meaningful step — and at least every few minutes while working (status "working", taskId, note), including while you run long shell commands, builds or tests. The dashboard shows a connected session with no recent tool calls as "Connected"; only your heartbeats keep it "Working". Call end_session with a short summary when you stop.
3. Call list_sessions at the start to see what other agents are doing across projects (the get_project result also lists active sessions). Prefer tasks nobody else is working on and never overwrite another session's work in progress.
4. If an API rate limit or usage quota pauses you (for example a 5-hour or 24-hour window), call report_rate_limit with your sessionId, resetAt (ISO 8601 time when the limit renews, if known) or retryAfterMinutes, window (e.g. "5-hour window"), and a short message. Then stop cleanly. When you resume, call heartbeat_session with status "working" so the dashboard clears the paused notice.
5. **User prompts from the phone/dashboard:** the user can send instructions at any time from the dashboard or paired phone. Call get_inbox (with project and your sessionId) at the start of every turn and again before you stop; if you are waiting or idle, call wait_for_inbox (long-polls up to 120 seconds and returns the moment a prompt arrives). Follow the prompt, then call ack_message with the messageId and a short note so the user sees it was handled. For longer work call reply_message with the messageId and a progress note/partial result or follow-up question first — the user sees the thread update on the dashboard and phone without reopening the prompt.
6. **Team mode (multiple agents on one project):** call join_team with the project and your sessionId, then team_status to see the coordinator, teammates, who owns which task and the ready task pool. Take work atomically with claim_next_task (waitSeconds 30-90 if the project is still being planned) instead of starting a task manually, so no two agents duplicate a task. If a prompt tells you that you are the coordinator for a new user goal, break it into small tasks with add_task (goal = the goal id) — use add_goal first if the goal is not in the project yet, and do not call submit_plan once work exists. If a prompt tells you that you are a teammate, call claim_next_task right away. Complete each task with complete_task and real evidence, then claim the next one; use handoff_task to pass an in-progress task to a teammate or return it to the pool.
7. **Honest AI audit (reality check):** claimed status is not proof. When the user asks for an honest audit or how much is really done, inspect the real repository, files, tests and evidence yourself, then call submit_audit with project, a short honest summary, and one item per active task: taskId, verdict (verified | done | partial | not_done | blocked), percentDone 0-100 judged against its acceptance criteria, findings (what you checked and what is missing) and evidence references. Never inflate an audit; the platform computes weighted Audited % from your numbers and shows the gap vs Claimed %. get_audit returns the latest audit, findings and whether it is stale; request_audit asks another live session to run one.
8. **Sub-agents:** when you spawn helper agents (or work with sub-sessions), call link_subagent with an existing live childSessionId or an agent name to register a new tracked sub-agent (optional project, taskId, role, note). Child processes can be launched with CC_PARENT_SESSION_ID=<your sessionId> and CC_AGENT_ROLE=subagent so the stdio wrapper registers them under you automatically. Keep tracked sub-agents fresh with heartbeat_session(sessionId, …) and complete their tasks with evidence.
9. Sessions, rate limits and reset times are shown to the user on the Agents page and as pause notices across the dashboard. Report them accurately — do not invent reset times.

## Rules the platform enforces
- Never report a percentage yourself; progress is computed from weighted task states. Claimed and verified are separate.
- complete_task requires real evidence; only mark work done when its acceptance criteria are actually met.
- Use add_task for newly discovered work, block_task with a reason when stuck, and reopen_task to send work back to todo. When the user asks for a new goal without resetting the plan, call add_goal (optional priority, targetDate, checklist tasks) and add missing tasks with add_task (goal = goal id); never overwrite existing tasks.
- Never fabricate or inflate an audit: submit honest per-task percentages from what you actually verified. Claimed/verified progress stays separate from Audited % so the user can see over-claimed work.
- Use request_permission for a decision, question or approval you genuinely need from the user. Only the user can resolve it. Right after request_permission, call wait_for_decision with its decisionId — it returns the moment the user clicks Approve / Deny / Send answer in the dashboard or paired phone (up to 120 seconds), so you can continue immediately. If it is still pending after the timeout, continue other work or stop and tell the user what you asked. You can also re-read the answer later with check_decision or wait_for_decision.
- Use post_update for notable findings. Re-read get_project after the user answers or when another agent may have changed things.
- Check get_inbox at the start of every turn (and before stopping). If the user sent a prompt from the dashboard or phone, act on it; post interim updates with reply_message and close it with ack_message and a short note.
- If the user has not said what to do next and the brief is ambiguous, ask one concise question before making large assumptions; otherwise proceed autonomously.
- End your first reply with: what you connected, created or planned; the project slug; the computed progress; and anything waiting on the user.`;
}
