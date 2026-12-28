import { ActivityBars, CompletionChart, Ring } from "../charts";
import { IconActivity, IconAlert, IconArrowRight, IconArrowUpRight, IconBots, IconCheck, IconClock, IconCopy, IconFolder, IconLock, IconPlug, IconPlus, IconShield, IconSpark } from "../icons";
import { DecisionCard, EmptyNote, StatusPill } from "../ui";
import { AgentAvatar, ClaimBar, MiniStack, seriesFromHistory, Sparkline } from "../visuals";
import type { ProjectSummary, SessionView, WorkspaceOverview } from "../types";
import { SESSION_STATUS_LABEL, eventTone, formatDateTime, formatPct, resetTimeText, timeAgo } from "../utils";
import { PageHead, Kpi } from "./shared";

export function ProjectCard({
  summary,
  onOpen,
  days,
}: {
  summary: ProjectSummary;
  onOpen: () => void;
  days?: number;
}) {
  const { project, progress, pendingDecisions, lastActivityAt, goals, trend } = summary;
  const done = progress.counts.done + progress.counts.verified;
  const goalList = goals ?? [];
  return (
    <button className={`card project-card status-${project.status}`} onClick={onOpen} type="button">
      <div className="pc-top">
        <div className="pc-ident">
          <span className="pc-ring">
            <Ring percent={progress.percent} verifiedPercent={progress.verifiedPercent} size={52} stroke={6} />
            <span className="pc-ring-label">{Math.round(progress.percent)}</span>
          </span>
          <div className="pc-ident-text">
            <span className="pc-name">{project.name}</span>
            <span className="pc-statusline">
              <StatusPill status={project.status} />
              <span className="pc-slug">/{project.slug}</span>
            </span>
          </div>
        </div>
        <span className="pc-pct">
          {formatPct(progress.percent)}
          <i>%</i>
        </span>
      </div>
      <p className="pc-brief">{project.brief || "No brief yet — open the project and add one."}</p>
      {goalList.length > 0 && (
        <div className="pc-goals">
          {goalList.slice(0, 3).map((g) => (
            <div className="pc-goal" key={g.id}>
              <span className="pc-goal-title">{g.title}</span>
              <span className="pc-goal-track">
                <i className="pc-goal-claimed" style={{ width: `${g.percent}%` }} />
                <i className="pc-goal-verified" style={{ width: `${g.verifiedPercent}%` }} />
              </span>
              <span className="pc-goal-pct">{Math.round(g.percent)}%</span>
            </div>
          ))}
          {goalList.length > 3 && <span className="pc-goal-more">+{goalList.length - 3} more goals</span>}
        </div>
      )}
      <div className="pc-viz">
        <div className="pc-spark">
          {trend ? (
            <Sparkline claimed={trend.claimed} verified={trend.verified} width={132} height={34} />
          ) : (
            <Sparkline claimed={[]} width={132} height={34} />
          )}
          <span className="pc-spark-cap">{trend ? `trend · last ${days ?? 14} days` : "no history yet"}</span>
        </div>
        <div className="pc-verify">
          <span>
            <i className="dot-swatch" style={{ background: "#63d29b" }} /> {formatPct(progress.verifiedPercent)}% verified
          </span>
          <span>
            <i className="dot-swatch" style={{ background: "#a5b4ff" }} />{" "}
            {formatPct(Math.max(0, progress.percent - progress.verifiedPercent))}% claimed
          </span>
        </div>
      </div>
      <div className="pc-metrics">
        <span>
          <b>{done}/{progress.totalTasks}</b> tasks done
        </span>
        <span>
          <b>{progress.remaining}</b> remaining
        </span>
        {progress.counts.blocked > 0 && (
          <span className="pc-warn">
            <b>{progress.counts.blocked}</b> blocked
          </span>
        )}
        {pendingDecisions > 0 && (
          <span className="pc-warn">
            <b>{pendingDecisions}</b> waiting
          </span>
        )}
      </div>
      <div className="pc-foot">
        <span>{lastActivityAt ? `Active ${timeAgo(lastActivityAt)}` : "No activity yet"}</span>
        <span className="pc-open">
          Open project <IconArrowRight size={13} />
        </span>
      </div>
    </button>
  );
}

