# Command Center

One live view of what your coding agents actually shipped — across projects, across sessions, across harnesses.

**Product site:** https://getcommandcenter.vercel.app (separate static landing page — source in `landing/`) · **Live dashboard:** https://agenticpros.vercel.app/

The **website is only a viewer**: the Vercel-hosted dashboard finds a small **local engine** on your machine (`http://127.0.0.1:8787`) and connects automatically — no account, no token to paste. The engine holds the database, the MCP server and your tokens. Agents connect over **MCP** (or plain HTTP), report tasks and sessions, and the platform — never the agent — computes every percentage.

![Overview](docs/overview.png)

- **Progresses** — one page with a weighted progress bar for every project and every goal; hover any bar for exact claimed / verified / remaining points.
- **Agents** — every live MCP session, what it is working on, when it last checked in, and any **rate-limit pause** with reset time and quota window.
- **Phone companion** — pair an Android phone from the dashboard and get the same live view, **approve agent requests from the phone** (the waiting agent continues immediately), **send prompts to your agents** (all / project / session, with quick-reply chips and a reply thread), and get chime/vibrate/banner alerts when an agent needs you or a project reaches 100% — plus real **system notifications and closed-tab Web Push** over HTTPS.
- **Android app (optional, fully local)** — a 46 KB native companion (`android/`, Java, zero third-party deps) that pairs with the same engine and keeps a quiet **foreground service** watching it every 3 s, so **native notifications arrive with the app in the background or closed**: approvals with **Approve / Deny actions right on the notification**, agent replies, acks, 100% projects, rate limits and stalled agents. WebView renders the same phone page with an in-app Android control card (pause / resume watching, notification permission, unpair), handles `commandcenter://pair?...` deep links, and shows a branded offline screen with Retry when the laptop is asleep.
- **Teams, goals & swarm mode** — for vibe-coding with many agents at once: **Gather all live sessions into one project**, **add a goal for the team** (dashboard or phone) and the engine dispatches a **coordinator + workers** automatically. The coordinator splits the goal into tasks; teammates call `claim_next_task` (atomic SQLite claim + long-poll while planning) and divide the work among themselves, handing tasks off with `handoff_task`. User-added goals survive `submit_plan`.
- **Honest AI audit (claimed vs reality)** — the app never just trusts claims. A live agent uses its **own AI** to inspect the actual files, tests, build and acceptance criteria, then submits per-task honest scores via `submit_audit`. The platform computes weighted **Audited %** independently of what agents claimed, highlights **over-claimed tasks** and the **claimed-vs-audited gap**, shows how many to-do tasks are really done, and marks an audit **stale** the moment tasks/goals change. Run it from any project's **Honest AI audit** panel, from the **Overview audit strip**, or from the phone; `request_audit` queues the detailed inspection prompt to a live agent, and `get_audit` returns findings + staleness.
- **Goals that fit real work** — set a goal from the dashboard Team panel, the phone, or MCP with **priority** (low/normal/high), **target date**, details, and an optional **checklist** where every line becomes a real todo task immediately (so progress and the team pool update at once). User goals survive `submit_plan`, and the coordinator/worker prompts know about checklist tasks.
- **Sub-agents & parallel helpers** — agents can register or link helper sessions under themselves with **`link_subagent`** (or `register_session` with `parentSessionId` / `CC_PARENT_SESSION_ID` + `CC_AGENT_ROLE` on the stdio wrapper). Sub-agents inherit the project, can be linked to a task (todo tasks are atomically claimed for them), show **nested with sub-agent counts** on the Agents page and Team panel, are included in team/session totals, and cycle-linking is rejected.
- **The rest** — Overview with delivery trend chart, Projects, Needs input inbox, Activity table, and the **one-paste agent setup prompt**.

```
┌─────────────────────────────┐   MCP / JSON-RPC over HTTP   ┌─────────────────────────────────┐
│ Claude Code · OpenCode      │ ───────────────────────────▶ │  Local engine (your machine)     │
│ Codex · Antigravity · any   │                              │  127.0.0.1:8787 (LAN for phone)  │
│ future MCP agent            │ ◀─────────────────────────── │  /mcp  MCP server (33 tools)     │
└─────────────────────────────┘                              │  /api  REST API + SSE + alerts  │
┌─────────────────────────────┐   fetches localhost, auto    │  /phone paired phone companion   │
│ Dashboard (Vercel or /app/) │ ───────────────────────────▶ │  /app  built dashboard (offline) │
│ React + Vite                │   /api/local-session         │  data/command-center.sqlite      │
└─────────────────────────────┘                              └─────────────────────────────────┘
```

**Private by design:** there is no cloud engine and no hosted database. The only thing hosted is the dashboard's static code (on Vercel). Your data, tokens, agents and phone page all live in the engine on your machine.

---

## Quick start — local engine (recommended, zero setup)

Requirements: Node 24+ (built and tested on Node 26), npm.

```bash
npm install
npm run dev            # local engine on http://127.0.0.1:8787 (creates data/local-token.txt automatically)
```

Open **http://127.0.0.1:8787/** — the branded local landing page — and press **Open dashboard** (`/app/`), or run `npm run dev` in `web/` and open `http://127.0.0.1:5173`. Either way the dashboard finds the engine and signs in automatically. **You never paste a token.**

