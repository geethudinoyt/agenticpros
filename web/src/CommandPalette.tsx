import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api } from "./api";
import { IconSearch } from "./icons";
import { StatusPill } from "./ui";
import type { ProjectStatus, SearchResults } from "./types";

export interface PaletteAction {
  id: string;
  label: string;
  sub?: string;
  icon?: ReactNode;
  run: () => void;
}

export interface PaletteProject {
  slug: string;
  name: string;
  status: ProjectStatus;
  percent: number;
}

interface Row {
  key: string;
  section: string;
  label: string;
  sub?: string;
  icon?: ReactNode;
  right?: ReactNode;
  run: () => void;
}

/** Ctrl/Cmd+K command palette: jump to views, projects, tasks or run actions. */
export function CommandPalette({
  open,
  onClose,
  token,
  projects,
  actions,
  onProject,
  onTask,
}: {
  open: boolean;
  onClose: () => void;
  token: string;
  projects: PaletteProject[];
  actions: PaletteAction[];
  onProject: (slug: string) => void;
  onTask: (task: SearchResults["tasks"][number]) => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [tasks, setTasks] = useState<SearchResults["tasks"]>([]);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
    setTasks([]);
    setSearching(false);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    setIndex(0);
    const needle = query.trim();
    if (!open || needle.length < 2 || !token) {
      setTasks([]);
      return;
    }
    let stop = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.search(token, needle);
        if (!stop) setTasks(res.tasks.slice(0, 8));
      } catch {
        if (!stop) setTasks([]);
      } finally {
        if (!stop) setSearching(false);
      }
    }, 150);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [query, open, token]);

  const needle = query.trim().toLowerCase();
  const filteredActions = actions.filter(
    (a) => !needle || a.label.toLowerCase().includes(needle) || (a.sub ?? "").toLowerCase().includes(needle),
  );
  const filteredProjects = projects.filter(
    (p) => !needle || p.name.toLowerCase().includes(needle) || p.slug.toLowerCase().includes(needle),
  );

  const finish = (fn: () => void) => {
    onClose();
    fn();
  };

  const rows: Row[] = [
    ...filteredActions.map((a) => ({
      key: `action:${a.id}`,
      section: "Actions",
      label: a.label,
      sub: a.sub,
      icon: a.icon,
      run: () => finish(a.run),
    })),
    ...filteredProjects.map((p) => ({
      key: `project:${p.slug}`,
      section: "Projects",
      label: p.name,
      sub: `/${p.slug} · ${p.percent}% claimed`,
      icon: <StatusPill status={p.status} />,
      run: () => finish(() => onProject(p.slug)),
    })),
    ...(needle.length >= 2
      ? tasks.map((t) => ({
          key: `task:${t.id}`,
          section: "Tasks",
          label: t.title,
          sub: `${t.project.name} · ${t.status.replace("_", " ")}`,
          icon: <span className={`side-task-dot task-dot-${t.status}`} />,
          run: () => finish(() => onTask(t)),
        }))
      : []),
  ];
  const active = Math.min(index, Math.max(0, rows.length - 1));

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!open) return null;

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => Math.min(rows.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      rows[active]?.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  let lastSection = "";
  return (
    <div
      className="palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-input-row">
          <IconSearch size={15} />
          <input
            ref={inputRef}
            className="palette-input"
            placeholder="Jump to a project, task or action…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            aria-label="Search projects, tasks and actions"
            spellCheck={false}
          />
          <kbd className="kbd">Esc</kbd>
        </div>
        <div className="palette-list" ref={listRef} role="listbox" aria-label="Results">
          {rows.length === 0 && (
            <div className="palette-empty">
              {searching
                ? "Searching tasks…"
                : needle.length >= 2
                  ? `No projects, tasks or actions match “${query.trim()}”.`
                  : "Type to search projects and tasks."}
            </div>
          )}
          {rows.map((row, i) => {
            const header = row.section !== lastSection ? row.section : null;
            lastSection = row.section;
            return (
              <div key={row.key}>
                {header && <div className="palette-section">{header}</div>}
                <button
                  type="button"
                  data-row={i}
                  className={`palette-row ${i === active ? "active" : ""}`}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => row.run()}
                  role="option"
                  aria-selected={i === active}
                >
                  <span className="palette-ico">{row.icon}</span>
                  <span className="palette-text">
                    <strong>{row.label}</strong>
                    {row.sub && <em>{row.sub}</em>}
                  </span>
                  {i === active && <span className="palette-enter">↵</span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
          {searching && <span className="palette-searching">searching tasks…</span>}
        </div>
      </div>
    </div>
  );
}
