import { IconActivity, IconArrowRight, IconBots, IconClock, IconLayers, IconPlug } from "../icons";
import { EmptyNote } from "../ui";
import { AgentAvatar, Equalizer } from "../visuals";
import type { SessionView, WorkspaceOverview } from "../types";
import { SESSION_STATUS_LABEL, formatDateTime, remainingCompact, resetTimeText, sinceCompact, timeAgo } from "../utils";
import { RateLimitBanner } from "./Overview";
import { PageHead, Kpi } from "./shared";

const SESSION_PRIORITY: Record<string, number> = {
  working: 0,
  waiting: 1,
  rate_limited: 2,
  idle: 3,
  stopped: 4,
};

export function AgentsView({
  overview,
  onOpenProject,
  onConnect,
}: {
  overview: WorkspaceOverview;
  onOpenProject: (slug: string) => void;
  onConnect: () => void;
}) {
  const { sessions, summary } = overview.sessions;
  const idleOrWaiting = summary.idle + summary.waiting;
  const sorted = [...sessions].sort(
    (a, b) =>
      (SESSION_PRIORITY[a.status] ?? 9) - (SESSION_PRIORITY[b.status] ?? 9) ||
      b.lastSeenAt.localeCompare(a.lastSeenAt),
  );
  const firstRateLimited = sessions.find((s) => s.status === "rate_limited");
  const quiet = sorted.filter((s) => s.status === "idle" && !s.project && !s.isStale);
  const primary = sorted.filter((s) => !(s.status === "idle" && !s.project && !s.isStale));
  const staleWorking = sorted.filter(
    (s) => s.isStale && (s.status === "working" || s.status === "waiting"),
  );
  return (
    <>
      <PageHead
        title="Agents"
        sub="Every live MCP session in this workspace — what it is working on, when it last checked in, and whether a rate limit has paused it."
      >
        <button className="btn btn-ghost" onClick={onConnect}>
          <IconPlug size={14} /> Setup guide
        </button>
      </PageHead>

      <div className="grid-kpis agents-kpis">
        <Kpi
          label="Live sessions"
          value={String(summary.total)}
          sub={`${summary.active} active · ${summary.stale} stale check-in${
            summary.subAgents ? ` · ${summary.subAgents} sub-agent${summary.subAgents === 1 ? "" : "s"}` : ""
          }`}
          icon={<IconBots size={16} />}
          tone="accent"
          visual={
            <div className="kpi-avatars">
              {sorted.slice(0, 7).map((s) => (
                <AgentAvatar key={s.id} name={s.agent} size={22} status={s.status} />
              ))}
              {sorted.length > 7 && <span className="kpi-more">+{sorted.length - 7}</span>}
              {sorted.length === 0 && <span className="kpi-chip">None yet</span>}
            </div>
          }
        />
        <Kpi
          label="Working"
          value={String(summary.working)}
          sub="doing work and heartbeating"
          icon={<IconActivity size={16} />}
          tone="green"
          visual={
            <div className="kpi-workrow">
              <Equalizer active={summary.working > 0} />
              <span>{summary.working > 0 ? "Live heartbeats arriving" : "No active heartbeats"}</span>
            </div>
          }
        />
        <Kpi
          label="Rate limited"
          value={String(summary.rateLimited)}
          sub={summary.rateLimited > 0 ? "paused until the window renews" : "nothing paused"}
          icon={<IconClock size={16} />}
          tone={summary.rateLimited > 0 ? "amber" : undefined}
          visual={
            <div className="kpi-chips">
              {firstRateLimited ? (
                <span className="kpi-chip amber">
                  {firstRateLimited.rateLimitExpired
                    ? "Window reset — awaiting resume"
                    : `Next reset in ${remainingCompact(firstRateLimited.rateLimitUntil)}`}
                </span>
              ) : (
                <span className="kpi-chip green">No limits hit</span>
              )}
            </div>
          }
        />
        <Kpi
          label="Connected / waiting"
          value={String(idleOrWaiting)}
          sub="MCP open, between tracked steps"
          icon={<IconLayers size={16} />}
          visual={
            <div className="kpi-chips">
              <span className="kpi-chip">{summary.idle} connected</span>
              <span className="kpi-chip">{summary.waiting} waiting</span>
            </div>
          }
        />
      </div>

      <RateLimitBanner sessions={sessions} onOpenProject={onOpenProject} />

      {staleWorking.length > 0 && (
        <section className="card ratelimit-banner health-banner" role="status" data-stale-count={staleWorking.length}>
          <div className="rl-icon">
            <IconClock size={18} />
          </div>
          <div className="rl-body">
            <strong>
              {staleWorking.length === 1
                ? "1 agent stopped checking in"
                : `${staleWorking.length} agents stopped checking in`}
            </strong>
            <p>
              These agents marked themselves working or waiting but have not sent a heartbeat for over 5
              minutes. They may be stuck in a long command, waiting silently, or stopped. Send a prompt from
              the dashboard or phone to ask for status.
            </p>
            <ul className="rl-list">
              {staleWorking.map((s) => (
                <li key={s.id}>
                  <span className="rl-agent">{s.agent}</span>
                  {s.project &&
                    (onOpenProject ? (
                      <button
                        type="button"
                        className="rl-project"
                        onClick={() => onOpenProject(s.project!.slug)}
                      >
                        {s.project.name}
                      </button>
                    ) : (
                      <span className="rl-project static">{s.project.name}</span>
                    ))}
                  <span className="rl-when">last check-in {timeAgo(s.lastSeenAt)}</span>
                  {s.taskTitle && <span className="rl-msg">{s.taskTitle}</span>}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {sessions.length === 0 ? (
        <section className="card card-pad">
          <EmptyNote
            icon={<IconBots size={18} />}
            title="No agent sessions yet"
            text="Agents register themselves when they follow the setup prompt: register_session at the start, heartbeat_session while working, report_rate_limit if a quota pauses them."
          >
            <button className="btn btn-ghost" onClick={onConnect} style={{ marginTop: 12 }}>
              Setup prompt &amp; tools <IconArrowRight size={13} />
            </button>
          </EmptyNote>
        </section>
      ) : (
        <>
          <div className="session-list">
            {primary.map((s) => (
              <SessionCard key={s.id} s={s} onOpenProject={onOpenProject} />
            ))}
          </div>
          {quiet.length > 0 && (
            <details className="quiet-sessions">
              <summary>
                <span className="sess-dot sess-dot-idle" />
                {quiet.length} connected session{quiet.length === 1 ? "" : "s"} without a project (quiet)
              </summary>
              <div className="session-list">
                {quiet.map((s) => (
                  <SessionCard key={s.id} s={s} onOpenProject={onOpenProject} />
                ))}
              </div>
            </details>
          )}
        </>
      )}

      <section className="card card-pad agents-help">
        <div className="card-head card-head-tight">
          <div>
            <h2 className="card-title">How sessions show up here</h2>
            <p className="card-sub">
              Built into the one-paste setup prompt — any MCP agent (or plain HTTP client) can use
              these session tools.
            </p>
          </div>
        </div>
        <div className="agents-help-grid">
          <div>
            <code>register_session</code>
            <p>Starts a session with agent name, project and current task. Returns a sessionId.</p>
          </div>
          <div>
            <code>heartbeat_session</code>
            <p>Keeps the session live and updates status: working, idle, waiting or rate_limited.</p>
          </div>
          <div>
            <code>report_rate_limit</code>
            <p>Marks the session paused, with reset time, quota window and a message for the user.</p>
          </div>
          <div>
            <code>list_sessions</code>
            <p>Lets every agent see what other parallel sessions are doing before picking a task.</p>
          </div>
          <div>
            <code>link_subagent</code>
            <p>Links helper agents as sub-agents (or registers tracked sub-agent sessions) — they show nested here with sub-agent counts.</p>
          </div>
          <div>
            <code>end_session</code>
            <p>Closes the session with a short summary when the agent stops.</p>
          </div>
        </div>
      </section>
    </>
  );
}

function SessionCard({ s, onOpenProject }: { s: SessionView; onOpenProject: (slug: string) => void }) {
  return (
          <article
            key={s.id}
            className={`card session-card sess-${s.status} ${s.isStale ? "is-stale" : ""} ${s.parentSessionId ? "is-subagent" : ""}`}
            data-session={s.id}
            data-subagent={s.parentSessionId ? "true" : "false"}
            data-parent={s.parentSessionId ?? ""}
          >
            <div className="sess-avatar">
              <AgentAvatar name={s.agent} size={42} status={s.status} />
            </div>
            <div className="sess-main">
              <div className="sess-head">
                <h3>{s.agent}</h3>
                {s.parentSessionId && (
                  <span className="sess-role-chip subagent" title={`Sub-agent session linked to ${s.parentAgent ?? s.parentSessionId}`}>
                    ↳ Sub-agent{s.parentAgent ? ` of ${s.parentAgent}` : ""}
                  </span>
                )}
                {s.subagentCount > 0 && (
                  <span className="sess-role-chip parent" title={`${s.subagentCount} sub-agent session(s) linked to this agent`}>
                    {s.subagentCount} sub-agent{s.subagentCount === 1 ? "" : "s"}
                  </span>
                )}
                {!s.parentSessionId && s.role && s.role !== "member" && s.role !== "subagent" && (
                  <span className="sess-role-chip">{s.role}</span>
                )}
                <span className={`sess-pill sess-pill-${s.status}`}>
                  {SESSION_STATUS_LABEL[s.status]}
                </span>
                {s.project ? (
                  <button
                    type="button"
                    className="sess-project"
                    onClick={() => onOpenProject(s.project!.slug)}
                  >
                    {s.project.name} <IconArrowRight size={11} />
                  </button>
                ) : (
                  <span className="sess-project muted">No project</span>
                )}
                {s.isStale && <span className="sess-stale">check-in stale</span>}
              </div>
              <p className="sess-task">
                {s.taskTitle ? (
                  <>
                    Working on <b>{s.taskTitle}</b>
                    {s.goalTitle && <span className="sess-goal"> · goal: {s.goalTitle}</span>}
                  </>
                ) : s.status === "rate_limited" ? (
                  "Paused by rate limit"
                ) : (
                  "No task selected"
                )}
              </p>
              {s.statusMessage && <p className="sess-note">{s.statusMessage}</p>}
              {s.status === "rate_limited" && (
                <div className="sess-rl">
                  <IconClock size={15} />
                  <div>
                    <strong>
                      {s.rateLimitExpired
                        ? "Rate-limit window has reset — waiting for the agent to resume and heartbeat."
                        : `Progress has stopped because of rate limiting. Resumes ${resetTimeText(s.rateLimitUntil)}.`}
                    </strong>
                    <span>
                      {s.rateLimitWindow ? `${s.rateLimitWindow} · ` : ""}
                      This page updates automatically once the agent resumes and sends a heartbeat with
                      status “working”.
                    </span>
                  </div>
                </div>
              )}
            </div>
            <div className="sess-side">
              {s.status === "rate_limited" && (
                <div className="sess-count" title={resetTimeText(s.rateLimitUntil)}>
                  <strong>{remainingCompact(s.rateLimitUntil)}</strong>
                  <span>{s.rateLimitExpired ? "window reset" : "until reset"}</span>
                </div>
              )}
              <span className="sess-seen" title={formatDateTime(s.lastSeenAt)}>
                heartbeat {timeAgo(s.lastSeenAt)}
              </span>
              <span className="sess-started" title={formatDateTime(s.startedAt)}>
                active {sinceCompact(s.startedAt)}
              </span>
            </div>
          </article>
  );
}
