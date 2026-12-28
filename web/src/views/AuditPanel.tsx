import { useState } from "react";
import { api } from "../api";
import { IconAlert, IconCheck, IconShield, IconSpark } from "../icons";
import type { AuditItemView, ProjectDetail } from "../types";
import { formatDateTime, formatPct, timeAgo } from "../utils";

const VERDICT_LABEL: Record<string, string> = {
  verified: "Verified",
  done: "Done",
  partial: "Partial",
  not_done: "Not done",
  blocked: "Blocked",
};

function fmtDelta(n: number): string {
  const v = Math.round(n * 10) / 10;
  return `${v > 0 ? "+" : ""}${formatPct(v)} pts`;
}

/**
 * Honest AI audit panel: the connected agent's own AI inspects the real repo / tests / evidence and
 * submits per-task percentDone + findings via submit_audit. The platform computes weighted
 * Audited % — separate from what agents claimed — and flags gaps and stale audits.
 */
export function AuditPanel({
  detail,
  token,
  onChanged,
  onNotify,
}: {
  detail: ProjectDetail;
  token: string;
  onChanged: () => void | Promise<void>;
  onNotify: (kind: "ok" | "err", text: string) => void;
}) {
  const { audit, project, team } = detail;
  const latest = audit.latest;
  const [auditor, setAuditor] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const liveAgents = [
    ...team.members.map((m) => ({ id: m.sessionId, label: `${m.isCoordinator ? "Coordinator · " : ""}${m.agent}`, status: m.status })),
    ...team.otherSessions.map((s) => ({ id: s.sessionId, label: `Other project · ${s.agent}`, status: s.status })),
  ];
  const audited = audit.current.auditedPercent;
  const delta = audit.current.deltaVsClaimed;
  const gaps = latest
    ? latest.items.filter((i) => i.percentDone < 100 || i.findings || i.statusChanged)
    : [];
  const visibleItems: AuditItemView[] = expanded ? gaps : gaps.slice(0, 4);

  async function runAudit() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await api.requestAudit(token, project.slug, auditor || undefined);
      onNotify("ok", `Honest AI audit requested → ${res.agent} (${res.auditTaskCount} task${res.auditTaskCount === 1 ? "" : "s"}). It will inspect the project and submit the audit.`);
      await onChanged();
    } catch (err) {
      onNotify("err", err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className={`card audit-card ${audit.stale && latest ? "is-stale" : ""} ${latest && !audit.stale ? "is-fresh" : ""}`}
      aria-label="Honest AI audit"
      data-has-audit={latest ? "true" : "false"}
      data-audited-percent={audited ?? ""}
      data-stale={audit.stale ? "true" : "false"}
    >
      <div className="audit-head">
        <div className="audit-title-wrap">
          <span className="audit-icon">
            <IconShield size={16} />
          </span>
          <div>
            <h2 className="card-title">
              Honest AI audit
              {latest && !audit.stale && (
                <span className="audit-status fresh">
                  <IconCheck size={10} /> Fresh
                </span>
              )}
              {latest && audit.stale && (
                <span className="audit-status stale">
                  <IconAlert size={10} /> Stale — tasks changed
                </span>
              )}
              {!latest && <span className="audit-status none">Not audited yet</span>}
            </h2>
            <p className="card-sub">
              Not the agents&#39; claims: an agent uses its own AI to inspect the files, tests and acceptance criteria, then
              submits an honest per-task score. The platform computes the weighted <b>Audited %</b>.
            </p>
          </div>
        </div>
        <div className="audit-actions">
          {liveAgents.length > 0 && (
            <select
              className="select audit-auditor"
              value={auditor}
              onChange={(e) => setAuditor(e.target.value)}
              aria-label="Auditor agent"
              title="Which live agent should run the audit"
            >
              <option value="">Auto pick auditor</option>
              {liveAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                  {a.status === "idle" ? "" : ` (${a.status.replace("_", " ")})`}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void runAudit()}
            disabled={busy || liveAgents.length === 0}
            title={
              liveAgents.length === 0
                ? "Start a live agent connected with the Command Center MCP to run an audit"
                : "Queue an honest audit prompt for a live agent — it inspects the repo and calls submit_audit"
            }
          >
            <IconSpark size={13} /> {busy ? "Requesting…" : latest ? "Run AI audit" : "Run first AI audit"}
          </button>
        </div>
      </div>

      {liveAgents.length === 0 && (
        <p className="audit-note">
          No live agent is connected right now. Connect an agent (its own AI does the inspection) to run an honest audit —
          or send it a prompt asking for <code>submit_audit</code> once it is online.
        </p>
      )}

      <div className="audit-body">
        <div className="audit-score">
          <span className="audit-score-label">Audited honest progress</span>
          <div className="audit-score-num">
            {audited !== null ? (
              <>
                {formatPct(audited)}
                <small>%</small>
              </>
            ) : (
              <span className="audit-none">—</span>
            )}
          </div>
          {latest && (
            <div className="audit-score-meta">
              <span className={`audit-delta ${(delta ?? 0) < -0.05 ? "neg" : (delta ?? 0) > 0.05 ? "pos" : "flat"}`}>
                {fmtDelta(delta ?? 0)} vs claimed {formatPct(audit.current.claimedPercent)}%
              </span>
              <span className="audit-by">
                by {latest.auditorAgent} · {timeAgo(latest.createdAt)}
              </span>
            </div>
          )}
        </div>

        <div className="audit-bars">
          <div className="audit-bar-row">
            <span className="audit-bar-label">Claimed</span>
            <div className="audit-track">
              <i className="audit-fill claimed" style={{ width: `${Math.max(0, Math.min(100, audit.current.claimedPercent))}%` }} />
            </div>
            <b>{formatPct(audit.current.claimedPercent)}%</b>
          </div>
          <div className="audit-bar-row">
            <span className="audit-bar-label">Audited</span>
            <div className="audit-track">
              <i
                className={`audit-fill audited ${audited === null ? "empty" : ""}`}
                style={{ width: `${audited === null ? 0 : Math.max(0, Math.min(100, audited))}%` }}
              />
            </div>
            <b>{audited === null ? "—" : `${formatPct(audited)}%`}</b>
          </div>
          {latest && (
            <div className="audit-counts">
              <span className="audit-count ok">
                <b>
                  {latest.tasksDone}/{latest.tasksTotal}
                </b>{" "}
                tasks really done
              </span>
              {latest.overclaimedCount > 0 && (
                <span className="audit-count bad">
                  <b>{latest.overclaimedCount}</b> over-claimed
                </span>
              )}
              {latest.tasksTotal - latest.tasksDone > 0 && (
                <span className="audit-count warn">
                  <b>{latest.tasksTotal - latest.tasksDone}</b> not (fully) done
                </span>
              )}
              {audit.current.counts.in_progress + audit.current.counts.todo > 0 && (
                <span className="audit-count">
                  <b>{audit.current.counts.in_progress + audit.current.counts.todo}</b> open in to-do list
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {audit.stale && audit.staleReasons.length > 0 && (
        <div className="audit-stale-note">
          <IconAlert size={13} />
          <span>
            {latest ? "This audit is outdated: " : ""}
            {audit.staleReasons.join(" · ")}.{latest ? " Run a new AI audit to refresh the honest number." : ""}
          </span>
        </div>
      )}

      {latest && (
        <div className="audit-report">
          {latest.summary && <p className="audit-summary">“{latest.summary}”</p>}
          {visibleItems.length > 0 && (
            <div className="audit-items">
              {visibleItems.map((item) => (
                <div
                  key={item.taskId}
                  className={`audit-item verdict-${item.verdict} ${item.percentDone < 99.5 ? "is-incomplete" : ""} ${
                    item.statusChanged ? "is-changed" : ""
                  }`}
                >
                  <div className="audit-item-top">
                    <span className={`audit-verdict v-${item.verdict}`}>{VERDICT_LABEL[item.verdict] ?? item.verdict}</span>
                    <strong className="audit-item-title">{item.title}</strong>
                    <span className="audit-item-pct">{formatPct(item.percentDone)}% real</span>
                  </div>
                  <div className="audit-item-sub">
                    claimed: {item.statusAtAudit.replace("_", " ")}
                    {item.statusChanged && (
                      <span className="audit-changed">
                        {" "}
                        → now {item.currentStatus.replace("_", " ")}
                      </span>
                    )}
                    {item.percentDone < 99.5 && item.statusAtAudit !== "todo" && item.statusAtAudit !== "in_progress" && (
                      <span className="audit-gap-tag"> gap {Math.round((100 - item.percentDone) * 10) / 10} pts</span>
                    )}
                  </div>
                  {item.findings && <p className="audit-finding">{item.findings}</p>}
                  {item.evidence.length > 0 && (
                    <p className="audit-evidence">
                      Checked: {item.evidence.slice(0, 3).join(" · ")}
                      {item.evidence.length > 3 ? ` +${item.evidence.length - 3}` : ""}
                    </p>
                  )}
                </div>
              ))}
              {gaps.length > 4 && (
                <button type="button" className="btn btn-ghost btn-sm audit-more" onClick={() => setExpanded((v) => !v)}>
                  {expanded ? "Show fewer findings" : `Show all ${gaps.length} findings`}
                </button>
              )}
            </div>
          )}
          {gaps.length === 0 && (
            <p className="audit-all-good">
              <IconCheck size={13} /> Every audited task is genuinely complete according to {latest.auditorAgent}.
            </p>
          )}
          <div className="audit-foot">
            <span>
              Audit {latest.id} · {formatDateTime(latest.createdAt)}
            </span>
            {audit.history.length > 1 && (
              <details className="audit-history">
                <summary>{audit.history.length} audits recorded</summary>
                <ul>
                  {audit.history.map((h) => (
                    <li key={h.id}>
                      <b>{formatPct(h.auditedPercent)}%</b> honest · claimed {formatPct(h.claimedPercent)}% ·{" "}
                      {h.auditorAgent} · {timeAgo(h.createdAt)}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      )}

      {!latest && (
        <div className="audit-empty">
          <div className="audit-empty-mark">
            <IconShield size={18} />
          </div>
          <div>
            <strong>No honest audit yet — claimed {formatPct(audit.current.claimedPercent)}% is unverified reality</strong>
            <p>
              Click <b>Run first AI audit</b>: a live agent inspects the repo, tests and acceptance criteria, then submits a
              per-task honest score. You can also type <code>Run an honest audit</code> in the prompt box below or send it
              from your phone.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
