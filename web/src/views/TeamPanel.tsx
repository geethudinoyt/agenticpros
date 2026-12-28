import { useState, type FormEvent } from "react";
import { api } from "../api";
import { IconBots, IconPlus, IconSpark, IconStar } from "../icons";
import type { ProjectDetail } from "../types";
import { Modal } from "../ui";
import { SESSION_STATUS_LABEL, timeAgo } from "../utils";
import { AgentAvatar } from "../visuals";

/**
 * Team / swarm panel on the Project page.
 * Gather live sessions into this project, add a goal for the team, and watch the coordinator +
 * teammates divide tasks through claim_next_task. Everything here maps to real REST endpoints
 * (/team/*, /goals) that agents also use over MCP (join_team / team_status / claim_next_task).
 */
export function TeamPanel({
  detail,
  token,
  onChanged,
  onNotify,
  onPromptMember,
}: {
  detail: ProjectDetail;
  token: string;
  onChanged: () => void | Promise<void>;
  onNotify: (kind: "ok" | "err", text: string) => void;
  onPromptMember: (sessionId: string) => void;
}) {
  const { team, project } = detail;
  const [busy, setBusy] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [goalTitle, setGoalTitle] = useState("");
  const [goalDesc, setGoalDesc] = useState("");
  const [goalChecklist, setGoalChecklist] = useState("");
  const [goalPriority, setGoalPriority] = useState<"low" | "normal" | "high">("normal");
  const [goalTarget, setGoalTarget] = useState("");
  const [goalSwarm, setGoalSwarm] = useState(true);
  const [goalBusy, setGoalBusy] = useState(false);

  const summary = team.summary;
  const otherCount = team.otherSessions.length;
  const teamOn = team.teamMode;
  const pendingGoals = detail.goals.filter((g) => g.taskCount === 0);
  const memberIds = new Set(team.members.map((m) => m.sessionId));
  const childrenByParent = new Map<string, typeof team.members>();
  for (const m of team.members) {
    if (m.parentSessionId && memberIds.has(m.parentSessionId)) {
      const arr = childrenByParent.get(m.parentSessionId) ?? [];
      arr.push(m);
      childrenByParent.set(m.parentSessionId, arr);
    }
  }
  const orderedMembers: typeof team.members = [];
  const placed = new Set<string>();
  for (const m of team.members) {
    if (m.parentSessionId && memberIds.has(m.parentSessionId)) continue;
    orderedMembers.push(m);
    placed.add(m.sessionId);
    for (const child of childrenByParent.get(m.sessionId) ?? []) {
      orderedMembers.push(child);
      placed.add(child.sessionId);
    }
  }
  for (const m of team.members) {
    if (!placed.has(m.sessionId)) orderedMembers.push(m);
  }

  async function run(key: string, fn: () => Promise<string>) {
    if (busy) return;
    setBusy(key);
    try {
      const message = await fn();
      if (message) onNotify("ok", message);
      await onChanged();
    } catch (err) {
      onNotify("err", err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function gatherAll() {
    await run("gather", async () => {
      const res = await api.teamGather(token, project.slug);
      return res.added > 0
        ? `Gathered ${res.added} agent${res.added === 1 ? "" : "s"} into ${project.name}`
        : "Every live agent is already on this team";
    });
  }

  async function addMember(sessionId: string, agent: string) {
    await run(`add:${sessionId}`, async () => {
      await api.teamAssign(token, project.slug, sessionId);
      return `${agent} added to the team`;
    });
  }

  async function removeMember(sessionId: string, agent: string) {
    await run(`remove:${sessionId}`, async () => {
      await api.teamRemove(token, project.slug, sessionId);
      return `${agent} removed from ${project.name}`;
    });
  }

  async function makeCoordinator(sessionId: string, agent: string) {
    await run(`coord:${sessionId}`, async () => {
      await api.teamMode(token, project.slug, true, sessionId);
      return `${agent} is now the team coordinator`;
    });
  }

  async function toggleTeamMode() {
    await run("mode", async () => {
      await api.teamMode(token, project.slug, !teamOn);
      return !teamOn ? "Swarm mode enabled — goals dispatch the team" : "Swarm mode disabled";
    });
  }

  async function submitGoal(e: FormEvent) {
    e.preventDefault();
    const title = goalTitle.trim();
    if (title.length < 2 || goalBusy) return;
    setGoalBusy(true);
    try {
      const checklist = goalChecklist
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
        .filter((line) => line.length >= 2);
      const res = await api.addGoal(token, project.slug, {
        title,
        description: goalDesc.trim(),
        priority: goalPriority,
        targetDate: goalTarget,
        checklist,
        swarm: goalSwarm,
      });
      const checklistText = (res.checklistTasks ?? 0) > 0 ? ` · ${res.checklistTasks} checklist task${res.checklistTasks === 1 ? "" : "s"} created` : "";
      if (res.dispatched > 0) {
        onNotify(
          "ok",
          `Goal added${checklistText} — dispatched to ${res.dispatched} agent${res.dispatched === 1 ? "" : "s"}${
            res.coordinatorAgent ? `, coordinator ${res.coordinatorAgent}` : ""
          }${res.autoGathered ? " (all live sessions gathered)" : ""}`,
        );
      } else if (goalSwarm) {
        onNotify("ok", `Goal added${checklistText} — connect a live agent to dispatch it to the team`);
      } else {
        onNotify("ok", `Goal added${checklistText}`);
      }
      setGoalTitle("");
      setGoalDesc("");
      setGoalChecklist("");
      setGoalPriority("normal");
      setGoalTarget("");
      await onChanged();
    } catch (err) {
      onNotify("err", err instanceof Error ? err.message : String(err));
    } finally {
      setGoalBusy(false);
    }
  }

  return (
    <section className="card team-card" data-team-members={team.members.length} aria-label="Team">
      <div className="team-head">
        <div className="team-head-main">
          <h2 className="card-title">
            <span className="team-title-icon">
              <IconBots size={15} />
            </span>
            Team
            <span className="team-count">{team.members.length}</span>
            {teamOn && team.members.length > 0 && (
              <span className="team-mode-pill" title="Swarm mode: new goals are split by the coordinator and claimed automatically by teammates">
                <IconSpark size={11} /> Swarm mode
              </span>
            )}
          </h2>
          <p className="card-sub">
            {team.members.length === 0
              ? "Gather live agents into this project — they share one task pool, divide work with claim_next_task, and report back here."
              : `${summary.working} working · ${summary.idle + summary.waiting} connected${
                  summary.rateLimited ? ` · ${summary.rateLimited} rate limited` : ""
                }${summary.stale ? ` · ${summary.stale} stale` : ""}${
                  summary.subAgents ? ` · ${summary.subAgents} sub-agent${summary.subAgents === 1 ? "" : "s"}` : ""
                }${team.coordinatorAgent ? ` · coordinator ${team.coordinatorAgent}` : ""}`}
          </p>
        </div>
        <div className="team-head-actions">
          {team.members.length > 0 && (
            <button
              type="button"
              className={`btn btn-ghost btn-sm ${teamOn ? "team-toggle-on" : ""}`}
              onClick={() => void toggleTeamMode()}
              disabled={busy !== null}
              title="Swarm mode lets the Add goal box dispatch a coordinator + workers automatically"
            >
              Swarm mode: {teamOn ? "on" : "off"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowAdd(true)}
            disabled={otherCount === 0 && team.members.length === 0}
          >
            <IconPlus size={13} /> Add agents {otherCount > 0 && <span className="team-count">{otherCount}</span>}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void gatherAll()}
            disabled={busy !== null}
            title="Move every live agent session into this project (tasks they held in other projects return to those pools). Pending work is not lost."
          >
            {busy === "gather" ? "Gathering…" : otherCount > 0 ? `Gather all ${otherCount} live session${otherCount === 1 ? "" : "s"}` : "All live agents here"}
          </button>
        </div>
      </div>

      {team.members.length > 0 ? (
        <>
          <div className="team-roster">
            {orderedMembers.map((m) => (
              <article
                key={m.sessionId}
                className={`team-member ${m.isCoordinator ? "is-coordinator" : ""} ${m.isStale ? "is-stale" : ""} ${m.isSubagent ? "is-subagent" : ""}`}
                data-session={m.sessionId}
                data-role={m.isCoordinator ? "coordinator" : m.role}
                data-subagent={m.isSubagent ? "true" : "false"}
                data-parent={m.parentSessionId ?? ""}
              >
                <AgentAvatar name={m.agent} status={m.status} size={m.isSubagent ? 28 : 34} />
                <div className="team-member-body">
                  <div className="team-member-top">
                    {m.isSubagent && (
                      <span className="role-chip role-subagent" title={`Sub-agent of ${m.parentAgent ?? "another session"}`}>
                        ↳ Sub-agent{m.parentAgent ? ` of ${m.parentAgent}` : ""}
                      </span>
                    )}
                    <strong className="team-member-name">{m.agent}</strong>
                    {m.isCoordinator && (
                      <span className="role-chip role-coordinator" title="Breaks new goals into tasks and keeps the team unblocked">
                        <IconStar size={10} filled /> Coordinator
                      </span>
                    )}
                    {!m.isCoordinator && !m.isSubagent && m.role && m.role !== "member" && <span className="role-chip">{m.role}</span>}
                    {m.subagentCount > 0 && (
                      <span className="role-chip role-subagent-count" title={`${m.subagentCount} sub-agent session(s) linked to this agent`}>
                        {m.subagentCount} sub-agent{m.subagentCount === 1 ? "" : "s"}
                      </span>
                    )}
                    <span className={`sess-pill sess-pill-${m.status}`}>{SESSION_STATUS_LABEL[m.status] ?? m.status}</span>
                  </div>
                  <div className="team-member-task">
                    {m.taskTitle
                      ? `${m.goalTitle ? `${m.goalTitle} › ` : ""}${m.taskTitle}`
                      : m.status === "idle"
                        ? "Connected — waiting for a task"
                        : m.status === "rate_limited"
                          ? m.statusMessage || "Paused by rate limit"
                          : m.statusMessage || "Ready for work"}
                  </div>
                </div>
                <div className="team-member-actions">
                  <span className="team-member-seen" title={`Last check-in ${new Date(m.lastSeenAt).toLocaleString()}`}>
                    {timeAgo(m.lastSeenAt)}
                  </span>
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => onPromptMember(m.sessionId)}>
                    Prompt
                  </button>
                  {!m.isCoordinator && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => void makeCoordinator(m.sessionId, m.agent)}
                      disabled={busy !== null}
                      title="Make this agent the team coordinator"
                    >
                      <IconStar size={11} /> Lead
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs team-remove"
                    onClick={() => void removeMember(m.sessionId, m.agent)}
                    disabled={busy !== null}
                    title="Remove from this project's team (the session stays live)"
                    aria-label={`Remove ${m.agent} from team`}
                  >
                    ×
                  </button>
                </div>
              </article>
            ))}
          </div>
          <div className="team-pool">
            <span className="team-pool-stat">
              <b>{team.taskStats.ready}</b> ready to claim
            </span>
            <span className="team-pool-stat">
              <b>{team.taskStats.inProgress}</b> in progress
            </span>
            <span className="team-pool-stat">
              <b>{team.taskStats.todo - team.taskStats.ready}</b> waiting on dependencies
            </span>
            {team.readyTasks.length > 0 && (
              <span className="team-pool-next" title="Tasks the next claim_next_task call can take">
                Next up: {team.readyTasks.slice(0, 3).map((t) => t.title).join(" · ")}
                {team.readyTasks.length > 3 ? ` +${team.readyTasks.length - 3}` : ""}
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="team-empty">
          <div className="team-empty-icon">
            <IconBots size={20} />
          </div>
          <div>
            <strong>No agents on this team yet</strong>
            <p>
              {otherCount > 0
                ? `${otherCount} live session${otherCount === 1 ? " is" : "s are"} connected elsewhere. Gather them here to share this project's tasks — no restart or new session needed.`
                : "Start an agent with the setup prompt (or open a new session); it registers automatically and appears here to add. Adding a goal with Swarm mode gathers all live sessions for you."}
            </p>
          </div>
        </div>
      )}

      {pendingGoals.length > 0 && (
        <div className="team-pending-goals" title="Goals waiting for tasks — the coordinator breaks them down; you can also add tasks by prompting the team">
          <span className="team-pending-label">Awaiting breakdown</span>
          {pendingGoals.map((g) => (
            <span key={g.id} className={`team-pending-goal priority-${g.priority ?? "normal"}`}>
              {g.title}
              {g.priority && g.priority !== "normal" ? ` · ${g.priority} priority` : ""}
              {g.targetDate ? ` · due ${g.targetDate}` : ""}
              {g.source === "user" ? " · added by you" : ""}
            </span>
          ))}
        </div>
      )}

      <div className="team-goal-box">
        <div className="team-goal-head">
          <div>
            <strong>
              <IconSpark size={13} /> Add a goal for the team
            </strong>
            <span>
              Type the outcome you want. With dispatch on, the coordinator splits it into tasks and every teammate starts
              claiming work through <code>claim_next_task</code>.
            </span>
          </div>
        </div>
        <form className="team-goal-form" onSubmit={(e) => void submitGoal(e)}>
          <input
            className="input"
            placeholder="Goal title — e.g. Add Stripe subscriptions with tests"
            value={goalTitle}
            onChange={(e) => setGoalTitle(e.target.value)}
            aria-label="New goal title"
            maxLength={160}
          />
          <textarea
            className="input team-goal-desc"
            rows={2}
            placeholder="Details / acceptance criteria (optional)"
            value={goalDesc}
            onChange={(e) => setGoalDesc(e.target.value)}
            aria-label="New goal details"
          />
          <textarea
            className="input team-goal-checklist"
            rows={2}
            placeholder={"Checklist — optional to-do list, one task per line (e.g.\n- Add login form\n- Write auth tests\n- Deploy to staging)"}
            value={goalChecklist}
            onChange={(e) => setGoalChecklist(e.target.value)}
            aria-label="New goal checklist"
          />
          <div className="team-goal-options">
            <label className="team-goal-opt">
              <span>Priority</span>
              <select
                className="select"
                value={goalPriority}
                onChange={(e) => setGoalPriority(e.target.value as "low" | "normal" | "high")}
                aria-label="Goal priority"
              >
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
              </select>
            </label>
            <label className="team-goal-opt">
              <span>Target date</span>
              <input
                className="input"
                type="date"
                value={goalTarget}
                onChange={(e) => setGoalTarget(e.target.value)}
                aria-label="Goal target date"
              />
            </label>
            <span className="team-goal-opt-note">
              Checklist lines become real todo tasks immediately — the team claims them without waiting for a plan.
            </span>
          </div>
          <div className="team-goal-row">
            <label className="team-check" title="Coordinator gets a planning prompt, every other team member gets a claim prompt">
              <input type="checkbox" checked={goalSwarm} onChange={(e) => setGoalSwarm(e.target.checked)} />
              <span>
                Dispatch team — coordinator plans, teammates claim tasks automatically
                {goalSwarm && team.members.length === 0 && otherCount === 0 ? " (needs a live agent)" : ""}
              </span>
            </label>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={goalTitle.trim().length < 2 || goalBusy}
            >
              {goalBusy ? "Adding…" : goalSwarm ? "Add goal & assign team" : "Add goal"}
            </button>
          </div>
        </form>
      </div>

      {showAdd && (
        <Modal
          title="Add agents to this project's team"
          subtitle="Move live sessions onto this project. Tasks they held in other projects return to those pools so nothing is lost."
          onClose={() => setShowAdd(false)}
        >
          <div className="team-add-list">
            {otherCount === 0 ? (
              <p className="pair-note">
                Every live session is already on this team. Start another agent session and it will appear here
                automatically.
              </p>
            ) : (
              team.otherSessions.map((s) => (
                <div key={s.sessionId} className="team-add-row">
                  <AgentAvatar name={s.agent} status={s.status} size={30} />
                  <div className="team-add-body">
                    <strong>{s.agent}</strong>
                    <span>
                      {s.project ? `${s.project.name}${s.taskTitle ? ` › ${s.taskTitle}` : ""}` : "No project"} ·{" "}
                      {SESSION_STATUS_LABEL[s.status] ?? s.status}
                      {s.isStale ? " · stale check-in" : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void addMember(s.sessionId, s.agent)}
                    disabled={busy !== null}
                  >
                    {busy === `add:${s.sessionId}` ? "Adding…" : "Add"}
                  </button>
                </div>
              ))
            )}
            <div className="team-add-foot">
              {otherCount > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void gatherAll()}
                  disabled={busy !== null}
                >
                  {busy === "gather" ? "Gathering…" : `Add all ${otherCount}`}
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: "auto" }} onClick={() => setShowAdd(false)}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
