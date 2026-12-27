import type { ReactNode } from "react";
import { EmptyNote } from "../ui";
import type { ActivityEvent } from "../types";
import { EVENT_LABEL, eventTone, formatDateTime, timeAgo } from "../utils";

export function PageHead({
  title,
  sub,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-head-text">
        <h1 className="page-title">{title}</h1>
        {sub && <div className="page-sub">{sub}</div>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}

export function Kpi({
  label,
  value,
  sub,
  icon,
  tone,
  visual,
}: {
  label: string;
  value: string;
  sub: string;
  icon: ReactNode;
  tone?: "accent" | "green" | "amber";
  visual?: ReactNode;
}) {
  return (
    <div className={`card kpi ${tone ? `tone-${tone}` : ""}`}>
      <div className="kpi-top">
        <span className="kpi-label">{label}</span>
        <span className="kpi-ico">{icon}</span>
      </div>
      <div className="kpi-value">{value}</div>
      <div className="kpi-sub">{sub}</div>
      {visual && <div className="kpi-visual">{visual}</div>}
    </div>
  );
}

export function BriefText({ brief }: { brief: string }) {
  if (!brief) return <span className="muted">No brief provided.</span>;
  const long = brief.length > 280;
  return (
    <div className="brief-wrap">
      <p className={`brief ${long ? "brief-clamp" : ""}`}>{brief}</p>
      {long && (
        <details className="brief-more">
          <summary>Show full brief</summary>
          <p className="brief-full">{brief}</p>
        </details>
      )}
    </div>
  );
}

export function Timeline({ events }: { events: ActivityEvent[] }) {
  if (events.length === 0) {
    return <EmptyNote title="No activity yet" text="Plan submissions, task changes and decisions appear here." />;
  }
  return (
    <ol className="timeline">
      {events.map((e) => (
        <li className={`timeline-item tone-${eventTone(e.type)}`} key={e.id}>
          <span className="timeline-dot" />
          <div className="timeline-body">
            <div className="timeline-top">
              <span className="timeline-type">{EVENT_LABEL[e.type] ?? e.type}</span>
              <time title={formatDateTime(e.createdAt)}>{timeAgo(e.createdAt)}</time>
            </div>
            <p>{e.message}</p>
            <span className={`actor actor-${e.actor}`}>{e.actor}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}