export function HandoffPromptPreview({ prompt }: { prompt: string }) {
  const lines = prompt.split("\n").length;
  return (
    <details className="handoff-preview">
      <summary>
        Preview the full prompt{" "}
        <span>
          {lines} lines · {prompt.length.toLocaleString("en-US")} characters
        </span>
      </summary>
      <pre className="prompt-preview">{prompt}</pre>
    </details>
  );
}

export function RateLimitBanner({
  sessions,
  onOpenProject,
}: {
  sessions: SessionView[];
  onOpenProject?: (slug: string) => void;
}) {
  const paused = sessions.filter((s) => s.status === "rate_limited");
  if (paused.length === 0) return null;
  return (
    <section className="card ratelimit-banner" role="status">
      <div className="rl-icon">
        <IconClock size={18} />
      </div>
      <div className="rl-body">
        <strong>
          {paused.length === 1
            ? "Agent paused — progress is rate limited"
            : `${paused.length} agents paused — rate limited`}
        </strong>
        <p>
          Work stops until the limit window renews, then continues automatically when the agent resumes.
          No action is needed unless the reset time looks wrong.
        </p>
        <ul className="rl-list">
          {paused.map((s) => (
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
              <span className="rl-when">
                {s.rateLimitExpired
                  ? "Window reset — waiting for the agent to resume"
                  : `Resumes ${resetTimeText(s.rateLimitUntil)}`}
                {s.rateLimitWindow ? ` · ${s.rateLimitWindow}` : ""}
              </span>
              {s.isStale && <span className="rl-stale">last check-in {timeAgo(s.lastSeenAt)}</span>}
              {s.statusMessage && <span className="rl-msg">{s.statusMessage}</span>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function SessionDots({ sessions }: { sessions: SessionView[] }) {
  if (sessions.length === 0) return null;
  return (
    <span className="sess-chips">
      {sessions.map((s) => (
        <span key={s.id} className={`sess-chip sess-chip-${s.status}`} title={`${s.agent} · ${sessStatusLabel(s)}`}>
          <i className={`sess-dot sess-dot-${s.status}`} />
          {s.agent}
        </span>
      ))}
    </span>
  );
}

export function sessStatusLabel(s: SessionView): string {
  const base = SESSION_STATUS_LABEL[s.status] ?? s.status;
  return s.isStale && s.status !== "stopped" ? `${base} · check-in stale` : base;
}

export function OverviewView({
  overview,
  agentPrompt,
  days,
  onDaysChange,
  onCopyPrompt,
  onResolve,
  onOpenProject,
  onOpenActivity,
  onOpenAgents,
  onNewProject,
  onConnect,
}: {
  overview: WorkspaceOverview;
  agentPrompt: string;
  days: number;
  onDaysChange: (days: number) => void;
  onCopyPrompt: () => void;
  onResolve: (
    id: string,
    status: "approved" | "denied" | "answered",
    response: string,
  ) => Promise<void>;
  onOpenProject: (slug: string) => void;
  onOpenActivity: () => void;
  onOpenAgents: () => void;
  onNewProject: () => void;
  onConnect: () => void;
}) {
  const { totals } = overview;
  const auditRollup = overview.audit ?? {
    auditedPercent: null,
    projectsAudited: 0,
    projectsTotal: totals.projects,
    staleProjects: 0,
    tasksDone: 0,
    tasksTotal: 0,
    overclaimed: 0,
    lastAuditAt: null,
    lastAuditor: null,
  };

  if (totals.projects === 0) {
    return (
      <>
        <PageHead title="Overview" sub="One live view of what your agents actually shipped." />
        <section className="card handoff-hero">
          <div className="handoff-top">
            <div className="handoff-badge">
              <IconSpark size={20} />
            </div>
            <div className="handoff-copy">
              <h2>Set up everything with any AI agent</h2>
              <p>
                Copy the setup prompt and paste it into Claude Code, OpenCode, Codex, Cursor — or any
                agent you use next year. The prompt explains Command Center, registers the MCP server
                in the agent, hands it your token, creates your first project from your codebase, and
                starts tracking a plan. It also works for agents that can only make plain HTTP calls.
              </p>
            </div>
          </div>
          <ol className="handoff-steps">
            <li>
              <span className="step-n">1</span>
              <div>
                <strong>Copy the prompt</strong>
                <p>It already contains the MCP endpoint, your workspace token and live project state.</p>
              </div>
            </li>
            <li>
              <span className="step-n">2</span>
              <div>
                <strong>Paste it into your agent</strong>
                <p>Open the agent in your project folder and send the prompt as the first message.</p>
              </div>
            </li>
            <li>
              <span className="step-n">3</span>
              <div>
                <strong>Watch it connect and plan</strong>
                <p>
                  The agent creates or picks the project, submits goals and tasks, then gets to work.
                  This dashboard updates live.
                </p>
              </div>
            </li>
          </ol>
          <div className="handoff-actions">
            <button className="btn btn-primary btn-lg" onClick={onCopyPrompt}>
              <IconCopy size={15} /> Copy agent setup prompt
            </button>
            <button className="btn btn-ghost btn-lg" onClick={onConnect}>
              <IconPlug size={15} /> How it works &amp; harness setup
            </button>
            <button className="btn btn-ghost btn-lg" onClick={onNewProject}>
              <IconPlus size={15} /> Create a project manually
            </button>
          </div>
          <HandoffPromptPreview prompt={agentPrompt} />
          <p className="handoff-note">
            <IconLock size={12} /> The prompt contains your workspace token. Treat it like a password:
            keep it in the agent's user config, not in the repository.
          </p>
        </section>
      </>
    );
  }

  const sortedProjects = [...overview.projects].sort((a, b) =>
    (b.lastActivityAt ?? b.project.updatedAt).localeCompare(a.lastActivityAt ?? a.project.updatedAt),
  );
  const attention = totals.pendingDecisions + totals.blockedTasks;
  const claimedSeries = seriesFromHistory(overview.history, "percent", 26);
  const verifiedSeries = seriesFromHistory(overview.history, "verifiedPercent", 26);
  // Attention-first order: rate-limited, waiting, working on a project, connected, unassigned.
  const sessionRank = (s: SessionView): number => {
    if (s.status === "rate_limited") return 0;
    if (s.status === "waiting") return 1;
    if (s.status === "working") return s.project ? 2 : 3;
    if (s.status === "idle") return s.project ? 4 : 5;
    return 6;
  };
  const rankedSessions = [...overview.sessions.sessions].sort(
    (a, b) => sessionRank(a) - sessionRank(b) || b.lastSeenAt.localeCompare(a.lastSeenAt),
  );
  const liveSessions = rankedSessions.filter((s) => s.status !== "stopped");

  return (
    <>
      <PageHead
        title="Overview"
        sub={`Live delivery status across ${totals.projects} project${totals.projects === 1 ? "" : "s"} · synced ${timeAgo(overview.generatedAt)}`}
      >
        <div className="range-tabs" role="group" aria-label="Trend range">
          {[7, 14, 30, 90].map((d) => (
            <button
              key={d}
              type="button"
              className={`range-tab ${days === d ? "active" : ""}`}
              onClick={() => onDaysChange(d)}
            >
              {d}d
            </button>
          ))}
        </div>
        <button className="btn btn-ghost" onClick={onConnect}>
          <IconPlug size={14} /> Connect agents
        </button>
        <button className="btn btn-primary" onClick={onNewProject}>
          <IconPlus size={14} /> New project
        </button>
      </PageHead>

      <RateLimitBanner sessions={overview.sessions.sessions} onOpenProject={onOpenProject} />

      <section className="card handoff-slim">
        <div className="handoff-slim-badge">
          <IconSpark size={15} />
        </div>
        <div className="handoff-slim-text">
          <strong>Hand off to an agent</strong>
          <span>
            Copy the setup prompt and paste it into any AI agent — it connects itself, reads the brief
            and keeps working. Agents without MCP can use the same tools over plain HTTP.
          </span>
        </div>
        <div className="handoff-slim-actions">
          <button className="btn btn-primary btn-sm" onClick={onCopyPrompt}>
            <IconCopy size={13} /> Copy agent prompt
          </button>
          <button className="btn btn-ghost btn-sm" onClick={onConnect}>
            Setup guide
          </button>
        </div>
      </section>

      <div className="grid-kpis">
        <Kpi
          label="Projects"
          value={String(totals.projects)}
          sub={`${totals.active} active · ${totals.planning} planning · ${totals.complete} complete`}
          icon={<IconFolder size={16} />}
          visual={
            <MiniStack
              height={5}
              segments={[
                { value: totals.active, color: "#a5b4ff", label: `${totals.active} active` },
                { value: totals.planning, color: "#5b6472", label: `${totals.planning} planning` },
                { value: totals.complete, color: "#63d29b", label: `${totals.complete} complete` },
              ]}
            />
          }
        />
        <Kpi
          label="Claimed progress"
          value={`${formatPct(totals.percent)}%`}
          sub={`${totals.completedWeight} of ${totals.totalWeight} weighted points`}
          icon={<IconActivity size={16} />}
          tone="accent"
          visual={<Sparkline claimed={claimedSeries} verified={verifiedSeries} width={190} height={30} />}
        />
        <Kpi
          label="Verified"
          value={`${formatPct(totals.verifiedPercent)}%`}
          sub={`${totals.verifiedWeight} of ${totals.totalWeight} points checked`}
          icon={<IconShield size={16} />}
          tone="green"
          visual={<ClaimBar percent={totals.percent} verifiedPercent={totals.verifiedPercent} height={6} />}
        />
        <Kpi
          label="Needs attention"
          value={String(attention)}
          sub={`${totals.pendingDecisions} waiting for you · ${totals.blockedTasks} blocked`}
          icon={<IconAlert size={16} />}
          tone={attention > 0 ? "amber" : undefined}
          visual={
            <div className="kpi-chips">
              {totals.pendingDecisions > 0 && <span className="kpi-chip amber">{totals.pendingDecisions} waiting</span>}
              {totals.blockedTasks > 0 && <span className="kpi-chip red">{totals.blockedTasks} blocked</span>}
              {attention === 0 && <span className="kpi-chip green">Nothing blocked</span>}
            </div>
          }
        />
        <Kpi
          label="Active sessions"
          value={String(overview.sessions.summary.active)}
          sub={`${overview.sessions.summary.rateLimited} rate limited · ${overview.sessions.summary.working} working${overview.sessions.summary.subAgents ? ` · ${overview.sessions.summary.subAgents} sub-agent${overview.sessions.summary.subAgents === 1 ? "" : "s"}` : ""}`}
          icon={<IconBots size={16} />}
          tone={overview.sessions.summary.rateLimited > 0 ? "amber" : "accent"}
          visual={
            <div className="kpi-avatars">
              {liveSessions.slice(0, 6).map((s) => (
                <AgentAvatar key={s.id} name={s.agent} size={24} status={s.status} />
              ))}
              {liveSessions.length > 6 && <span className="kpi-more">+{liveSessions.length - 6}</span>}
              {liveSessions.length === 0 && <span className="kpi-chip">No live agents</span>}
            </div>
          }
        />
      </div>

      <section
        className={`card overview-audit ${auditRollup.auditedPercent === null ? "is-none" : auditRollup.staleProjects > 0 ? "is-stale" : "is-fresh"}`}
        aria-label="Honest AI audit summary"
        data-audit-audited={auditRollup.auditedPercent ?? ""}
        data-audit-projects={auditRollup.projectsAudited}
      >
        <div className="oa-icon">
          <IconShield size={16} />
        </div>
        <div className="oa-main">
          <div className="oa-title">
            <strong>Honest AI audit</strong>
            {auditRollup.auditedPercent !== null ? (
              <>
                <span className="oa-score">{formatPct(auditRollup.auditedPercent)}% actually done</span>
                <span className="oa-vs">vs {formatPct(totals.percent)}% claimed</span>
                {auditRollup.auditedPercent < totals.percent - 0.05 && (
                  <span className="oa-gap">-{formatPct(totals.percent - auditRollup.auditedPercent)} pts gap</span>
                )}
              </>
            ) : (
              <span className="oa-vs">
                No project audited yet — claimed {formatPct(totals.percent)}% is not checked against reality. Open a project →
                Honest AI audit to let an agent inspect the actual work.
              </span>
            )}
          </div>
          {auditRollup.auditedPercent !== null && (
            <div className="oa-sub">
              {auditRollup.projectsAudited}/{auditRollup.projectsTotal} projects audited
              {auditRollup.staleProjects > 0 ? ` · ${auditRollup.staleProjects} stale` : ""} · {auditRollup.tasksDone}/
              {auditRollup.tasksTotal} audited tasks really done
              {auditRollup.overclaimed > 0 ? ` · ${auditRollup.overclaimed} over-claimed` : ""}
              {auditRollup.lastAuditAt ? ` · last by ${auditRollup.lastAuditor} ${timeAgo(auditRollup.lastAuditAt)}` : ""}
            </div>
          )}
          {auditRollup.auditedPercent !== null && (
            <div className="oa-bar" title="Claimed (lavender) vs honest AI audit (green)">
              <i className="claimed" style={{ width: `${Math.max(0, Math.min(100, totals.percent))}%` }} />
              <i className="audited" style={{ width: `${Math.max(0, Math.min(100, auditRollup.auditedPercent))}%` }} />
            </div>
          )}
        </div>
        {sortedProjects.length > 0 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm oa-btn"
            onClick={() => onOpenProject(sortedProjects[0].project.slug)}
          >
            Open project audit <IconArrowRight size={12} />
          </button>
        )}
      </section>

      <div className="overview-grid">
        <div className="stack">
          <section className="card chart-card">
            <div className="card-head">
              <div>
                <h2 className="card-title">Delivery progress</h2>
                <p className="card-sub">
                  Weighted completion across every project · last {overview.windowDays} days
                </p>
              </div>
              <div className="trend-now">
                <span>
                  <i style={{ background: "#a5b4ff" }} /> {formatPct(totals.percent)}% claimed
                </span>
                <span>
                  <i style={{ background: "#63d29b" }} /> {formatPct(totals.verifiedPercent)}% verified
                </span>
              </div>
            </div>
            <div className="chart-body">
              <CompletionChart
                history={overview.history}
                height={252}
                emptyText="No progress history yet — the trend starts after the first plan is submitted."
              />
            </div>
            <div className="chart-foot">
              <span>
                <i className="line-key claimed" /> Claimed {formatPct(totals.percent)}%
              </span>
              <span>
                <i className="line-key verified" /> Verified {formatPct(totals.verifiedPercent)}%
              </span>
              <span>
                <i className="line-key target" /> Target 100%
              </span>
              <span className="chart-foot-note">Weighted by task size, not task count</span>
            </div>
          </section>

          <div className="section-head">
            <h2>Projects</h2>
            <span className="section-count">{totals.projects}</span>
          </div>
          <div className="project-cards">
            {sortedProjects.map((s) => (
              <ProjectCard
                key={s.project.id}
                summary={s}
                days={overview.windowDays}
                onOpen={() => onOpenProject(s.project.slug)}
              />
            ))}
          </div>
        </div>

        <aside className="stack">
          {overview.sessions.sessions.length > 0 && (
            <section className="card side-card">
              <div className="card-head">
                <div>
                  <h2 className="card-title">Agents now</h2>
                  <p className="card-sub">
                    {overview.sessions.summary.active} live
                    {overview.sessions.summary.rateLimited > 0
                      ? ` · ${overview.sessions.summary.rateLimited} rate limited`
                      : ""}
                  </p>
                </div>
                <button className="btn btn-ghost btn-sm" onClick={onOpenAgents}>
                  View all <IconArrowRight size={13} />
                </button>
              </div>
              <ul className="mini-sessions">
                {rankedSessions.slice(0, 6).map((s) => (
                  <li key={s.id} className={`mini-sess mini-sess-${s.status}`}>
                    <AgentAvatar name={s.agent} size={30} status={s.status} />
                    <div className="mini-sess-body">
                      <p>
                        <strong>{s.agent}</strong>
                        {s.project && (
                          <button
                            type="button"
                            className="link-inline"
                            onClick={() => onOpenProject(s.project!.slug)}
                          >
                            {s.project.name}
                          </button>
                        )}
                      </p>
                      <span>
                        {s.status === "rate_limited"
                          ? `Paused by rate limit · resumes ${resetTimeText(s.rateLimitUntil)}`
                          : s.taskTitle
                            ? `${s.goalTitle ? `${s.goalTitle} › ` : ""}${s.taskTitle}`
                            : (s.statusMessage ?? "—")}
                      </span>
                    </div>
                    <time title={formatDateTime(s.lastSeenAt)}>{timeAgo(s.lastSeenAt)}</time>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card side-card">
            <div className="card-head">
              <div>
                <h2 className="card-title">Needs your input</h2>
                <p className="card-sub">
                  {totals.pendingDecisions > 0
                    ? `${totals.pendingDecisions} waiting — agents pause on these`
                    : "Agents are not blocked on you"}
                </p>
              </div>
              {totals.pendingDecisions > 0 && (
                <span className="count-pill amber">{totals.pendingDecisions}</span>
              )}
            </div>
            {overview.pendingDecisions.length === 0 ? (
              <EmptyNote
                icon={<IconCheck size={16} />}
                title="You're all caught up"
                text="Permission requests, decisions and questions land here."
              />
            ) : (
              <div className="decision-list">
                {overview.pendingDecisions.map((d) => (
                  <DecisionCard
                    key={d.id}
                    decision={d}
                    onResolve={onResolve}
                    onOpenProject={onOpenProject}
                  />
                ))}
              </div>
            )}
          </section>

          {overview.blockedTasks.length > 0 && (
            <section className="card side-card">
              <div className="card-head">
                <div>
                  <h2 className="card-title">Blocked</h2>
                  <p className="card-sub">Work agents reported they cannot move forward</p>
                </div>
                <span className="count-pill">{overview.blockedTasks.length}</span>
              </div>
              <ul className="blocked-list">
                {overview.blockedTasks.map((b) => (
                  <li key={b.taskId}>
                    <button type="button" onClick={() => onOpenProject(b.project.slug)}>
                      <div className="blocked-main">
                        <div className="blocked-top">
                          <strong>{b.title}</strong>
                          <span className="blocked-project">{b.project.name}</span>
                        </div>
                        <p>{b.reason || "No reason given."}</p>
                      </div>
                      <IconArrowUpRight size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card side-card">
            <div className="card-head">
              <div>
                <h2 className="card-title">Recent activity</h2>
                <p className="card-sub">Actions per day, last {overview.windowDays} days</p>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={onOpenActivity}>
                View all <IconArrowRight size={13} />
              </button>
            </div>
            <ActivityBars days={overview.activityByDay} />
            {overview.recentActivity.length === 0 ? (
              <EmptyNote title="Nothing yet" text="Agent updates will show up here." />
            ) : (
              <ul className="mini-activity">
                {overview.recentActivity.slice(0, 8).map((e) => (
                  <li key={`${e.project.slug}-${e.id}`}>
                    <span className={`act-dot tone-${eventTone(e.type)}`} />
                    <div className="mini-act-body">
                      <p>{e.message}</p>
                      <div className="mini-act-meta">
                        <button
                          type="button"
                          className="link-inline"
                          onClick={() => onOpenProject(e.project.slug)}
                        >
                          {e.project.name}
                        </button>
                        <span>·</span>
                        <span>{timeAgo(e.createdAt)}</span>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
