import qrcode from "qrcode-generator";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { buildAgentSetupPrompt } from "./agentPrompt";
import { API_BASE, ApiError, api } from "./api";
import { CommandPalette, type PaletteAction } from "./CommandPalette";
import { HARNESSES } from "./harnesses";
import { useLiveTick } from "./hooks";
import {
  IconActivity,
  IconAlert,
  IconBots,
  IconChevronRight,
  IconCopy,
  IconHome,
  IconInbox,
  IconPhone,
  IconPlug,
  IconPlus,
  IconProgress,
  IconSearch,
  IconStar,
} from "./icons";
import { parseHash, viewToHash, type View } from "./router";
import { CopyBlock, EditProjectModal, Modal, NewProjectModal } from "./ui";
import {
  ActivityView,
  AgentsView,
  ConnectHome,
  ConnectView,
  InboxView,
  LoadingBlock,
  NotFound,
  OverviewView,
  ProgressesView,
  ProjectView,
} from "./views";
import type { PhonePairInfo, ProjectDetail, SearchResults, WorkspaceOverview } from "./types";
import { copyText, formatPct, timeAgo } from "./utils";

const TOKEN_KEY = "cc_token";
const RANGE_KEY = "cc_range";
const PIN_KEY = "cc_pinned_projects";

function loadPinned(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PIN_KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) return raw.filter((s): s is string => typeof s === "string");
  } catch {
    /* ignore corrupt value */
  }
  return [];
}

function loadRange(): number {
  try {
    const saved = Number(localStorage.getItem(RANGE_KEY));
    if ([7, 14, 30, 90].includes(saved)) return saved;
  } catch {
    /* ignore */
  }
  return 14;
}

function loadToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Render a QR code entirely in the browser (no external service) as an SVG data URL. */
function phoneQrDataUrl(text: string): string {
  try {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const svg = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } catch {
    return "";
  }
}

function viewKey(v: View): string {
  if (v.name === "project") return `project:${v.slug}`;
  if (v.name === "activity") return `activity:${v.project ?? "all"}`;
  return v.name;
}

