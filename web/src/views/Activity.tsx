import { useEffect, useMemo, useState } from "react";
import { ApiError, api } from "../api";
import { IconActivity, IconAlert, IconDownload, IconRefresh } from "../icons";
import { EmptyNote } from "../ui";
import type { ActivityItem, ProjectSummary } from "../types";
import { EVENT_LABEL, downloadCsv, eventTone, formatDateTime } from "../utils";
import { PageHead } from "./shared";

export const TYPE_GROUPS: Array<{ key: string; label: string; types: string[] }> = [
  { key: "all", label: "All event types", types: [] },
  {
    key: "plan",
    label: "Plans & added tasks",
    types: ["project_created", "project_updated", "plan_submitted", "task_added"],
  },
  {
    key: "work",
    label: "Work & updates",
    types: [
      "task_started",
      "task_completed",
      "task_blocked",
      "task_reopened",
      "task_cancelled",
      "update",
    ],
  },
  { key: "verify", label: "Verification", types: ["task_verified"] },
  { key: "decisions", label: "Decisions", types: ["decision_requested", "decision_resolved"] },
  { key: "sessions", label: "Sessions & rate limits", types: ["rate_limit"] },
];

export function ActivityView({
  token,
  liveTick = 0,
  projects,
  initialProject,
  onUnauthorized,
  onOpenProject,
}: {
  token: string;
  liveTick?: number;
  projects: ProjectSummary[];
  initialProject?: string;
  onUnauthorized: (message: string) => void;
  onOpenProject: (slug: string) => void;
}) {
  const PAGE = 200;
  const [projectFilter, setProjectFilter] = useState(initialProject ?? "");
  const [typeFilter, setTypeFilter] = useState("all");
  const [events, setEvents] = useState<ActivityItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [search, setSearch] = useState("");
  const [searchQ, setSearchQ] = useState("");

  useEffect(() => {
    setProjectFilter(initialProject ?? "");
  }, [initialProject]);

  useEffect(() => {
    const t = window.setTimeout(() => setSearchQ(search.trim()), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        const res = await api.activity(token, {
          project: projectFilter || undefined,
          q: searchQ || undefined,
          limit: PAGE,
          offset: 0,
        });
        if (stop) return;
        setEvents(res.events);
        setTotal(res.total);
        setHasMore(res.hasMore);
        setError(null);
        setLoading(false);
      } catch (err) {
        if (stop) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized(err.message);
          return;
        }
        if (err instanceof ApiError) {
          setError(err.message);
          setLoading(false);
        }
      }
      if (!stop) timer = window.setTimeout(load, 5000);
    };
    setLoading(true);
    void load();
    return () => {
      stop = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [token, projectFilter, searchQ, tick, liveTick, onUnauthorized]);

  async function loadMore() {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await api.activity(token, {
        project: projectFilter || undefined,
        q: searchQ || undefined,
        limit: PAGE,
        offset: events.length,
      });
      setEvents((prev) => {
        const seen = new Set(prev.map((e) => `${e.project.slug}:${e.id}`));
        return [...prev, ...res.events.filter((e) => !seen.has(`${e.project.slug}:${e.id}`))];
      });
      setTotal(res.total);
      setHasMore(res.hasMore);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized(err.message);
      else if (err instanceof ApiError) setError(err.message);
    } finally {
      setLoadingMore(false);
    }
  }

  const group = TYPE_GROUPS.find((g) => g.key === typeFilter);
  const filtered = useMemo(() => {
    if (!group || group.key === "all") return events;
    return events.filter((e) => group.types.includes(e.type));
  }, [events, group]);

  function exportCsv() {
    downloadCsv(
      `command-center-activity-${projectFilter || "all"}.csv`,
      ["Time", "Type", "Project", "Task", "Message", "Actor"],
      filtered.map((e) => [
        formatDateTime(e.createdAt),
        EVENT_LABEL[e.type] ?? e.type,
        e.project.name,
        e.taskTitle ?? "",
        e.message,
        e.actor,
      ]),
    );
  }

  const activeProjectName = projects.find((p) => p.project.slug === projectFilter)?.project.name;

  return (
    <>
      <PageHead
        title={activeProjectName ? `Activity · ${activeProjectName}` : "Activity"}
        sub="Every plan, task change, verification and decision across the workspace. Refreshes every 5 seconds."
      >
        <input
          className="input activity-search"
          type="search"
          placeholder="Search messages, tasks, prompts…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search activity"
        />
        <select
          className="select"
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          aria-label="Filter activity by project"
        >
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.project.slug} value={p.project.slug}>
              {p.project.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          aria-label="Filter activity by type"
        >
          {TYPE_GROUPS.map((g) => (
            <option key={g.key} value={g.key}>
              {g.label}
            </option>
          ))}
        </select>
        <button className="btn btn-ghost" onClick={exportCsv} disabled={filtered.length === 0}>
          <IconDownload size={14} /> Export CSV
        </button>
        <button
          className="btn btn-ghost btn-icon"
          onClick={() => setTick((t) => t + 1)}
          title="Refresh now"
          aria-label="Refresh activity"
        >
          <IconRefresh size={15} />
        </button>
      </PageHead>

      {error && (
        <div className="notice notice-red" style={{ marginBottom: 14 }}>
          <IconAlert size={15} />
          <div>{error}</div>
        </div>
      )}

      <section className="card table-card">
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Type</th>
                <th>Project</th>
                <th>Detail</th>
                <th>Actor</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((e) => (
                <tr key={`${e.project.slug}-${e.id}`}>
                  <td className="td-time" title={new Date(e.createdAt).toLocaleString()}>
                    {formatDateTime(e.createdAt)}
                  </td>
                  <td>
                    <span className={`type-tag tone-${eventTone(e.type)}`}>
                      <i />
                      {EVENT_LABEL[e.type] ?? e.type}
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="link-inline"
                      onClick={() => onOpenProject(e.project.slug)}
                    >
                      {e.project.name}
                    </button>
                  </td>
                  <td className="td-message">
                    <span>{e.message}</span>
                    {e.taskTitle && <em>{e.taskTitle}</em>}
                  </td>
                  <td>
                    <span className={`actor-pill actor-${e.actor}`}>{e.actor}</span>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && !loading && (
                <tr>
                  <td colSpan={5}>
                    <EmptyNote
                      icon={<IconActivity size={18} />}
                      title="No events match these filters"
                      text="Try another project or event type."
                    />
                  </td>
                </tr>
              )}
              {loading && filtered.length === 0 && (
                <tr>
                  <td colSpan={5}>
                    <div className="table-loading">
                      <span className="spinner" /> Loading activity…
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <footer className="table-foot">
          <span>
            Showing {filtered.length} of {events.length} loaded event{events.length === 1 ? "" : "s"}
            {total > events.length ? ` · ${total} in history` : ""}
          </span>
          {hasMore ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void loadMore()}
              disabled={loadingMore}
            >
              {loadingMore ? "Loading…" : "Load older events"}
            </button>
          ) : (
            <span>Newest first</span>
          )}
        </footer>
      </section>
    </>
  );
}