A fresh workspace is **empty — real data only**. Nothing is seeded automatically: projects, goals, tasks and agent sessions appear only when your agents report them over MCP (paste the dashboard's **Copy agent prompt** into your agent).

**Demo data is opt-in only.** `npm run seed` refuses to run against the default engine (`http://127.0.0.1:8787`) unless you explicitly pass `SEED_DEMO=1` (PowerShell: `$env:SEED_DEMO="1"; npm run seed`), because it fills the workspace with fake projects and fake agent sessions for screenshots. It adds:

| Project | Progress | What it shows |
| --- | --- | --- |
| TaskFlow — Team Task Manager | 52.9% claimed · 17.6% verified | 2 sessions, one paused by a 5-hour rate limit, blocked task, pending permission |
| Atlas API Gateway | 46.2% claimed · 23.1% verified | working session, pending question |
| Pulse Mobile — Habit Tracker | 30% claimed · 10% verified | working + idle sessions |
| Portfolio Redesign | 0% | still planning — waiting for an agent |

Demo history is spread across the last ~12 days for trend charts (local SQLite only; real work always uses real timestamps). To remove demo data: stop the engine, delete `data/command-center.sqlite*`, `data/local-token.txt` and `data/demo-token.txt`, then start the engine again.

### Install the MCP in an agent (zero config)

`command-center-agent-mcp` is an installable **stdio MCP server that doubles as the installer**. Once an agent spawns it, it:

- finds the local engine at `CC_URL` (default `http://127.0.0.1:8787`), or **starts the bundled engine itself** (`dist/local.mjs`) with data in `~/.command-center` (override with `COMMAND_CENTER_HOME`);
- reads this machine's workspace token via `/api/local-session` (no token in agent config; `CC_TOKEN` overrides for remote engines);
- forwards stdio MCP JSON-RPC to `/mcp`;
- **registers a session automatically** from `initialize.clientInfo` (for example "Claude Code (claude-code 2.1.4)"), heartbeats it, switches to `idle` after inactivity, attaches project/task context from `create_project` / `start_task` / `complete_task`, injects its `sessionId` into `report_rate_limit` calls, pauses auto-heartbeats while rate-limited, adopts an explicit `register_session` without duplicates, and ends the session on disconnect.

So: install the MCP → the engine starts → the dashboard (Vercel or `/app/`) auto-connects and **Overview / Progresses / Agents show the session live**.

```bash
npm run build          # dist/mcp.mjs, dist/local.mjs, dist/bridge.mjs (+ web build for the npm package)
```

**Claude Code**
```bash
# from a local checkout (works now)
claude mcp add command-center -- node /absolute/path/to/command-center/dist/mcp.mjs

# from npm (published as command-center-agent-mcp@1.0.0)
claude mcp add command-center -- npx -y command-center-agent-mcp
```

**OpenCode** — merge into `opencode.json`:
```json
{
  "mcp": {
    "command-center": {
      "type": "local",
      "command": ["node", "/absolute/path/to/command-center/dist/mcp.mjs"],
      "enabled": true
    }
  }
}
```
(Published: `"command": ["npx", "-y", "command-center-agent-mcp"]`.)

**Any other stdio-MCP harness**: register the local command `node /absolute/path/to/command-center/dist/mcp.mjs` (or `npx -y command-center-agent-mcp`). Harnesses that only take HTTP can still use the remote endpoint from the Connect agents page.

Wrapper env overrides: `CC_URL`, `CC_TOKEN`, `CC_AGENT_NAME`, `CC_ENGINE_ENTRY`, `COMMAND_CENTER_HOME` (default `~/.command-center`, used when it auto-starts the engine), `CC_DATA_FILE`, `CC_TOKEN_FILE`, `CC_HEARTBEAT_MS` (default 25000), `CC_IDLE_AFTER_MS` (default 600000). stdout is protocol-only; logs go to stderr.

Checks:

```bash
npm test               # 21 tests (API/MCP in-memory SQLite + stdio wrapper auto-starting the built engine)
npm run typecheck
cd web && npm run build
npm run test:e2e       # optional browser e2e: phone companion + desktop flows (needs Chrome or Edge installed)
```

Local engine env vars: `PORT` (8787), `HOST` (default `0.0.0.0`, needed for phone pairing on Wi-Fi; use `127.0.0.1` to restrict to this computer), `DATA_FILE`, `LOCAL_TOKEN_FILE`, `BOOTSTRAP_SECRET` (dev default), `DASHBOARD_ORIGIN` (comma-separated extra allowed origins), `ALLOW_VERCEL_APP=0` (disallow all `*.vercel.app` origins - pair with `DASHBOARD_ORIGIN` for production), `DASHBOARD_URL` (link shown on the landing page when `/app` is not built), `PUBLIC_URL` (HTTPS tunnel/reverse-proxy origin for remote phone pairing links + Web Push), retention: `CC_EVENTS_RETENTION_DAYS` (90), `CC_SNAPSHOTS_RETENTION_DAYS` (180), `CC_SESSIONS_RETENTION_DAYS` (30).

---

## Hosted dashboard + local engine (Vercel + localhost)

This is the intended deployment: **only the dashboard code lives on Vercel; everything else runs on the user's machine.** Live deployment: **https://agenticpros.vercel.app**

1. Deploy `web/` to Vercel with **no environment variables** (default API base is `http://127.0.0.1:8787`). `web/vercel.json` sets the build; hash routing needs no rewrites.
2. A user gets the engine running either with `npm run dev` (or `npx -y -p command-center-agent-mcp command-center`) or simply by **installing the MCP (`command-center-agent-mcp`) in any agent** — it auto-starts the engine with data in `~/.command-center`.
3. When the user opens the Vercel URL, the page probes `http://127.0.0.1:8787/api/local-session`:
   - engine running → the dashboard connects automatically and shows their workspace;
   - engine not running → a proper home page explains the one command to start it, retries every 2.5s, and opens the dashboard by itself as soon as the engine is up.
4. The local engine also serves its own branded page at `http://127.0.0.1:8787/` and the built dashboard at `/app/` — so it works fully offline with no Vercel at all.

Security details:

- `/api/local-session` returns the local token only when **both** hold: the TCP connection comes from this machine (loopback `127.0.0.1` / `::1` — requests arriving on the LAN address get `403`), and the `Origin` is allowed: `http://localhost:*`, `http://127.0.0.1:*`, `https://*.vercel.app`, and any origins in `DASHBOARD_ORIGIN`. Other origins get `403` with no token. Requests without an `Origin` header (curl, the local `/app` page) are allowed from loopback only.
- The engine binds `0.0.0.0` so the paired phone page can reach it over Wi-Fi. Everything else on the LAN requires the workspace token or (for `/api/phone/*`) a phone token issued by a one-time pairing code; the phone page itself contains no data until paired.
- **Local Network Access prompt (Chrome 142+ / tested on Chrome 159):** the first time the HTTPS dashboard calls `http://127.0.0.1:8787`, Chrome asks *"…wants to access devices on your local network"*. Click **Allow** — the page then connects automatically (verified on the live Vercel deployment). If you clicked Block, open the site settings (icon left of the address bar) → **Local network access** → Allow, then **Retry now**; the waiting page shows this hint. The local `/app/` dashboard never needs the prompt.
- CORS answers the Private Network Access preflight (`Access-Control-Request-Private-Network` → `Access-Control-Allow-Private-Network: true`).
- If you use a custom dashboard domain, start the engine with `DASHBOARD_ORIGIN=https://your-domain.example`. If the hosted page gets blocked, it tells you this exact hint.
- Use `?api=http://host:port` (persisted in localStorage as `cc_api`) to target another self-hosted engine. For a fixed API base at build time set `VITE_API_URL`; the token-paste form appears under "Already have a workspace token?" on the home page.

---

## Landing website (separate static site)

The marketing landing page is its **own static website**, separate from the dashboard app: **https://getcommandcenter.vercel.app** (Vercel project `getcommandcenter`, source folder `landing/`).

- Plain static HTML/CSS/JS — no framework, no build step, no analytics, no third-party requests; self-hosted fonts (Instrument Sans, Instrument Serif, JetBrains Mono — latin subsets, OFL).
- Tells the whole product story in one scroll: hero + interactive command deck, supported-harness marquee, the reality gap, **Honest AI audit** (real AuditPanel screenshot, the prompt queued to the agent, verdict/rule/staleness/rollup facts), a 8-card feature bento, a 6-tab product tour with real screenshots, how progress is computed, phone + Android with APK download, a **searchable explorer of all 33 MCP tools** (category filters + `/` shortcut), install steps, privacy/architecture diagram, full spec sheet, FAQ and final CTA. The same content covers the complete product surface (33 tools, 83 harnesses, 21 auto-configured clients, 6 alert types, 45+ REST routes, CLI, spec sheet).
- **One-click to the main app:** every "Open Command Center" button (nav, hero, mobile menu, tour, phone, install strip, final CTA, footer) links straight to **https://agenticpros.vercel.app/** in a new tab.
- Interactive demos: **Claimed vs Audited** deck (toggle claims / run the auditing animation and watch the bars drop), **Approve / Deny / Replay** permission card, tour tabs (click + arrow/Home/End keys), tool search + category filters with an empty state, copy-to-clipboard commands with live-region announcements, count-up stats and an exclusive-open FAQ.
- Design/A11y/Perf: dark "control room" theme with periwinkle/signal-green accents, editorial serif italics, pointer glow, scroll reveals, `prefers-reduced-motion` fallbacks, skip link, semantic landmarks, ARIA tabs/pressed states, focus-visible rings, 1200×630 OG card (`og.png`), canonical URL, JSON-LD, robots.txt, sitemap.xml. No horizontal overflow at 390px / 820px / 1440px.
- Files: `landing/index.html`, `styles.css`, `app.js`, `assets/shots/*.webp` (real product screenshots captured from a throwaway demo engine — never the real workspace; tokens redacted), `assets/fonts/*`, `og.png`, `favicon.svg`, `favicon-32.png`, `apple-touch-icon.png`, `robots.txt`, `sitemap.xml`, `vercel.json` (static output + CSP/security headers + immutable caching for `/assets`).
- Deploy: `cd landing && npx vercel deploy --prod` (static, no environment variables). Test: `npm run test:e2e:landing` (also runs first in `npm run test:e2e` and CI) — serves `landing/` locally and checks the HTML/link/asset/33-tool contract, desktop interactions, clipboard + one-click CTA (stubbed navigation to the main URL), mobile/tablet/menu layout, reduced motion and the skip link in real Chrome.

---

## What the dashboard gives you

| View | What it shows |
| --- | --- |
| **Connect home** (no engine / no token) | Branded landing: one command to start the local engine (copy button), live probe status ("Waiting for local engine…"), auto-connects when it appears, feature highlights, and a collapsed token form for self-hosted/cloud engines. |
| **Overview** | Rate-limit banner when an agent is paused, "Hand off to an agent" prompt strip, 5 **visual KPIs** (projects with status stack, claimed progress sparkline, verified bar, attention chips, live-session avatars), **delivery-progress line chart** with 7/14/30/90-day range selector and hover tooltip, **project cards with a progress ring, per-goal mini bars, trend sparkline and claimed/verified split**, "Agents now" live sessions with agent avatars, pending decisions, blocked tasks, 14-day activity bars (hover for daily details), recent activity. Live SSE updates arrive in ~0.3 s (polling stays as fallback). **Honest AI audit strip** (Audited % actually done vs % claimed, projects audited/stale, tasks really done, over-claimed count, last auditor, link to project audit), **Zoomable progress graph**: use the mouse wheel, trackpad pinch or two-finger pinch to zoom around the pointer (up to 400×), drag to pan, double-click to zoom in; − / + / **Reset** buttons, a live `1.6×` zoom badge, keyboard `+` `-` `0` and arrow-key panning; X-axis ticks and labels adapt to the visible window while tooltips keep showing exact dates/values. Works on both the Overview graph and each project's trend graph. |
| **Progresses** | Overall weighted ring + bar plus a card per project sorted active → planning → complete: project ring, large segmented bar (verified / claimed-only / remaining) with **hover breakdown in percentages and points**, session chips, task counts, blocked/pending flags, and a bar per goal. |
| **Agents** | Session KPIs with visuals (live-session avatars, working equalizer, rate-limit countdown, connected/waiting chips), rate-limit banner, every live session card with avatar + status dot, project/task/note, heartbeat and active duration, a big **"—until reset" countdown** for paused agents, stale check-in hint, and an amber **"Progress has stopped because of rate limiting. Resumes at 18:42 (in 2h 18m) · 5-hour window"** panel. An open agent whose MCP is reachable but has not called a Command Center tool recently is shown as **Connected** (not "Idle"), and turns **Working** again on the next tool call or heartbeat. Sessions linked as **sub-agents** show a `↳ Sub-agent of …` chip and accent border, parent cards show an `N sub-agents` chip, and the Live sessions KPI counts sub-agents. Quiet connected sessions without a project are collapsed under a **"N connected sessions without a project (quiet)"** toggle so they don't bury real work. A **health banner** ("N agents stopped checking in") appears for working/waiting agents silent for over 5 minutes with agent, project and last check-in, and clears on the next heartbeat. Also explains the five session tools. |
| **Project** | **Team panel** (roster with coordinator + role chips + **nested sub-agents and counts**, **Gather all live sessions**, **Add agents** modal, per-agent **Prompt**, ready task pool, create/remove/lead actions, **Add a goal for the team** with Swarm dispatch, **priority**, **target date** and optional **checklist** that creates real todo tasks immediately), **Honest AI audit panel** (big Audited % vs Claimed %, claimed/audited bars, tasks really done, over-claimed, open to-do count, auditor timeline, per-task verdicts + findings + evidence checked, Fresh/Stale badge + stale reasons, history, auditor picker + **Run AI audit** button), **Prompt the agents** card (composer that sends to the whole project team or one selected member through the same inbox as the phone, with recent prompts showing *Waiting for agent → Delivered → Acked* + the agent's note; structured `reply_message` updates appear as an inline **Agent replied** thread above the final note; user goals appear under *Awaiting breakdown* until tasks exist), **Copy task prompt** button (builds a state-aware handoff prompt for starting another agent session on this project: project slug, platform numbers, nextStep, open tasks, multi-session etiquette), Edit modal (name, brief, local repo path for evidence checks, delete), brief, pending decisions, rate-limit banner, **agents-on-this-project strip** with avatars, completion ring, per-project trend chart, **List / Board toggle** (Kanban board with columns To do · In progress · Blocked · Claimed · Verified · Cancelled and Mark verified on cards), **clickable Task mix bars** — click *To do* (or any status) to filter the list/board to exactly those tasks with a "Showing To do tasks · N of M · Show all tasks" bar, goals with their own ring and tasks/acceptance/evidence/owner/estimates/dependency chips, **Mark verified** (evidence-checked), **Cancel task**, activity timeline, Export plan JSON. |
| **Needs input** | Inbox of every permission / decision / question across projects, plus blocked tasks. |
| **Activity** | Cross-project event table (time, type, project, detail, actor), **full-text search** (`?q=` over message, type, actor, project, task; debounced input), **saved filter chips** (name and save the current project + type + search as a chip; the last filter is restored when you return; Clear filters), project/type filters including **Sessions & rate limits**, **offset pagination + Load older events**, refresh, Export CSV. |
| **Connect agents** | One-paste setup prompt + **harness picker for 83 MCP clients** (search + grouped chips, docs-verified): *terminal agents* — Claude Code, OpenCode, OpenAI Codex CLI, Gemini CLI, Qwen Code, Qoder, Devin CLI, Command Code, Hermes Agent, Amp, Goose, Crush, Factory Droid, **Kimi Code CLI, Mistral Vibe, iFlow CLI, Grok CLI (xAI), OpenHands**; *AI IDEs* — Google Antigravity, Cursor, Windsurf, Zed, Kiro, Trae, JetBrains Junie, **JetBrains AI Assistant (IntelliJ/PyCharm/WebStorm/…), Visual Studio (Copilot), Xcode 26, Eclipse (Copilot)**; *VS Code extensions* — Kilo Code, Cline, Roo Code, Continue, GitHub Copilot (VS Code + CLI); *platforms* — **GitHub Copilot coding agent (cloud), Devin (cloud)**; *chat & assistant apps* — **Claude Desktop, LM Studio, Jan, Cherry Studio, Chatbox, 5ire, Witsy, LibreChat, LobeChat/LobeHub, AnythingLLM, Open WebUI (via mcpo), Raycast, MCPHost, BoltAI, DeepChat, TypingMind, Msty, Enconvo, ChatMCP, FLUJO, HyperChat, NextChat, eechat, Dolphin-MCP, … (30+ chat/assistant apps in all)**; plus generic stdio and remote HTTP. Each entry shows where its config lives, how to add the server, a copy-ready stdio snippet (and remote HTTP where supported), notes/version caveats and a docs link. Plus endpoint/token, task prompt per project, loop steps, enforced rules, **33 tools**. |
| **Top bar / sidebar** | **Live** connection chip, **Jump to… command palette (`Ctrl K`)** for views, projects, tasks and actions, project **and task** search in the sidebar (debounced `/api/search`), **Pair phone** chip, **Copy agent prompt** chip, nav (Overview, Progresses, Agents, Needs input, Activity, Connect agents), live per-project progress bars and badges, **pinned projects** (star button on any sidebar project or project header keeps it on top across reloads), "N waiting for you". **No profile/avatar.** |
| **First visit** | With no agents connected yet, opening the dashboard shows a **"Connect your first AI agent"** modal: copy the one-paste setup prompt (works for any agent/IDE), jump to per-harness setup, or dismiss. Dismissal is remembered per browser; the top-bar **Copy agent prompt** chip and Overview hand-off strip stay available. |

Motion is deliberate: view/card enter transitions, chart line draw-in, bars growing from the baseline, animated rate-limit pulse, status-dot pulse, working equalizer, hover tooltips on every chart and bar (line chart, activity bars, task-mix bars, segmented progress bars), and a `prefers-reduced-motion` opt-out. No decorative noise. Agent avatars are deterministic gradient initials derived from the agent name (no uploaded images, no accounts).

More screenshots: `docs/progresses.png` · `docs/agents.png` · `docs/project.png` · `docs/setup.png` · `docs/local-engine.png` · `docs/connect.png` · `docs/phone.png` · `docs/welcome.png` · `docs/android.png` · `docs/android-pair.png` · `docs/audit.png`

---

## One-paste agent setup for any agent (including future ones)

Copy the **agent setup prompt** from the empty-workspace hero, the Overview "Hand off to an agent" strip, the top-bar **Copy agent prompt** chip, or the Connect agents page, then paste it into Claude Code, OpenCode, Codex, Cursor, or any future agent as its first message.

![Setup home](docs/setup.png)

The prompt is generated live from workspace state and contains:

1. **Context** — Command Center is the source of truth; the platform computes percentages.
2. **Persistent setup** — preferred: installs the local stdio MCP `command-center-agent-mcp` (auto-starts the engine, reads the token, manages the session). Fallback that works right now with no install: registers a remote Streamable HTTP MCP server `command-center` (Claude Code command, OpenCode JSON, generic HTTP config, adapt to any format). If a restart is needed, continue this session via step 2.
3. **Plain-HTTP fallback** — exact JSON-RPC `tools/list` / `tools/call` examples, so agents without MCP (or with future protocols) can use every tool.
4. **Attach & start** — `list_projects` → `create_project` if nothing fits (including empty workspaces) → `get_project` → explore repo and `submit_plan`, or follow `nextStep` (`start_task` → work → `complete_task` with evidence) → report when complete.
5. **Parallel sessions** — `register_session` at start, `heartbeat_session` while working, `list_sessions` before picking a task, `report_rate_limit` with reset time/window when a quota pauses work, `heartbeat_session status=working` on resume, `end_session` at the end.
6. **Rules** — no self-reported percentages, real evidence required, blocked reasons, user-only permission resolution (`request_permission` → `wait_for_decision` / `check_decision`), accurate rate-limit reporting.

The prompt contains the workspace token — the UI warns to treat it like a password.

---

## Sessions, parallel agents and rate limits

Every agent session registers itself over MCP. The engine stores sessions in `agent_sessions` and exposes them to every agent and to the UI:

| Tool | What it does |
| --- | --- |
| `register_session` | `{ agent, project?, taskId?, note? }` → returns `sessionId`, status `working` |
| `heartbeat_session` | `{ sessionId, status?, project?, taskId?, note?, rateLimitResetAt?, rateLimitWindow? }`; statuses `working / idle / waiting / rate_limited / stopped`. Sending `working` clears rate-limit fields; `stopped` ends the session. |
| `report_rate_limit` | `{ sessionId?, project?, agent?, resetAt?, retryAfterMinutes?, window?, message? }` → marks the session `rate_limited`, stores the reset time + quota window, adds a `rate_limit` event to the project activity feed |
| `end_session` | `{ sessionId, summary? }` → status `stopped` with a final note |
| `list_sessions` | `{ project?, includeStopped? }` → sessions + summary; also included in every `get_project` result as `sessions` |

UI rules:

- A session is **stale** when its last heartbeat is older than 5 minutes (shown with a hint, not hidden).
- A rate-limited session shows **"Progress has stopped because of rate limiting. Resumes at 18:42 (in 2h 18m) · 5-hour window"** on the Agents page, Project page, Progresses page and Overview banner. When the reset time passes without a heartbeat the UI says the window has reset and is waiting for the agent to resume; a `heartbeat_session` with status `working` clears the pause everywhere.
- Rate limits, reset times and quota windows (`5-hour window`, `24-hour window`, …) are **reported by the agent** when it hits one — the engine cannot observe provider quotas directly. The prompt tells agents to report accurately and never invent reset times.
- Stale/stopped sessions never count as live; `get_project` exposes active sessions so one agent can see what parallel sessions are doing before picking a task.
- Every session view also carries the **goal title** and task title it is working on, so the dashboard and the phone can show "goal › task" per agent.

---

## Phone companion (pair once, approve from the phone)

![Phone companion](docs/phone.png)

Click **Pair phone** in the dashboard top bar. The modal shows a **QR code** plus the 6-character single-use code (valid 10 minutes) and `http://<your-computer-LAN-IP>:8787/phone?code=...` links. Scan the QR with the phone camera / Google Lens (same Wi-Fi) — it opens the phone page with the code filled in, pairs automatically, and you tap **Enable alerts**. The QR is rendered entirely in the browser (no external QR service, no data leaves your machine).

![Pair phone](docs/phone-pair.png)

- **Live view — fast**: overall %, claimed vs verified, progress per project, agents and what each is working on, pending approvals, rate-limit banners, latest activity. The page subscribes to **`/api/phone/stream`** (SSE revision stream, 600 ms tick) so state changes (new prompt, approval, ack, completion) arrive in a fraction of a second, with a polling fallback every 2.5–8 s.
- **Approve from the phone**: permission / decision / question cards become buttons (Approve, Deny, Send answer). The agent that called `request_permission` and then `wait_for_decision` gets the answer **the moment you tap** and continues.
- **Send prompts to your agents (remote control)**: the **Send a prompt to your agents** card lets you pick a target — *All agents (workspace)*, a specific *Project*, or a specific *Agent session* — write an instruction (or tap a **quick-reply chip**: Continue · Status summary · Run tests · Commit & report · Pause to prefill it) and send it. Agents receive it through the new MCP tools **`get_inbox` / `wait_for_inbox`** (long-poll, returns the moment you send) post interim updates with **`reply_message`** (shown as an *Agent replied* thread on the phone and dashboard, and as a `Agent replied` activity event), and confirm with **`ack_message`** (optional note). The prompt card shows each message as *Waiting for agent → Delivered → Acked* with the agent's note; when an agent acks, the phone chimes **"Agent acknowledged your prompt"**. Every prompt is recorded in the project activity feed (`Prompt sent` / `Prompt acknowledged`).
- **Add a goal for the team from the phone**: the **Add a goal for the team** card picks a project, takes a goal title + details, and (with **Dispatch team** checked) calls `POST /api/phone/goals` — the goal is saved and the project team is dispatched immediately (coordinator + workers get their prompts; if the project has no team yet, all live sessions are gathered into it first). The card also accepts **priority**, **target date** and an optional **checklist** (one task per line, created immediately) — the phone shows who the coordinator is, how many agents were dispatched and how many checklist tasks were created. Right below it, **Run honest AI audit** asks a live agent to inspect the project honestly and return `submit_audit`.
- **Alerts**: a chime (Web Audio), vibration and an in-page banner fire when a new agent request arrives, a rate-limit pause is reported, or a project reaches **100 % complete**. There is a **Send test alert** button, and the browser tab title shows the unread count while the tab is in the background.
- **System notifications with an explicit permission + test**: on HTTPS or `localhost` the page registers `/phone-sw.js`, shows a **“System notifications are off — tap Enable system notifications…”** status and a **🔔 Enable system notifications** button (and the same permission request runs inside **Enable alerts**). The browser asks once and remembers the choice; once granted, the status changes to **“System notifications: on”** and a **“System notifications are activated”** test notification is sent immediately. If the permission is blocked, the status explains how to re-enable it. If the page is opened over plain Wi-Fi HTTP (insecure context) the status explains that system notifications need HTTPS/localhost and that sound + vibration + banners are still active. Over HTTPS, granting permission also subscribes this phone to **Web Push** for closed-tab alerts (next section).
- **Doom-scroll safe (background keep-alive)**: once alerts are on, the page plays a looping *inaudible* audio buffer so Chrome keeps the tab "audible" and does not freeze/throttle it — switch to Instagram or any other app and alerts still chime and the live view keeps updating, as long as the tab stays open. On plain Wi-Fi HTTP this runs entirely on your laptop's engine and the phone's browser; over HTTPS, background Web Push (next bullet) takes over when the tab is closed.
- **Background push — alerts with the tab closed (HTTPS only)**: on an HTTPS page the phone registers the service worker, asks for notification permission once, and subscribes with the engine's **VAPID** key (`GET /api/phone/push/key` → `POST /api/phone/push/subscribe`). Keys and subscriptions are plain JSON files next to the engine database (`data/vapid-keys.json`, `data/push-subscriptions.json`). Every 4 s the engine compares workspace state and sends an encrypted **Web Push** through the phone browser's push relay when: an approval request arrives, a rate limit is reported, a project reaches 100%, an agent replies (**`reply_message`**), an agent acknowledges a prompt, or a working/waiting agent stops checking in for 5+ minutes. `/phone-sw.js` shows the system notification even when the tab is closed or the phone is locked; tapping it opens/focuses the phone page. The page shows **Background push: on** and a **Send push test** button. Browsers require HTTPS/localhost for service workers and push, so this is disabled on plain LAN HTTP (use the Tailscale/HTTPS links above). The push relay only sees an encrypted payload addressed to this phone; no account is needed. Verified end-to-end against Chrome's real FCM push service: the subscription was stored, a test push was delivered to the service worker with the page closed, and a new approval from the background monitor arrived as a system notification.
- **Add to Home Screen**: the phone page ships a web manifest (`/phone.webmanifest`), icons (192/512 + maskable) and an Apple touch icon, plus an **Install app** button that appears when the browser offers installation. Over plain LAN HTTP Chrome adds a home-screen shortcut with the same icon.
- **Private & local**: the phone page (`web/public/phone.html`, served at `/phone` by the engine) talks only to the engine on your computer over your Wi-Fi. Vercel never sees your phone or your data. Web Push delivery uses the phone browser's push relay (FCM for Chrome) only to wake the phone; the payload is end-to-end encrypted to the phone's key and keys/subscriptions stay on your machine. Pairing tokens live in engine memory (a restart un-pairs phones; create a new code).
- **Locked down**: `/api/local-session` (which hands out the workspace token) now answers only loopback connections — a request arriving over the LAN address gets `403`. Phone endpoints require the phone token (`x-phone-token`) issued by the one-time pairing code.

### Away from the laptop (no external server of ours)

The engine is still the only server — but you can reach it from outside your home Wi-Fi in two private ways, and the Pair phone modal picks the best link automatically for the QR code:

1. **Tailscale (recommended, free private VPN):** install Tailscale on the laptop and the phone, sign in to your own tailnet, then open **Pair phone** again. The engine detects the `100.x.y.z` Tailscale address and adds a **Remote link · Tailscale** — the QR now works from anywhere (mobile data included) with no ports opened and no server code. It is still your laptop serving your phone directly (end-to-end WireGuard).
2. **HTTPS tunnel / reverse proxy:** run any tunnel you control (`cloudflared tunnel --url http://127.0.0.1:8787`, ngrok, Caddy with a local cert …) and start the engine with `PUBLIC_URL=https://your-tunnel-host`. The QR and links then use that HTTPS origin — which also gives you a **secure context**, so the service worker registers and **real system notifications** work on the phone. Once the page is on HTTPS, the phone also offers **Enable background push (closed-tab alerts)** — subscribe, then tap **Send push test** to confirm alerts arrive with the tab closed.

`POST /api/phone/pair` now returns `{ urls (best first: public → Tailscale → LAN), lanUrls, tailscaleUrls, publicUrls, publicUrl, ips, tailscaleIps }`; the modal shows each group separately and only shows the “Away from the laptop?” hint when no remote link exists yet. The `/api/phone/*` routes already allow cross-origin calls, and the SSE stream works through both Tailscale and an HTTPS tunnel. When you are away, the same phone page gives you live view + approvals + **sending prompts to your agents** — the agents keep working on your laptop; the phone is just the remote control.

---

## Android app (optional — closed-app alerts without any cloud)

![Android app](docs/android.png)

The browser phone page needs the tab open on plain Wi-Fi HTTP. The native app is the fully local answer: it runs a **foreground service** (`specialUse`) that polls your engine every 3 seconds and posts real Android notifications — no FCM, no Web Push relay, no account, no cloud. A quiet ongoing notification ("Watching <workspace> · 45% · 2 waiting · 3 agents") keeps the service alive; alerts use a separate high-importance channel with vibration and lock-screen visibility.

**What it does**

- **Pair in seconds**: open **Pair phone** in the dashboard, install the APK from the GitHub release (`v1.0.0` → `CommandCenter-android-1.0.0.apk`), then tap the Android app deep link (`commandcenter://pair?base=...&code=...`) or enter the engine URL + 6-character code. On an emulator use `http://10.0.2.2:8787` (or `adb reverse tcp:8787 tcp:8787` and `http://127.0.0.1:8787`).
- **Same phone page, native shell**: the app renders `/phone` in a hardened WebView (same-origin navigation only, external links open the browser) and reads the phone token from private app prefs through a small JS bridge (`CCNative`) instead of browser storage. A native **Android app 1.0.0** card inside the page shows background watching status and has **Pause watching / Resume watching**, **Enable notifications** and **Unpair app** (two-tap confirm).
- **Native alert types** — compared against a persisted snapshot every 3 s, so nothing is replayed after a restart:
  - agent needs your input (permission requests show **Approve** and **Deny** actions directly on the notification — tapping one resolves the decision via the engine and the waiting agent continues; questions open the app),
  - agent replied (`reply_message` thread note), agent acknowledged your prompt (with its note),
  - project reached 100%,
  - agent paused by rate limit (with the agent's message),
  - working/waiting agent stopped checking in for 5+ minutes.
- **Background & closed**: tested with the app sent to the home screen; the foreground service keeps polling and notifications arrive. Battery-optimisation whitelisting is recommended on aggressive OEM skins. Android may restart the service (`START_STICKY`); the snapshot is persisted so transitions are not duplicated or lost.
- **Permission + offline + expiry handling**: Android 13+ notification permission is requested once (and re-requested from the card if denied); a branded **"Can't reach your engine"** page with Retry appears when the laptop is asleep/offline, and the service shows "Reconnecting to engine…" in its ongoing notification. If the engine restarts (phone tokens are in-memory), the service posts a **"Pairing expired"** notification whose tap opens the native pair screen ready for a fresh code.
- **Security**: the token is only sent to the engine URL you paired with; cleartext HTTP is allowed for local/Tailscale engines (use `PUBLIC_URL` HTTPS if you tunnel); WebView file/content access is disabled, safe browsing enabled, JS bridge limited to `CCNative` methods (no token logging).

![Android pair screen](docs/android-pair.png)

**Build from source** (JDK 17+, Android SDK platform 35 + build-tools):

```bash
cd android
./gradlew assembleRelease        # Windows: gradlew.bat assembleRelease
# → android/app/build/outputs/apk/release/app-release.apk
```

Release builds use a local key when `android/keystore.properties` exists (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`; both the keystore and properties file are gitignored) and otherwise fall back to the debug key, so a fresh checkout still produces an installable APK. `gradlew assembleDebug` also works. The app is pure Android framework Java (~1,300 lines, no AndroidX/Material dependencies), minSdk 26, targetSdk 35.

**Verified on an Android 14 emulator**: `tests/e2e/android.e2e.mjs` installs the release APK, pairs via deep link through `adb reverse`, checks the foreground service, then with the app in the background triggers all six alert types and asserts each notification (including `actions=2` on the permission notification), unpairs through the page UI and checks the service stops, restarts the engine to verify the "Pairing expired" notification, and opens the repair screen. The foreground-service type was also smoke-tested on the Android 15 emulator. Run it locally with:

```bash
ANDROID_SERIAL=emulator-5554 node tests/e2e/android.e2e.mjs   # optional; needs a booted emulator/device
```

---

## Teams, goals & swarm mode (many agents, one project)

Vibe-coding with several agents usually means telling each one what to do and keeping them out of each other's way. Team mode turns that into one flow: **put every live agent on one project, type the goal, and let them divide the tasks.**

**1. Gather every agent into one project**

- On the Project page the **Team** panel lists live sessions on the project with their role, status, current task, last check-in and the ready task pool. **Gather all N live sessions** moves every other live session (unassigned or mid-work on another project) onto this project in one click; **Add agents** lets you pick individual sessions.
- Moving a session releases any in-progress task it held on its old project back to that project's todo pool (and logs `Returned to pool: …`), so nothing is lost or left orphaned. The first member becomes **coordinator**; use **Lead** / **Remove** / **Swarm mode** toggle on the panel (or `POST /team/mode`, `/team/assign`, `/team/remove`).
- Sessions stay ordinary MCP sessions: `join_team` (project, sessionId, role) does the same from an agent, and `team_status` returns coordinator, members, other live sessions, ready tasks and task counts.

**2. Add a goal — from the dashboard or the phone**

- **Dashboard:** the **Add a goal for the team** box in the Team panel (goal title + details). With **Dispatch team** checked (default) one click adds the goal and dispatches the team; unchecked adds the goal only. **Phone:** the **Add a goal for the team** card does the same remotely through `POST /api/phone/goals`. **Agents:** the `add_goal` MCP tool records a goal discovered during work.
- User goals are first-class (`goals.source = "user"`). They survive a later `submit_plan` (which only replaces plan goals), and a plan goal with the same title reuses the user goal instead of duplicating it. Goals with no tasks yet are shown under **Awaiting breakdown** in the Team panel.

**3. The team divides the work by itself**

When a goal is dispatched, the engine queues targeted prompts (session-specific, not broadcast):

- **Coordinator prompt** — names the goal id, project and team; tells the coordinator to call `get_project`, break the goal into 2–8 small non-overlapping tasks with `add_task` (`goal: <goal id>`, description, acceptance criteria, weight), **not** to call `submit_plan` once work exists, then `post_update` the plan and `claim_next_task` for themselves.
- **Worker prompts** — every other team member is told the coordinator is splitting the goal and to call **`claim_next_task` with `waitSeconds: 90`**: it long-polls while tasks are being created and returns the moment a runnable task exists.

`claim_next_task` is the heart of the division of labour:

- picks a `todo` task whose dependencies are finished (unowned first, then plan order; optional `goalId` filter),
- claims it **atomically** with a conditional SQLite `UPDATE … WHERE status = 'todo'` (two agents can never take the same task), sets the owner, links the task to the session, heartbeats the session as working, logs `task_started`, and returns the task description + acceptance criteria + next steps,
- if you already hold an in-progress task it returns `alreadyClaimed: true` with that task instead of taking a second one,
- when nothing is ready it waits up to `waitSeconds` (max 120) and then returns `claimed: false` with a concrete reason (`no_tasks`, `tasks_blocked`, `nothing_todo`, …).

After finishing, the agent calls `complete_task` with evidence and then `claim_next_task` again; blocked or mis-prioritised work goes to a teammate with **`handoff_task`** (`toSessionId` → ownership moves, the target gets a prompt with the handoff note, the busy-target guard returns 409) or back to the pool (omit `toSessionId`). `team_status` / `get_project.team` show who owns what at any time. Activity records `goal_added`, `team_gathered`, `team_joined`, `team_dispatched`, `task_started` (claimed), `task_handed_off`, `task_released`, `task_reopened` (released by move/remove).

**4. Control the team while it works**

- The Project **Prompt the agents** composer now has a target selector: send to **All agents on this project** or to one teammate (for example, the coordinator). The Team panel's **Prompt** button pre-selects that agent. Prompts land in the agent inbox and show delivery + ack state, same as the phone.
- **Swarm mode** can be toggled on/off from the Team panel; with it on, the Team panel gets the *Swarm mode* pill and new goals keep dispatching automatically. If a project has no team when a swarm goal is added, **all live sessions are auto-gathered** first (`autoGathered: true`).
- If no agent is connected at all, the goal is still saved and the UI tells you to connect an agent.

```text
Dashboard / phone:  Add goal "Ship team chat"  [Dispatch team ✓]
        │  POST /api/projects/:slug/goals  (or /api/phone/goals)
        ▼
Engine: add goal → ensure team (auto-gather if empty) → pick coordinator → queue prompts
        ├── coordinator: add_task × N (goal = goalId) → claim_next_task
        └── workers:     claim_next_task(waitSeconds 90) ──long-poll──▶ atomic claim
Agents: work → heartbeat → complete_task(evidence) → claim_next_task again …
        └── handoff_task(toSessionId) or release to pool when blocked
```

---

## Honest AI audit, goal checklist & sub-agents (v1.0.0)

![Honest AI audit](docs/audit.png)

### Honest AI audit — use the agent's own AI to check reality

Claimed status is what agents say; **Audited %** is what an agent's own AI found when it actually inspected the work. The platform never accepts a self-reported total: `submit_audit` takes **per-task** honest percentages and findings, and the engine computes the weighted audited % from task weights.

- **Run it**: on any project's **Honest AI audit** panel click **Run first AI audit / Run AI audit** (optionally pick the auditor agent; default auto-picks coordinator → idle member → working member → any live non-rate-limited session). Or use the phone's **Run honest AI audit** button, `POST /api/projects/:slug/audit/request`, or an agent calling `request_audit`. The engine queues a detailed prompt: inspect the repo/files/tests/build, be skeptical, do not trust notes, report honest per-task numbers.
- **What the auditor submits** (`submit_audit` MCP tool or `POST /api/projects/:slug/audit`): `summary` + one item per **active** task with `taskId`, `verdict` (`verified` / `done` / `partial` / `not_done` / `blocked`), `percentDone` 0-100, `findings` (what it actually checked, what is fake/missing) and `evidence` (file/test/output refs). Missing tasks are rejected; `done`/`verified` are forced to 100 and `not_done` to 0. The op is read-only — auditors don't mark tasks done or delete work.
- **What you see**: **Audited %** big score, **Audited vs Claimed** bars and delta (e.g. `-23.3 pts vs claimed 100%`), **N/M tasks really done**, **K over-claimed** (tasks marked done/verified whose honest score is below 100), open to-do count, per-task verdicts with findings/evidence, audit history, and a **Fresh / Stale** badge. Any task/goal added or changed after the audit makes it **Stale** with the exact reason (`1 task changed or added since the audit`) until you re-run it. Overview has an **Honest AI audit strip** aggregated across projects (audited % vs claimed, projects audited/stale, tasks really done, over-claimed, last auditor). `get_project` includes a compact `audit` block; `get_audit` returns full details + history.
- **Data**: migration 0007 adds `project_audits` (auditor session + agent, summary, claimed/verified/audited %, tasks total/done, over-claimed count, per-task items JSON, created_at) and `goals.priority`, `goals.target_date`, `agent_sessions.parent_session_id`, `agent_sessions.role`.

### Goal checklist, priority & target date

- The **Add a goal for the team** box (dashboard) and phone card now accept **priority** (low / normal / high), **target date**, and an optional **checklist** (one line per task). Every checklist line becomes a real todo task for that goal immediately, so readiness, progress and the team task pool update at once; `add_goal` over MCP accepts the same fields (`checklist`, `priority`, `targetDate`).
- With **Dispatch team** on, the coordinator prompt says the checklist already exists and must not be duplicated; worker prompts tell teammates the checklist is ready to claim with `claim_next_task` right away. Goal cards show priority/target-date/added-by-you badges and Progresses/awaiting-breakdown lists show priority/due date.

### Sub-agents & parallel helpers

- **`link_subagent`** (MCP): pass `childSessionId` to link an existing live session, or `agent` (+ optional `project`, `taskId`, `role`, `note`) to register a new tracked sub-agent session. A todo task given to a sub-agent is atomically claimed and started for it; linking a busy/invalid target or creating a cycle is rejected with a clear 409/400. The stdio wrapper fills `parentSessionId` automatically.
- **Sub-agent processes**: set `CC_PARENT_SESSION_ID=<parent session id>` and `CC_AGENT_ROLE=subagent` (or call `register_session` with `parentSessionId` / `role`). Sub-agents inherit the parent's project when none is given.
- **Visibility**: the Agents page shows sub-agent cards with a `↳ Sub-agent of <parent>` chip and accent border and parent cards with `N sub-agents`; the Team panel nests them under their parent and shows sub-agent counts in the roster and header; `list_sessions` / `get_project.team` include `parentAgent`, `parentSessionId`, `subagentCount`, `isSubagent`; session summaries include `subAgents`. `heartbeat_session` with the child sessionId keeps a tracked child live (and marks it working).

## Companion CLI (`command-center`)

The same npm package ships a terminal companion for agentic engineers who live in the shell. `command-center` with no arguments still starts the local engine; subcommands talk to it over HTTP using the local token (`/api/local-session`, or `CC_TOKEN` / `CC_URL`):

```bash
command-center                        # start the local engine (same as npm run dev)
command-center status                 # workspace summary: project bars, sessions, approvals, open prompts
command-center sessions               # live agent sessions
command-center watch                  # follow new activity + approval requests live (Ctrl+C to stop)
command-center prompt "Finish the tests and report evidence" --project taskflow
command-center prompt "Pause" --session sess_abc123
command-center messages               # sent prompts with status + agent notes
command-center approve <decisionId> "go ahead"   # or: deny <id> [note]  ·  answer <id> "text"
command-center spawn taskflow         # print a ready-to-paste handoff prompt for a new agent session
command-center install                # auto-add the Command Center MCP to detected local agent configs
command-center doctor                 # check node version, engine reachability, token and workspace
```

- **`install`** scans for existing configs of OpenCode, Claude Code, Cursor, Windsurf, Antigravity, Gemini CLI, Qwen Code, Qoder, Kiro, Cline, Junie, Warp, Factory Droid, Devin CLI, Kimi Code CLI, OpenHands, Amp, Crush, Zed, Kilo Code (JSON/JSONC) and Codex CLI (TOML), adds the `command-center` stdio server (`npx -y command-center-agent-mcp`) if missing, **backs up every file it edits** (`*.bak-command-center-<timestamp>`), and never overwrites an existing `command-center` entry. `--dry-run` previews the changes; `--all` also reports configs that were not found.
- `prompt`, `messages`, `approve/deny/answer`, `spawn` and `watch` use the same REST API and message queue as the dashboard and phone, so everything stays in sync.

---

## How progress works (and why agents can't inflate it)

1. A project starts in **planning** with only a brief.
2. An agent calls `get_project`, reads the brief, then `submit_plan` with goals and weighted tasks (description, acceptance criteria, weight, rough estimate). The plan locks once work starts; later work is `add_task`.
3. Task states: `todo → in_progress → blocked / done`. `done` requires a summary and **at least one evidence item**. `reopen_task` sends work back to `todo`.
4. `percent` = weighted `done + verified` ÷ total active weight; `verifiedPercent` = weighted `verified` ÷ total. `cancelled` is excluded. **No tool accepts a percentage.**
5. Project status is derived: `planning` / `active` / `complete`. Never set by an agent.
6. Every progress-changing action writes a **snapshot** (`progress_snapshots`); trend charts come from those snapshots (portfolio-wide on Overview, per project on the Project page).
7. `verify_task` (reviewer agent) or **Mark verified** (human) promotes claimed → verified. Evidence is a pointer until a human or local verifier checks it — claimed and verified stay separate for that reason.
8. **Evidence checks (local engine):** when the project has a `repoPath`, a human **Mark verified** first runs `verifyEvidence()` (`src/core/verify.ts`): `commit` evidence must resolve with `git cat-file -e <hash>^{commit}` in that repo, `file` evidence must exist inside the repo (traversal rejected), `test`/`url`/`note` evidence is marked skipped (never executed). Any failing check returns `409` with per-item results; `force: true` overrides with a note.
9. **Task dependencies:** plan tasks may carry a `key` and `dependsOn: [keys]`. The server rejects unknown keys, self-references and cycles; dependent tasks stay out of `nextActions` and `start_task` refuses with a 409 until prerequisites are done/verified/cancelled.
10. **Migrations & transactions:** schema changes run through `MIGRATIONS` in `src/store/schema.ts` with a `schema_migrations` table (idempotent; legacy DBs upgrade in place). Multi-step writes (`submit_plan`, `start_task`, `complete_task`, `verify_task`, `reopen_task`, `cancel_task`, `deleteProject`) are wrapped in `store.transaction()` — real `BEGIN / COMMIT / ROLLBACK` on SQLite.

---

## MCP tools (33)

`list_projects`, `create_project`, `get_project`, `get_progress`, `submit_plan`, `add_task`, `start_task`, `complete_task`, `verify_task`, `block_task`, `reopen_task`, `post_update`, `request_permission`, `check_decision`, `wait_for_decision`, `get_inbox`, `wait_for_inbox`, `reply_message`, `ack_message`, `register_session`, `heartbeat_session`, `report_rate_limit`, `end_session`, `list_sessions`, `add_goal`, `join_team`, `team_status`, `claim_next_task`, `handoff_task`, `submit_audit`, `get_audit`, `request_audit`, `link_subagent`.

Notes: `create_project` accepts optional `repoPath` (absolute local repo path for evidence checks); `submit_plan` tasks accept optional `key` + `dependsOn`; `wait_for_decision` long-polls a permission for up to 120 s and returns the moment the user answers on the dashboard or phone; **`get_inbox`** returns user prompts sent from the dashboard/phone (un-acked prompts repeat as reminders; each call marks pending → delivered), **`wait_for_inbox`** long-polls up to 120 s and returns the moment a new prompt arrives, **`reply_message`** posts a structured agent reply/update on a prompt without closing it (thread note + activity event; own REST endpoints too), **`ack_message`** marks a prompt done with an optional note shown to the user; the stdio wrapper auto-fills `sessionId` for the inbox and team tools (`join_team`, `claim_next_task`, `handoff_task`) so prompts and work attach to the right session; **`add_goal`** adds a goal without resetting the plan, **`join_team`** joins the project team and returns the brief + open tasks, **`team_status`** returns coordinator, roster, other sessions and the ready task pool, **`claim_next_task`** atomically claims the next runnable task (unowned first, `goalId` filter, long-polls up to `waitSeconds` ≤ 120, `alreadyClaimed` when you hold a task), and **`handoff_task`** reassigns an in-progress task to a teammate (queues a prompt) or releases it to the pool. **`submit_audit`** records an honest AI audit (per-task verdict + percentDone + findings + evidence; platform computes weighted Audited %), **`get_audit`** returns latest audit/history/staleness/gaps, **`request_audit`** queues a detailed audit prompt to a live agent (auto-picked or `auditorSessionId`), and **`link_subagent`** links/registers helper sessions under the caller (`parentSessionId` auto-filled; optional project/taskId/role/note). `register_session` accepts `parentSessionId` + `role`, and the stdio wrapper reads `CC_PARENT_SESSION_ID` / `CC_AGENT_ROLE` and auto-fills `sessionId` for `submit_audit` and `parentSessionId` for `link_subagent`. There are 33 tools and a contract test asserts the agent setup prompt names every one of them.

Endpoint: `POST <engine>/mcp`, `Authorization: Bearer <workspace token>`, `Content-Type: application/json`. Stateless Streamable HTTP MCP with JSON responses; `GET /mcp` returns 405 (no SSE stream). The `initialize` response carries instructions covering the whole workflow including sessions and rate limits.

**Harness config examples** (the Connect agents page generates these with your URL/token):

```bash
# Claude Code
claude mcp add --transport http command-center http://127.0.0.1:8787/mcp \
  --header "Authorization: Bearer <token>"
```

```json
// OpenCode — opencode.json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "command-center": {
      "type": "remote",
      "url": "http://127.0.0.1:8787/mcp",
      "headers": { "Authorization": "Bearer <token>" },
      "enabled": true
    }
  }
}
```

For stdio-only harnesses: `npm run build:bridge` then register `node dist/bridge.mjs` with `CC_URL` and `CC_TOKEN` in its environment (run it directly, not via `npm run`, whose banner corrupts stdio).

---

## Publishing (npm package + Vercel dashboard)

Everything is built and packed; only the account credentials are needed to publish.

> Naming: the original name `command-center-mcp` is already used on npm by an unrelated package (v0.11.0), so this package is published as **`command-center-agent-mcp`**. The stdio MCP bin matches the package name (`npx -y command-center-agent-mcp`); the engine bin is `command-center`.

**npm (`command-center-agent-mcp`)** — needs an npm account/token that may publish the package:

```bash
npm login                           # or: npm config set //registry.npmjs.org/:_authToken=...
npm publish --access public         # prepack builds web/ + dist/mcp.mjs + dist/local.mjs
```

The tarball contains `dist/mcp.mjs` (bin `command-center-agent-mcp`), `dist/command-center.mjs` (bin `command-center` — engine + CLI companion, starts `dist/local.mjs`), `dist/local.mjs`, `dist/bridge.mjs`, the built dashboard (`web/dist`, including `phone.html`), README and LICENSE. After publishing, agents install the MCP with `npx -y command-center-agent-mcp`, and the engine can be started directly with `npx -y -p command-center-agent-mcp command-center`.

**Vercel (`web/`)** — needs a Vercel account/token linked to the project:

```bash
cd web
npx vercel --prod                   # or connect the repo in the Vercel dashboard with Root Directory = web
```

- No environment variables are required (the dashboard talks to `http://127.0.0.1:8787`).
- `web/vercel.json` sets `buildCommand`, `outputDirectory`, and security headers (CSP, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy).
- **Only static dashboard code is deployed.** No API routes, no database, no user data ever go to Vercel.
- After the first deploy, set `DASHBOARD_ORIGIN=https://your-project.vercel.app` (or `ALLOW_VERCEL_APP=0` plus that origin) on the engine if you want to narrow which website may auto-connect.

---

## REST API

All routes except `/health`, `/api/bootstrap`, and `/api/local-session` require `Authorization: Bearer <workspace token>`.

| Method + path | Purpose |
| --- | --- |
| `GET /health` | Liveness |
| `POST /api/bootstrap` | Create workspace + token (`x-bootstrap-secret`) |
| `GET /api/local-session` | Local engine only: returns this machine's token/workspace to allowed origins |
| `GET /api/overview` | Totals (incl. sessions), project summaries, pending decisions, blocked tasks, recent activity, daily activity, portfolio history, sessions payload |
| `GET /api/progresses` | Progress board: overall totals + per project progress, per-goal progress, sessions, pending counts |
| `GET /api/sessions` | Session list + summary (`?project=&includeStopped=1`) |
| `GET /api/projects/:slug` | Full detail + 14-day `history` + project `sessions` |
| `POST /api/projects` | `{ name, slug?, brief? }` |
| `GET /api/projects` | Project summaries |
| `GET /api/activity` | Cross-project events (`?project=slug&limit=200&offset=0`) → `{ events, total, offset, limit, hasMore }` |
| `GET /api/search` | `?q=` → matching projects + task titles/descriptions (sidebar search) |
| `GET /api/export` | Full JSON export (workspace, projects, goals, tasks, decisions, sessions, events) |
| `GET /api/stream` | Server-Sent Events: `revision` events whenever workspace state changes (dashboard auto-refreshes; polling stays as fallback) |
| `PATCH /api/projects/:slug` | `{ name?, brief?, repoPath? }` — edit project metadata |
| `DELETE /api/projects/:slug` | Delete a project and all its goals/tasks/snapshots/events/decisions/sessions |
| `POST /api/projects/:slug/tasks/:taskId/cancel` | Cancel a todo/in-progress/blocked task `{ reason? }` (excluded from progress) |
| `POST /api/decisions/:id/resolve` | `{ status: approved\|denied\|answered, response? }` |
| `POST /api/projects/:slug/tasks/:taskId/verify` | Human verification `{ note?, force? }` — with a `repoPath`, evidence is checked first (`409` + `checks` on failure) |
| `POST /mcp` | MCP JSON-RPC endpoint (33 tools) |
| `POST /api/phone/pair` | Dashboard only (workspace token): creates a 6-char single-use code (10 min) + links: `urls` (best first: `PUBLIC_URL` HTTPS → Tailscale → LAN), `lanUrls`, `tailscaleUrls`, `publicUrls`; the QR code is rendered client-side |
| `POST /api/phone/claim` | Phone page: exchanges the code for a phone token (`x-phone-token`) |
| `GET /api/phone/state` | Phone only: compact state (summary, projects, pending decisions, rate limits, sessions, activity) |
| `POST /api/phone/decisions/:id/resolve` | Phone only: `{ status, response? }` - same effect as resolving in the dashboard |
| `GET /api/messages` | Recent user prompts with status (`pending` / `delivered` / `done`), `ackNote`, project + agent |
| `POST /api/messages` | `{ body, project?, sessionId? }` - send a prompt/instruction to agents (workspace token; also used by the dashboard) |
| `POST /api/messages/:id/replies` | `{ body }` - structured agent reply on a prompt (thread note, prompt stays open; same as `reply_message`) |
| `GET /api/projects/:slug/team` | Team view: members + roles + coordinator, other live sessions, ready task pool and task counts (also embedded as `team` in `GET /api/projects/:slug`) |
| `POST /api/projects/:slug/team/assign` | `{ sessionId, role? }` - move a live session onto this project team (releases old in-progress task; first member becomes coordinator) |
| `POST /api/projects/:slug/team/remove` | `{ sessionId }` - remove from team (returns any held in-progress task to the pool), reassigning coordinator if needed |
| `POST /api/projects/:slug/team/gather` | `{ onlyUnassigned? }` - move every other live session into this project |
| `POST /api/projects/:slug/team/mode` | `{ teamMode, coordinatorSessionId? }` - toggle swarm mode and/or set the coordinator |
| `POST /api/projects/:slug/goals` | `{ title, description?, priority?, targetDate?, checklist?, swarm?, coordinatorSessionId? }` - add a user goal (optional priority/target date/checklist tasks, created immediately) and with `swarm: true` dispatch the team; auto-gathers all live sessions if the project has no team |
| `POST /api/phone/goals` | Phone only: `{ project, title, description?, priority?, targetDate?, checklist?, swarm? }` - add a goal + checklist + optional dispatch from the paired phone (default dispatch on) |
| `GET /api/projects/:slug/audit` | Latest honest AI audit + history + current claimed/audited comparison + stale reasons (also embedded as `audit` in `GET /api/projects/:slug`) |
| `POST /api/projects/:slug/audit/request` | `{ sessionId? }` - queue the honest audit prompt to a live agent (auto-picked if omitted) |
| `POST /api/projects/:slug/audit` | Submit an audit (`summary`, `items[]` with taskId/verdict/percentDone/findings/evidence) — same as `submit_audit` |
| `POST /api/phone/audit` | Phone only: `{ project, sessionId? }` - request an honest AI audit from the phone |
| `GET /api/phone/push/key` | Phone only: VAPID public key + active subscription count for this workspace |
| `POST /api/phone/push/subscribe` | Phone only: store a browser push subscription (`endpoint` + `keys.p256dh` + `keys.auth`) |
| `POST /api/phone/push/unsubscribe` | Phone only: remove a subscription by `endpoint` |
| `POST /api/phone/push/test` | Phone only: send a test Web Push to this workspace's subscriptions (returns `{ sent, removed, failed }`) |
| `POST /api/phone/messages` | Phone only: `{ body, project?, sessionId? }` - send a prompt from the paired phone (source `phone`) |
| `GET /api/phone/stream` | Phone only: SSE `revision` stream (600 ms tick) for near-instant phone updates (fetch streaming with `x-phone-token`) |

---

## Repo layout

```
src/
  core/        types, progress math, zod schemas, verify.ts (local-only evidence checks)
  core/ops/    base.ts, projects.ts (board), tasks.ts (plan/add/start/complete/verify/block/reopen/cancel/update),
               decisions.ts (request/check/wait/resolve), history.ts, overview.ts, sessions.ts, workspace.ts
               (search/export/prune) — ops.ts is a barrel re-exporting all of them
  store/       SqlStore + SqliteDriver (node:sqlite, real transactions), MIGRATIONS + schema_migrations
  http/        Hono REST app (SSE stream, body limits, PNA/CORS), stateless MCP handler + 33 tools
  cli/         command.ts (command-center CLI companion: start/status/sessions/watch/prompt/messages/approve/deny/
               answer/spawn/install/doctor), bridge.ts (raw stdio → remote MCP), mcp.ts (auto-install stdio MCP)
  local.ts     local engine entry (auto workspace, /app static, branded landing, /phone routes, LAN binding)
  local-page.ts  branded HTML for http://127.0.0.1:8787/
  phone.ts     phone pairing codes, phone tokens, phone state builder (projects, sessions, pending approvals, messages)
  push.ts      Web Push (VAPID) service: local key/subscription JSON files, encrypted delivery, prunes 404/410 endpoints
  push-monitor.ts  background diff of phone-visible state → push on approval, rate limit, 100%, reply, ack, stale agent (seeds silently)
  core/ops/messages.ts  user prompts for agents: send/queue, per-agent inbox (repeat until acked), long-poll wait, thread replies, ack + activity events
  core/ops/team.ts      teams & swarm: getTeamView, assign/remove/gather/setTeamMode, addGoal (+ coordinated dispatch prompts),
  core/ops/audit.ts     honest AI audit: getAuditView (latest/audit vs claimed/stale), requestAudit (queue prompt to live agent),
                        submitAudit (validates every active task, computes weighted Audited %, over-claimed count), compactAudit
                        claimNextTask (atomic claim + long-poll + held task), handoffTask (to teammate or release), joinTeam
web/src/
  App.tsx      shell, sidebar (project + task search), top bar (Live chip, Jump to palette, Pair phone, Copy prompt), Pair phone modal also exposes the Android deep link (commandcenter://pair?base=…&code=…) + APK note.
               routing, polling + SSE live tick
  hooks.ts     useContainerWidth (chart sizing), useLiveTick (SSE revision subscription)
  ErrorBoundary.tsx  recoverable crash screen instead of a blank page
  CommandPalette.tsx  Ctrl K palette: views, projects, task search (/api/search) and quick actions
  harnesses.ts  verified MCP setup catalog for 83 clients — coding agents, IDEs, cloud agents and chat apps (where, how, stdio snippet, remote snippet, notes, docs link)
  visuals.tsx  AgentAvatar (gradient initials + status dot), Sparkline, MiniStack, ClaimBar, Equalizer, seriesFromHistory
  views.tsx    barrel re-exporting the page modules below
  views/       shared.tsx, Overview.tsx (visual KPIs + project cards with ring/goal bars/sparkline),
               Project.tsx (TeamPanel + List/Board toggle + Task mix click-to-filter + Prompt composer with all/team-member target + Copy task prompt),
               TeamPanel.tsx (roster + nested sub-agents/coordinator, gather all, add-agents modal, per-agent Prompt, goal composer with priority/target date/checklist + Swarm dispatch, awaiting-breakdown goals),
               AuditPanel.tsx (Honest AI audit: audited score vs claimed delta, bars, tasks really done/over-claimed, auditor picker + Run AI audit, per-task findings/evidence, Fresh/Stale, history),
               TaskBoard.tsx (Kanban columns + Mark verified),
               Agents.tsx (avatar cards + reset countdown + Connected status + quiet-sessions collapse + stale health banner),
               Inbox.tsx, Activity.tsx (full-text search + saved filter chips + last-filter restore), Connect.tsx (83-client picker), ConnectHome.tsx, States.tsx
  charts.tsx   CompletionChart (zoomable/pannable: wheel + pinch zoom around cursor, drag pan, double-click, buttons, keyboard, adaptive time ticks, clipped paths, hover tooltip), Ring, StatusBars (hover), ActivityBars (hover), SegmentedProgress (hover)
  ui.tsx       cards, decision cards, task rows, goal card with ring, edit-project modal, copy blocks
  agentPrompt.ts  universal one-paste setup prompt
  router.ts / icons.tsx / utils.ts / types.ts / api.ts
  styles.css   design system + animations

Overview API note: each project summary also carries `goals` (per-goal percent/verified/taskCount) and `trend` (16-point claimed/verified sparkline resampled from snapshots since project creation), computed in `src/core/ops/overview.ts` + `historyToTrend`.
web/public/phone.html  self-contained phone companion page (pair, live view, approvals, alerts, prompt composer + quick chips + reply threads, goal composer with priority/target date/checklist + Run honest AI audit, Web Push controls, QR auto-pair, background keep-alive, optional Android native bar via window.CCNative)
web/public/phone-sw.js  service worker: Web Push display, notification click → phone page, service-worker ready on HTTPS/localhost
web/public/phone.webmanifest + phone-icon-*.png  Add to Home Screen manifest and icons
android/         native Android app (pure framework Java, Gradle wrapper, minSdk 26 / target 35):
  app/src/main/java/dev/agenticpros/commandcenter/  MainActivity.java (pair screen, WebView phone shell,
                 CCNative JS bridge, commandcenter://pair + /phone deep links, permission + offline + repair flows),
                 WatchService.java (foreground specialUse polling service, persisted snapshot diffing, native
                 cc_alerts notifications with Approve/Deny actions, cc_watch ongoing card, pairing-expired flow)
  app/src/main/res/  dark pair layout, drawables, adaptive launcher icon, network security config
  app/build.gradle + build.gradle + settings.gradle + gradlew(.bat) + gradle/wrapper/  release build (local key via gitignored keystore.properties, debug-key fallback)
scripts/seed.ts   end-to-end demo seeder (uses the local engine workspace when present)
tests/            25 unit/integration tests: progress, full loop, create_project, overview/history,
                  sessions/rate limits, local-session origins, migrations (0001-0007), dependencies,
                  edit/search/cancel/export/delete/pagination, evidence checks, wait_for_decision,
                  prompt↔tool contract (all 33 tools mentioned), prompt thread lifecycle (get_inbox / wait_for_inbox /
                  reply_message / ack_message + REST replies + activity search), team swarm (gather + release old task, swarm goal dispatch + targeted prompts, atomic claim_next_task + held task + long-poll, handoff/busy guard/release, add_goal, team mode/remove, submit_plan preserving user goals), goal features (priority/target date/checklist tasks/swarm prompts), honest AI audit (weighted audited %, over-claimed, missing task rejection, staleness, request prompt, overview rollup), sub-agents (link/register/cycle guard/task claim/hierarchy counts), Web Push service
                  (VAPID keys, subscription persistence, delivery payload, 410 prune) + push monitor (approval, reply, ack,
                  stale agent, completion, rate limit; silent seed; no duplicate pushes), harness catalog (83 clients,
                  installable snippets, prompt coverage), stdio MCP wrapper integration
tests/e2e/        Playwright browser flows on throwaway engines (npm run test:e2e):
                  landing.e2e.mjs (separate landing site: static HTML/link/asset/33-tool contract, hero claimed/audited deck + re-run animation, approval approve/deny/replay, clipboard copy + live region, one-click main-app CTA opens the stubbed main URL, tour tabs click + keyboard, tool category/search + "/" shortcut, FAQ accordion, count-up stats, lazy images, scroll spy, mobile 390px + tablet 820px layout/menu/overflow, reduced motion, skip link),
                  phone.e2e.mjs (pair modal QR code, manifest/icons/service worker, background keep-alive + test
                  alert, prompt from phone → wait_for_inbox → reply_message thread + ack_message → phone updates via SSE, goal composer from phone → POST /api/phone/goals,
                  secure-context system notifications: permission remembered, service worker ready, "System notifications
                  are activated" test notification actually shown, Web Push subscribe stubbed + persisted on the engine +
                  Send push test button round-trip, approval from phone → wait_for_decision, 100% alert),
                  desktop.e2e.mjs (first-visit setup modal, range selector, graph zoom (wheel, zoom buttons, drag pan, double-click, keyboard + reset), KPI/project visuals, Ctrl K command palette,
                  task search, cancel task, activity filter + full-text search + saved filter chips + last-filter restore,
                  edit project, Copy task prompt handoff, Project prompt composer (all + targeted member) → agent inbox → reply thread + ack shown, Team panel (gather all, add agent modal, per-agent prompt, add goal with priority/target/checklist + swarm dispatch prompts, swarm toggle), Honest AI audit panel (request prompt → submit_audit → audited % vs claimed, over-claimed finding, stale after task change) + Overview audit strip, sub-agent hierarchy on Team/Agents,
                  List↔Board toggle, Task mix click-to-filter, evidence pass for file/commit + 409 failure, delete project,
                  SSE live refresh, stale-agent health banner + recovery, pin/unpin project across reload, Team/swarm flow, Connect-page
                  83-client catalog, companion CLI status/prompt/messages/spawn/doctor), run-all.mjs; android.e2e.mjs (optional Android emulator/device e2e: install release APK, deep-link pair, foreground service, background native notifications for all six alert types with Approve/Deny actions, UI unpair, pairing-expired repair flow)
Source: https://github.com/geethudinoyt/agenticpros
landing/         separate static marketing website (plain HTML/CSS/JS, no build step) — live at https://getcommandcenter.vercel.app
  index.html, styles.css, app.js  full product story, interactive audit deck + approval demo, 33-tool explorer, tour tabs, FAQ
  assets/shots/*.webp             real product screenshots from a throwaway demo engine (tokens redacted; never the real workspace)
  assets/fonts/*.woff2 + fonts.css  self-hosted Instrument Sans / Instrument Serif / JetBrains Mono (latin subsets, OFL)
  og.png (1200x630), favicon.svg, favicon-32.png, apple-touch-icon.png, robots.txt, sitemap.xml, vercel.json (static + CSP/caching)
web/vercel.json   build config + CSP/security headers
docs/             screenshots
```

## Known limitations

- **Self-reported sessions & rate limits.** The engine trusts what agents send via `register_session` / `heartbeat_session` / `report_rate_limit`; it cannot read provider quota counters. Stale sessions (>5 min without heartbeat) are flagged. **Working vs Connected** reflects Command Center tool activity and heartbeats, not OS process inspection: the stdio wrapper heartbeats every 25 s and only switches to "Connected" after 10 minutes with no Command Center tool call (agent instructions also tell agents to heartbeat while running long commands/builds/tests). An agent that is busy for a long time without touching any Command Center tool or sending a heartbeat shows as Connected until its next call; it is never shown as stopped while the MCP connection is alive.
- **Evidence checks cover pointers, not proof.** The local engine verifies that `commit` hashes exist in the repo and `file` paths exist inside `repoPath`; `test`, `url` and `note` evidence is never executed, and a human (or reviewer agent) still clicks **Mark verified**. Projects without `repoPath` skip file/commit checks.
- **Phone alerts while you use other apps — and their limits.** Three delivery paths, all local to your engine: (1) **browser tab open** — alerts enabled on `/phone` keep a silent audio loop alive so Chrome does not freeze the tab; chimes, vibration, in-page banners and SSE updates keep working while you use other apps, on plain Wi-Fi HTTP too; (2) **browser closed, HTTPS page** — grant notifications on an HTTPS/localhost page and the page subscribes to **Web Push** using the engine's VAPID key; the engine background monitor pushes approvals, replies, acks, 100% projects, rate limits and stale agents through the browser's push relay (FCM for Chrome), end-to-end encrypted to the phone; no account is needed; the browser must be allowed to run in the background by the OS; (3) **native Android app** — a foreground `specialUse` service polls the engine every 3 s over Wi-Fi/Tailscale/HTTPS and posts native notifications with Approve/Deny actions; it works with the app in the background or removed from recents, needs no push relay, and stores VAPID/push state only when Web Push is used. Plain Wi-Fi HTTP in a browser still cannot notify once the tab is closed. Send test alert / Send push test verify browser delivery; the Android e2e verifies the native path. Phone pairings live in engine memory and are lost when the engine restarts (push subscriptions persist in `data/push-subscriptions.json`; the Android app posts a Pairing expired notification and re-pairs with a fresh code). OEM battery managers may still stop background work unless the app is exempted.
- **Engine binds to your LAN.** `HOST` defaults to `0.0.0.0` so the paired phone can connect; set `HOST=127.0.0.1` to restrict to this computer (phone pairing then only works on the computer itself). Traffic on your Wi-Fi is plain HTTP — pair only on a network you trust. `/api/local-session` refuses non-loopback connections.
- **npm package:** live at **https://www.npmjs.com/package/command-center-agent-mcp** (`command-center-agent-mcp@1.0.0`). Verified from a clean install: the published wrapper auto-starts its bundled engine, registers the agent session and exposes all 33 tools. New versions: bump `version` in `package.json`, then `npm publish --access public`.
- **Vercel:** live at **https://agenticpros.vercel.app** (project `agenticpros` under `pgboyahpgr-commits-projects`, deployed with the Vercel CLI; the old `command-center-seven-weld` alias was removed).
- **Landing site:** live at **https://getcommandcenter.vercel.app** (separate static Vercel project `getcommandcenter`, folder `landing/`; its own CSP/security headers and immutable `/assets` caching). The "Open Command Center" buttons open the main dashboard at https://agenticpros.vercel.app/.
- **One token per workspace.** No per-agent scoped keys or multi-user accounts.
- **Hosted page → localhost depends on browser rules.** Modern Chrome/Edge support Private Network Access (handled); other browsers may validate differently or ask for local-network permission. The local `/app/` dashboard always works as a fallback.
- **Trend charts use recorded snapshots**; fresh projects show a flat 0% line until their first plan/work. Demo seeding backdates local history for showcase only.
- **Live updates use SSE push** (`/api/stream` → dashboard refreshes in ~0.3 s); polling (2.5–5 s) stays as a fallback.
- **`verify_task` over MCP is agent-initiated** — use it for a separate reviewer agent; the dashboard button is the human check.