export default function App() {
  const [token, setToken] = useState<string>(loadToken);
  const [authMessage, setAuthMessage] = useState("");
  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [view, setView] = useState<View>(() => parseHash(window.location.hash));
  const [connError, setConnError] = useState<string | null>(null);
  const [modal, setModal] = useState<"new" | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [promptModal, setPromptModal] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [pairInfo, setPairInfo] = useState<PhonePairInfo | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [taskResults, setTaskResults] = useState<SearchResults["tasks"]>([]);
  const [rangeDays, setRangeDays] = useState<number>(loadRange);
  const [pinned, setPinned] = useState<string[]>(loadPinned);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const welcomeChecked = useRef(false);
  const liveTick = useLiveTick(token);
  const searchRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  function changeRange(days: number) {
    setRangeDays(days);
    try {
      localStorage.setItem(RANGE_KEY, String(days));
    } catch {
      /* ignore */
    }
  }

  const navigate = useCallback((next: View) => {
    const hash = viewToHash(next);
    if (window.location.hash !== hash) window.location.hash = hash;
    setEditOpen(false);
    setView(next);
  }, []);

  useEffect(() => {
    const onHash = () => setView(parseHash(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      const isCmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      const isSlash = e.key === "/" && !typing;
      if (isCmdK) {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (isSlash) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const unauthorized = useCallback((message: string) => {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* ignore */
    }
    setToken("");
    setOverview(null);
    setDetail(null);
    setConnError(null);
    setAuthMessage(message || "Your token was rejected. Paste a valid workspace token.");
  }, []);

  // First visit with no connected agents → offer the one-paste setup prompt for any agent/IDE.
  useEffect(() => {
    if (!overview || welcomeChecked.current) return;
    welcomeChecked.current = true;
    if (overview.sessions.summary.total > 0) return;
    try {
      if (localStorage.getItem("cc_welcome_done") === "1") return;
    } catch {
      /* ignore */
    }
    setWelcomeOpen(true);
  }, [overview]);

  function dismissWelcome() {
    setWelcomeOpen(false);
    try {
      localStorage.setItem("cc_welcome_done", "1");
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Workspace overview: powers the sidebar, pending badges and the home view.
  useEffect(() => {
    if (!token) return;
    let stop = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        const o = await api.overview(token, rangeDays);
        if (stop) return;
        setOverview(o);
        setConnError(null);
        setAuthMessage("");
      } catch (err) {
        if (stop) return;
        if (err instanceof ApiError && err.status === 401) {
          unauthorized(err.message);
          return;
        }
        if (err instanceof ApiError) setConnError(err.message);
      }
      if (!stop) timer = window.setTimeout(load, 4000);
    };
    void load();
    return () => {
      stop = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [token, unauthorized, rangeDays, liveTick]);

  // Selected project detail (only while a project view is open).
  useEffect(() => {
    const slug = view.name === "project" ? view.slug : null;
    if (!token || !slug) return;
    let stop = false;
    let timer: number | undefined;
    setDetail((prev) => (prev && prev.project.slug === slug ? prev : null));
    const load = async () => {
      try {
        const d = await api.getProject(token, slug);
        if (stop) return;
        setDetail(d);
        setConnError(null);
        // Keep the sidebar/project badges in sync with the detail we just loaded,
        // even before the slower workspace overview poll comes around.
        setOverview((prev) => {
          if (!prev) return prev;
          const idx = prev.projects.findIndex((p) => p.project.slug === d.project.slug);
          if (idx === -1) return prev;
          const cur = prev.projects[idx];
          const nextLast = d.events[0]?.createdAt ?? cur.lastActivityAt;
          const nextPending = d.pendingDecisions.length;
          if (
            cur.progress.percent === d.progress.percent &&
            cur.progress.verifiedPercent === d.progress.verifiedPercent &&
            cur.progress.remaining === d.progress.remaining &&
            cur.pendingDecisions === nextPending &&
            cur.project.status === d.project.status &&
            cur.lastActivityAt === nextLast
          ) {
            return prev;
          }
          const projects = [...prev.projects];
          projects[idx] = {
            ...cur,
            project: d.project,
            progress: d.progress,
            pendingDecisions: nextPending,
            lastActivityAt: nextLast,
          };
          return { ...prev, projects };
        });
      } catch (err) {
        if (stop) return;
        if (err instanceof ApiError && err.status === 401) {
          unauthorized(err.message);
          return;
        }
        if (err instanceof ApiError) setConnError(err.message);
      }
      if (!stop) timer = window.setTimeout(load, 2500);
    };
    void load();
    return () => {
      stop = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [token, view, unauthorized, liveTick]);

  const refreshOverview = useCallback(async () => {
    if (!token) return;
    try {
      const o = await api.overview(token, rangeDays);
      setOverview(o);
      setConnError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        unauthorized(err.message);
      } else if (err instanceof ApiError) {
        setConnError(err.message);
      }
    }
  }, [token, unauthorized, rangeDays]);

  // Visiting Overview or Needs input should show fresh workspace numbers right away,
  // not whatever the last background poll saw.
  useEffect(() => {
    if (!token) return;
    if (view.name === "overview" || view.name === "inbox" || view.name === "agents") {
      void refreshOverview();
    }
  }, [view.name, token, refreshOverview]);

  // Sidebar task search (debounced, only for queries of 2+ characters).
  useEffect(() => {
    const needle = query.trim();
    if (!token || needle.length < 2) {
      setTaskResults([]);
      return;
    }
    let stop = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.search(token, needle);
        if (!stop) setTaskResults(res.tasks);
      } catch {
        if (!stop) setTaskResults([]);
      }
    }, 180);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [token, query]);

  const refreshDetail = useCallback(
    async (slug: string) => {
      if (!token) return;
      try {
        const d = await api.getProject(token, slug);
        setDetail(d);
        setConnError(null);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          unauthorized(err.message);
        } else if (err instanceof ApiError) {
          setConnError(err.message);
        }
      }
    },
    [token, unauthorized],
  );

  async function handleCreate(input: { name: string; slug?: string; brief: string }) {
    const res = await api.createProject(token, input);
    setModal(null);
    setToast({ kind: "ok", text: `Project "${res.project.name}" created` });
    await refreshOverview();
    navigate({ name: "project", slug: res.project.slug });
  }

  async function handleResolve(
    id: string,
    status: "approved" | "denied" | "answered",
    response: string,
  ) {
    await api.resolveDecision(token, id, { status, response });
    setToast({
      kind: "ok",
      text:
        status === "approved"
          ? "Approved — the agent can read your decision"
          : status === "denied"
            ? "Denied — the agent will see your decision"
            : "Answer sent to the agent",
    });
    await refreshOverview();
    if (view.name === "project") await refreshDetail(view.slug);
  }

  async function handleVerify(taskId: string) {
    if (view.name !== "project") return;
    const slug = view.slug;
    await api.verifyTask(token, slug, taskId);
    setToast({ kind: "ok", text: "Task marked verified" });
    await refreshDetail(slug);
    void refreshOverview();
  }

  async function handleCancelTask(taskId: string) {
    if (view.name !== "project") return;
    const slug = view.slug;
    await api.cancelTask(token, slug, taskId);
    setToast({ kind: "ok", text: "Task cancelled" });
    await refreshDetail(slug);
    void refreshOverview();
  }

  async function handleEditSave(input: { name: string; brief: string; repoPath: string }) {
    if (view.name !== "project") return;
    const slug = view.slug;
    await api.updateProject(token, slug, input);
    setEditOpen(false);
    setToast({ kind: "ok", text: "Project updated" });
    await refreshDetail(slug);
    await refreshOverview();
  }

  async function handleEditDelete() {
    if (view.name !== "project") return;
    const slug = view.slug;
    const name = detail?.project.name ?? slug;
    await api.deleteProject(token, slug);
    setEditOpen(false);
    setToast({ kind: "ok", text: `Project "${name}" deleted` });
    navigate({ name: "overview" });
    await refreshOverview();
  }

  function acceptToken(raw: string, fromLocal = false) {
    const clean = raw.trim();
    if (!clean) return;
    try {
      localStorage.setItem(TOKEN_KEY, clean);
      if (fromLocal) localStorage.setItem("cc_local", "1");
      else localStorage.removeItem("cc_local");
    } catch {
      /* ignore */
    }
    setAuthMessage("");
    setToken(clean);
  }

  if (!token) {
    return <ConnectHome message={authMessage} onToken={acceptToken} />;
  }

  let isLocalSession = false;
  try {
    isLocalSession = localStorage.getItem("cc_local") === "1";
  } catch {
    isLocalSession = false;
  }

  const projects = overview?.projects ?? [];
  const pendingCount = projects.reduce((sum, p) => sum + p.pendingDecisions, 0);
  const sessionTotal = overview?.sessions.summary.total ?? 0;
  const sessionActive = overview?.sessions.summary.active ?? 0;
  const rateLimitedCount = overview?.sessions.summary.rateLimited ?? 0;

  const agentPrompt = overview
    ? buildAgentSetupPrompt({
        token,
        mcpUrl: `${API_BASE}/mcp`,
        dashboardUrl: `${window.location.origin}${window.location.pathname}`,
        workspaceName: overview.workspace.name,
        projects: overview.projects.map((p) => ({
          slug: p.project.slug,
          name: p.project.name,
          status: p.project.status,
          percent: p.progress.percent,
          verifiedPercent: p.progress.verifiedPercent,
          remaining: p.progress.remaining,
        })),
        currentSlug: view.name === "project" ? view.slug : undefined,
      })
    : "";

  async function handlePairPhone() {
    if (pairBusy) return;
    setPairBusy(true);
    try {
      const info = await api.pairPhone(token);
      setPairInfo(info);
    } catch (err) {
      setToast({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setPairBusy(false);
    }
  }

  async function handleCopyPrompt() {
    if (!agentPrompt) return;
    const ok = await copyText(agentPrompt);
    if (ok) {
      setToast({ kind: "ok", text: "Agent setup prompt copied — paste it into any AI agent" });
    } else {
      setPromptModal(true);
    }
  }
  function togglePin(slug: string) {
    setPinned((prev) => {
      const next = prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug];
      try {
        localStorage.setItem(PIN_KEY, JSON.stringify(next));
      } catch {
        /* ignore quota/private mode */
      }
      return next;
    });
  }
  const q = query.trim().toLowerCase();
  const filteredProjects = [...projects]
    .filter(
      (s) =>
        !q ||
        s.project.name.toLowerCase().includes(q) ||
        s.project.slug.toLowerCase().includes(q),
    )
    .sort((a, b) => {
      const pinDiff = Number(pinned.includes(b.project.slug)) - Number(pinned.includes(a.project.slug));
      if (pinDiff !== 0) return pinDiff;
      return (b.lastActivityAt ?? b.project.updatedAt).localeCompare(
        a.lastActivityAt ?? a.project.updatedAt,
      );
    });
  function crumbs(): ReactNode {
    if (view.name === "overview") {
      return (
        <>
          <IconHome size={15} />
          <span>Overview</span>
        </>
      );
    }
    if (view.name === "progresses") {
      return (
        <>
          <IconProgress size={15} />
          <span>Progresses</span>
        </>
      );
    }
    if (view.name === "agents") {
      return (
        <>
          <IconBots size={15} />
          <span>Agents</span>
        </>
      );
    }
    if (view.name === "inbox") {
      return (
        <>
          <IconInbox size={15} />
          <span>Needs input</span>
        </>
      );
    }
    if (view.name === "connect") {
      return (
        <>
          <IconPlug size={15} />
          <span>Connect agents</span>
        </>
      );
    }
    if (view.name === "activity") {
      const name = view.project
        ? projects.find((p) => p.project.slug === view.project)?.project.name
        : null;
      return (
        <>
          <IconActivity size={15} />
          <button className="crumb-link" type="button" onClick={() => navigate({ name: "activity" })}>
            Activity
          </button>
          {name && (
            <>
              <IconChevronRight size={12} />
              <span>{name}</span>
            </>
          )}
        </>
      );
    }
    const name =
      projects.find((p) => p.project.slug === view.slug)?.project.name ??
      detail?.project.name ??
      view.slug;
    return (
      <>
        <button className="crumb-link" type="button" onClick={() => navigate({ name: "overview" })}>
          Projects
        </button>
        <IconChevronRight size={12} />
        <span>{name}</span>
      </>
    );
  }

  const pairQr = pairInfo && pairInfo.urls[0] ? phoneQrDataUrl(pairInfo.urls[0]) : "";
  const paletteActions: PaletteAction[] = [
    { id: "new", label: "New project", sub: "Create a project manually", icon: <IconPlus size={14} />, run: () => setModal("new") },
    { id: "prompt", label: "Copy agent prompt", sub: "Connect any AI agent to this workspace", icon: <IconCopy size={14} />, run: () => void handleCopyPrompt() },
    { id: "pair", label: "Pair phone", sub: "Live approvals and alerts on Android over Wi-Fi", icon: <IconPhone size={14} />, run: () => void handlePairPhone() },
    { id: "overview", label: "Overview", sub: "Go to Overview", icon: <IconHome size={14} />, run: () => navigate({ name: "overview" }) },
    { id: "progresses", label: "Progresses", sub: "Go to Progresses", icon: <IconProgress size={14} />, run: () => navigate({ name: "progresses" }) },
    { id: "agents", label: "Agents", sub: "Go to live sessions", icon: <IconBots size={14} />, run: () => navigate({ name: "agents" }) },
    { id: "inbox", label: "Needs input", sub: "Go to requests waiting for you", icon: <IconInbox size={14} />, run: () => navigate({ name: "inbox" }) },
    { id: "activity", label: "Activity", sub: "Go to the activity table", icon: <IconActivity size={14} />, run: () => navigate({ name: "activity" }) },
    { id: "connect", label: "Connect agents", sub: "Setup prompt and harness config", icon: <IconPlug size={14} />, run: () => navigate({ name: "connect" }) },
  ];

  let body: ReactNode;
  if (!overview) {
    body = (
      <LoadingBlock
        error={connError}
        onRetry={() => {
          setConnError(null);
          void refreshOverview();
        }}
      />
    );
  } else if (view.name === "overview") {
    body = (
      <OverviewView
        overview={overview}
        agentPrompt={agentPrompt}
        days={rangeDays}
        onDaysChange={changeRange}
        onCopyPrompt={() => void handleCopyPrompt()}
        onResolve={handleResolve}
        onOpenProject={(slug) => navigate({ name: "project", slug })}
        onOpenActivity={() => navigate({ name: "activity" })}
        onOpenAgents={() => navigate({ name: "agents" })}
        onNewProject={() => setModal("new")}
        onConnect={() => navigate({ name: "connect" })}
      />
    );
  } else if (view.name === "progresses") {
    body = (
      <ProgressesView
        token={token}
        liveTick={liveTick}
        onUnauthorized={unauthorized}
        onOpenProject={(slug) => navigate({ name: "project", slug })}
        onOverview={() => navigate({ name: "overview" })}
      />
    );
  } else if (view.name === "agents") {
    body = (
      <AgentsView
        overview={overview}
        onOpenProject={(slug) => navigate({ name: "project", slug })}
        onConnect={() => navigate({ name: "connect" })}
      />
    );
  } else if (view.name === "inbox") {
    body = (
      <InboxView
        overview={overview}
        onResolve={handleResolve}
        onOpenProject={(slug) => navigate({ name: "project", slug })}
        onOverview={() => navigate({ name: "overview" })}
      />
    );
  } else if (view.name === "activity") {
    body = (
      <ActivityView
        token={token}
        liveTick={liveTick}
        projects={overview.projects}
        initialProject={view.project}
        onUnauthorized={unauthorized}
        onOpenProject={(slug) => navigate({ name: "project", slug })}
      />
    );
  } else if (view.name === "connect") {
    body = (
      <ConnectView
        token={token}
        projects={overview.projects}
        defaultSlug={detail?.project.slug}
        agentPrompt={agentPrompt}
        onCopyPrompt={() => void handleCopyPrompt()}
      />
    );
  } else {
    const slug = view.slug;
    const exists = overview.projects.some((p) => p.project.slug === slug);
    if (detail && detail.project.slug === slug) {
      body = (
        <ProjectView
          detail={detail}
          token={token}
          liveTick={liveTick}
          pinned={pinned.includes(detail.project.slug)}
          onTogglePin={() => togglePin(detail.project.slug)}
          onResolve={handleResolve}
          onVerify={handleVerify}
          onCancel={handleCancelTask}
          onEdit={() => setEditOpen(true)}
          onConnect={() => navigate({ name: "connect" })}
          onTeamChanged={async () => {
            if (view.name === "project") {
              await refreshDetail(view.slug);
              void refreshOverview();
            }
          }}
          onNotify={(kind, text) => setToast({ kind, text })}
        />
      );
    } else if (!exists) {
      body = <NotFound onOverview={() => navigate({ name: "overview" })} />;
    } else {
      body = (
        <LoadingBlock
          error={connError}
          onRetry={() => {
            setConnError(null);
            void refreshDetail(slug);
          }}
        />
      );
    }
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <button
          className="side-brand"
          type="button"
          onClick={() => navigate({ name: "overview" })}
          title="Overview"
        >
          <div className="brand-mark" aria-hidden="true">
            <span />
          </div>
          <div className="brand-text">
            <strong>Command Center</strong>
            <span>{overview?.workspace.name ?? "Workspace"}</span>
          </div>
        </button>

        <div className="side-search">
          <IconSearch size={14} />
          <input
            ref={searchRef}
            className="side-search-input"
            placeholder="Search projects"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search projects"
          />
          <kbd className="kbd">Ctrl K</kbd>
        </div>

        <nav className="nav" aria-label="Main">
          <button
            type="button"
            className={`nav-item ${view.name === "overview" ? "active" : ""}`}
            onClick={() => navigate({ name: "overview" })}
          >
            <IconHome size={16} />
            <span>Overview</span>
          </button>
          <button
            type="button"
            className={`nav-item ${view.name === "progresses" ? "active" : ""}`}
            onClick={() => navigate({ name: "progresses" })}
          >
            <IconProgress size={16} />
            <span>Progresses</span>
          </button>
          <button
            type="button"
            className={`nav-item ${view.name === "agents" ? "active" : ""}`}
            onClick={() => navigate({ name: "agents" })}
          >
            <IconBots size={16} />
            <span>Agents</span>
            {sessionTotal > 0 && (
              <span className={`nav-badge ${rateLimitedCount > 0 ? "" : "nav-badge-muted"}`}>
                {rateLimitedCount > 0 ? `${rateLimitedCount} paused` : sessionActive}
              </span>
            )}
          </button>
          <button
            type="button"
            className={`nav-item ${view.name === "inbox" ? "active" : ""}`}
            onClick={() => navigate({ name: "inbox" })}
          >
            <IconInbox size={16} />
            <span>Needs input</span>
            {pendingCount > 0 && <span className="nav-badge">{pendingCount}</span>}
          </button>
          <button
            type="button"
            className={`nav-item ${view.name === "activity" ? "active" : ""}`}
            onClick={() => navigate({ name: "activity" })}
          >
            <IconActivity size={16} />
            <span>Activity</span>
          </button>
          <button
            type="button"
            className={`nav-item ${view.name === "connect" ? "active" : ""}`}
            onClick={() => navigate({ name: "connect" })}
          >
            <IconPlug size={16} />
            <span>Connect agents</span>
          </button>
        </nav>

        <div className="side-section">
          <span>Projects</span>
          <button
            type="button"
            className="side-add"
            onClick={() => setModal("new")}
            title="New project"
            aria-label="New project"
          >
            <IconPlus size={14} />
          </button>
        </div>

        <div className="side-projects">
          {filteredProjects.length === 0 && taskResults.length === 0 && (
            <p className="side-empty">
              {q ? "No projects or tasks match your search." : "No projects yet — create one below."}
            </p>
          )}
          {filteredProjects.map((s) => {
            const active = view.name === "project" && view.slug === s.project.slug;
            const p = s.project;
            return (
              <div key={p.id} className={`side-project-wrap ${pinned.includes(p.slug) ? "is-pinned" : ""}`} data-project={p.slug} data-pinned={pinned.includes(p.slug) ? "true" : "false"}>
              <button
                type="button"
                className={`side-project ${active ? "active" : ""}`}
                onClick={() => navigate({ name: "project", slug: p.slug })}
                title={`${p.name} · /${p.slug}`}
              >
                <div className="sp-top">
                  <span className={`status-dot status-${p.status}`} />
                  <span className="sp-name">{p.name}</span>
                  {s.pendingDecisions > 0 && (
                    <span
                      className="sp-pending"
                      title={`${s.pendingDecisions} request(s) waiting for you`}
                    >
                      {s.pendingDecisions}
                    </span>
                  )}
                  <span className="sp-pct">{formatPct(s.progress.percent)}%</span>
                </div>
                <div className="sp-bar">
                  <span
                    className="sp-claimed"
                    style={{
                      width: `${Math.max(0, s.progress.percent - s.progress.verifiedPercent)}%`,
                    }}
                  />
                  <span className="sp-verified" style={{ width: `${s.progress.verifiedPercent}%` }} />
                </div>
                <div className="sp-sub">
                  <span>
                    {p.status === "planning"
                      ? "Waiting for plan"
                      : p.status === "complete"
                        ? "Complete"
                        : `${s.progress.remaining} task${s.progress.remaining === 1 ? "" : "s"} left`}
                  </span>
                  <span className="sp-time">
                    {s.lastActivityAt ? timeAgo(s.lastActivityAt) : ""}
                  </span>
                </div>
              </button>
              <button
                type="button"
                className={`side-pin ${pinned.includes(p.slug) ? "is-pinned" : ""}`}
                onClick={() => togglePin(p.slug)}
                aria-label={pinned.includes(p.slug) ? `Unpin ${p.name}` : `Pin ${p.name}`}
                aria-pressed={pinned.includes(p.slug)}
                title={pinned.includes(p.slug) ? "Unpin project" : "Pin project to top"}
              >
                <IconStar size={13} filled={pinned.includes(p.slug)} />
              </button>
              </div>
            );
          })}
          {q.length >= 2 && taskResults.length > 0 && (
            <div className="side-task-results">
              <div className="side-task-head">
                <span>Tasks</span>
                <span className="side-count">{taskResults.length}</span>
              </div>
              {taskResults.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="side-task-item"
                  title={`${t.title} · ${t.project.name}`}
                  onClick={() => {
                    navigate({ name: "project", slug: t.project.slug });
                    setQuery("");
                  }}
                >
                  <span className={`side-task-dot task-dot-${t.status}`} />
                  <span className="side-task-text">
                    <strong>{t.title}</strong>
                    <em>
                      {t.project.name} · {t.status.replace("_", " ")}
                    </em>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <button type="button" className="btn btn-primary btn-block" onClick={() => setModal("new")}>
          <IconPlus size={14} /> New project
        </button>

        <div className="side-foot">
          <div className="conn-row">
            <span className={`conn-dot ${connError ? "conn-err" : "conn-ok"}`} />
            <span>{connError ? "API unreachable" : "Live"}</span>
            <span className="conn-url" title={API_BASE}>
              {API_BASE.replace(/^https?:\/\//, "")}
            </span>
          </div>
          {isLocalSession ? (
            <span className="local-note">Auto-connected · local engine</span>
          ) : (
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                try {
                  localStorage.removeItem("cc_local");
                } catch {
                  /* ignore */
                }
                unauthorized("");
              }}
            >
              Disconnect token
            </button>
          )}
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="crumbs">{crumbs()}</div>
          <div className="top-actions">
            {connError ? (
              <span className="chip chip-err" title={connError}>
                Reconnecting…
              </span>
            ) : (
              <span className="chip chip-live" title="Connected to your local engine — live updates via SSE">
                <i className="live-dot" /> Live
              </span>
            )}
            <button
              type="button"
              className="chip chip-jump"
              onClick={() => setPaletteOpen(true)}
              title="Jump to a project, task or action (Ctrl K)"
            >
              <IconSearch size={13} />
              <span className="chip-jump-label">Jump to…</span>
              <kbd className="kbd kbd-chip">Ctrl K</kbd>
            </button>
            {pendingCount > 0 && (
              <button
                type="button"
                className="chip chip-amber"
                onClick={() => navigate({ name: "inbox" })}
                title="Open requests waiting for you"
              >
                <span className="chip-dot" /> {pendingCount} waiting for you
              </button>
            )}
            <button
              type="button"
              className="chip"
              onClick={() => void handlePairPhone()}
              disabled={pairBusy}
              title="Pair an Android phone on the same Wi-Fi for live alerts and approvals"
            >
              <IconPhone size={13} /> Pair phone
            </button>
            <button
              type="button"
              className="chip chip-accent"
              onClick={() => void handleCopyPrompt()}
              title="Copy a setup prompt that connects any AI agent to this workspace"
            >
              <IconCopy size={13} /> Copy agent prompt
            </button>
          </div>
        </header>
        <div className="content view-enter" key={viewKey(view)}>
          {body}
        </div>
      </main>

      {welcomeOpen &&
        (() => {
          const named = HARNESSES.filter((h) => !h.id.startsWith("generic-"));
          return (
            <Modal
              title="Connect your first AI agent"
              subtitle={`One setup prompt works for every MCP-capable agent — ${named.length}+ harnesses including Antigravity, Claude Code, OpenCode, Codex, Cursor, Qoder, Devin, Command Code, Kilo, Zed, Hermes, Windsurf, Cline, Roo, Amp, Warp, Kiro and Trae.`}
              onClose={dismissWelcome}
            >
              <div className="welcome-body">
                <div className="welcome-steps">
                  <div>
                    <span className="step-n">1</span>
                    <div>
                      <strong>Copy the setup prompt</strong>
                      <p>It already contains your engine URL, workspace token and live project state.</p>
                    </div>
                  </div>
                  <div>
                    <span className="step-n">2</span>
                    <div>
                      <strong>Paste it as the first message in your agent</strong>
                      <p>
                        The agent installs the Command Center MCP in itself (stdio wrapper or remote HTTP),
                        registers its session, then creates or picks the project for your repository and submits a plan.
                      </p>
                    </div>
                  </div>
                  <div>
                    <span className="step-n">3</span>
                    <div>
                      <strong>Keep working normally</strong>
                      <p>
                        Goals, weighted tasks, parallel sessions, rate limits and approval requests appear here in
                        real time — from every agent and every project on this machine.
                      </p>
                    </div>
                  </div>
                </div>
                <div className="welcome-harnesses" aria-label="Supported agents and IDEs">
                  {named.slice(0, 18).map((h) => (
                    <span className="kpi-chip" key={h.id}>
                      {h.name}
                    </span>
                  ))}
                  <span className="kpi-chip">+{named.length - 18} more</span>
                </div>
                <div className="form-actions">
                  <button type="button" className="btn btn-ghost" onClick={dismissWelcome}>
                    Not now
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      dismissWelcome();
                      navigate({ name: "connect" });
                    }}
                  >
                    Setup per agent / IDE
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      void handleCopyPrompt();
                      dismissWelcome();
                    }}
                  >
                    <IconCopy size={14} /> Copy setup prompt
                  </button>
                </div>
              </div>
            </Modal>
          );
        })()}
      {modal === "new" && <NewProjectModal onClose={() => setModal(null)} onCreate={handleCreate} />}
      {editOpen && detail && (
        <EditProjectModal
          project={detail.project}
          onClose={() => setEditOpen(false)}
          onSave={handleEditSave}
          onDelete={handleEditDelete}
        />
      )}
      {pairInfo && (
        <Modal
          title="Pair your Android phone"
          subtitle="Scan the QR code with your phone camera on the same Wi-Fi — it opens the phone page and pairs automatically. Everything stays between the phone and this engine, no cloud."
          onClose={() => setPairInfo(null)}
        >
          <div className="pair-grid">
            <div className="pair-qr">
              {pairQr ? (
                <img
                  src={pairQr}
                  width={212}
                  height={212}
                  alt="QR code — scan with your phone camera to open the Command Center phone page"
                />
              ) : (
                <div className="pair-qr-fallback">QR unavailable — use the link below</div>
              )}
            </div>
            <div className="pair-side">
              <span className="pair-side-label">Scan with your phone camera</span>
              <p className="pair-qr-hint">
                Google Lens, Samsung Camera or any QR scanner opens the phone page on the same Wi-Fi and pairs this
                phone automatically — then tap <b>Enable alerts</b>.
              </p>
              <div className="pair-code" aria-label={`Pairing code ${pairInfo.code}`}>
                {pairInfo.code}
              </div>
              <p className="pair-qr-hint">
                No camera? Open the link below and type this 6-character code — it is valid for 10 minutes.
              </p>
            </div>
          </div>
          {pairInfo.ips.length === 0 && (
            <div className="notice notice-amber" style={{ marginBottom: 10 }}>
              <IconAlert size={15} />
              <div>
                No Wi-Fi/LAN address was found on this computer. Connect it to Wi-Fi (or a hotspot),
                then press Pair phone again.
              </div>
            </div>
          )}
          <div className="stack stack-sm">
            {(pairInfo.publicUrls ?? []).map((url) => (
              <CopyBlock key={url} label="Public HTTPS link (works anywhere · system notifications enabled)" value={url} />
            ))}
            {(pairInfo.tailscaleUrls ?? []).map((url) => (
              <CopyBlock key={url} label="Remote link · Tailscale (works anywhere both devices have Tailscale)" value={url} />
            ))}
            {(pairInfo.lanUrls ?? pairInfo.urls).map((url, i) => (
              <CopyBlock key={url} label={i === 0 ? "Same Wi-Fi link (auto-fills the code)" : `Alternate LAN address ${i + 1}`} value={url} />
            ))}
            {(() => {
              if (!pairInfo.urls[0]) return null;
              try {
                const origin = new URL(pairInfo.urls[0]).origin;
                const deepLink = `commandcenter://pair?base=${encodeURIComponent(origin)}&code=${pairInfo.code}`;
                return (
                  <>
                    <div className="pair-android">
                      <div className="pair-android-title">
                        <IconPhone size={13} /> Android app
                        <span>· background alerts, foreground service</span>
                      </div>
                      <p>
                        Install the <b>Android APK</b> from the GitHub release, then{" "}
                        <a href={deepLink}>open this link on your phone</a> — or copy the engine URL and enter the code
                        above in the app. Alerts keep arriving with the app in the background or closed (quiet
                        foreground notification; no push relay or cloud needed).
                      </p>
                    </div>
                    <CopyBlock label="Android deep link (commandcenter://pair)" value={deepLink} />
                  </>
                );
              } catch {
                return null;
              }
            })()}
          </div>
          {!pairInfo.publicUrl && !(pairInfo.tailscaleUrls && pairInfo.tailscaleUrls.length > 0) && (
            <p className="pair-note" style={{ marginTop: 10 }}>
              <b>Away from the laptop?</b> This QR works on the same Wi-Fi. For anywhere access without any server code:
              install <b>Tailscale</b> on this laptop and your phone (private VPN), then reopen Pair phone — an anywhere
              link + QR appear automatically. Or run an HTTPS tunnel to this engine and start it with{" "}
              <code>PUBLIC_URL=https://your-tunnel-host</code>. HTTPS also unlocks real system notifications and the
              service worker on the phone.
            </p>
          )}
          <ol className="pair-steps" style={{ marginTop: 14 }}>
            <li>Keep the phone and this computer on the same Wi-Fi network.</li>
            <li>
              Scan the QR (or open a link above) — the code is entered for you. You can also use{" "}
              <code>http://&lt;computer-ip&gt;:{pairInfo.port}/phone</code> and type the code.
            </li>
            <li>
              On the phone tap <b>Enable alerts</b> so a chime, vibration and banner fire when an agent needs
              approval, hits a rate limit, or a project reaches 100%.
            </li>
            <li>
              <b>Use other apps while waiting:</b> once alerts are on, the phone page keeps a silent inaudible
              audio loop running so Chrome keeps the tab alive in the background — alerts still reach you while
              you scroll Instagram or switch apps. Keep the tab open (or add it to your home screen); closing the
              browser stops alerts on plain Wi-Fi HTTP.
            </li>
          </ol>
          <p className="pair-note">
            <b>Private &amp; local:</b> the phone page is served by this engine directly, not by Vercel.
            Approve / Deny / Send answer on the phone and the waiting agent continues immediately via{" "}
            <code>wait_for_decision</code>. Pairing lasts until the engine restarts. Over plain Wi-Fi HTTP browsers
            cannot show system notifications while the tab is in the background, so alerts use sound, vibration
            and in-page banners (system notifications work when the page is served over HTTPS or localhost).
          </p>
        </Modal>
      )}
      {promptModal && (
        <Modal
          title="Agent setup prompt"
          subtitle="Clipboard access is blocked in this browser. Select the text below and copy it manually (Ctrl / Cmd + C)."
          onClose={() => setPromptModal(false)}
          wide
        >
          <textarea
            ref={promptRef}
            className="input prompt-fallback"
            readOnly
            rows={20}
            value={agentPrompt}
            onFocus={(e) => e.currentTarget.select()}
            aria-label="Agent setup prompt"
          />
          <div className="form-actions" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                promptRef.current?.focus();
                promptRef.current?.select();
              }}
            >
              Select all
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setPromptModal(false)}>
              Close
            </button>
          </div>
        </Modal>
      )}
      {overview && (
        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          token={token}
          projects={overview.projects.map((p) => ({
            slug: p.project.slug,
            name: p.project.name,
            status: p.project.status,
            percent: p.progress.percent,
          }))}
          actions={paletteActions}
          onProject={(slug) => navigate({ name: "project", slug })}
          onTask={(t) => navigate({ name: "project", slug: t.project.slug })}
        />
      )}
      {toast && (
        <div className={`toast toast-${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
