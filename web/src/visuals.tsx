import { useId } from "react";
import type { HistoryPoint } from "./types";

/* ------------------------------- agent avatars ----------------------------- */

const AVATAR_PALETTES: Array<[string, string]> = [
  ["#6f7cff", "#b6c2ff"],
  ["#25b98a", "#4cc2ff"],
  ["#e0a24a", "#f07a78"],
  ["#a78bfa", "#7c9cff"],
  ["#22b8cf", "#6ee7d8"],
  ["#ef6b78", "#f5a97f"],
  ["#5b8def", "#9b8cff"],
];

function hashName(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i += 1) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function agentGradient(name: string): string {
  const [a, b] = AVATAR_PALETTES[hashName(name) % AVATAR_PALETTES.length];
  return `linear-gradient(135deg, ${a}, ${b})`;
}

export function agentInitials(name: string): string {
  const clean = name.replace(/[·/()_,]+/g, " ").trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((p) => p[0]).join("");
  return (letters || "?").toUpperCase();
}

export function AgentAvatar({
  name,
  size = 30,
  status,
  title,
}: {
  name: string;
  size?: number;
  status?: string;
  title?: string;
}) {
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.36)), background: agentGradient(name) }}
      title={title ?? name}
      aria-hidden="true"
    >
      <span className="avatar-ini">{agentInitials(name)}</span>
      {status && <i className={`avatar-status avatar-status-${status}`} />}
    </span>
  );
}

/* --------------------------------- equalizer ------------------------------- */

export function Equalizer({ active = true }: { active?: boolean }) {
  return (
    <span className={`eq ${active ? "eq-on" : ""}`} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

/* --------------------------------- sparkline ------------------------------- */

export function seriesFromHistory(
  history: HistoryPoint[],
  key: "percent" | "verifiedPercent",
  buckets = 24,
): number[] {
  if (history.length === 0) return [];
  const n = Math.max(2, Math.min(96, Math.floor(buckets)));
  if (history.length === 1) return Array.from({ length: n }, () => history[0][key]);
  const times = history.map((p) => new Date(p.t).getTime());
  const tMin = times[0];
  const tMax = times[times.length - 1];
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const t = tMax <= tMin ? tMax : tMin + ((tMax - tMin) * i) / (n - 1);
    let idx = 0;
    for (let j = 0; j < history.length; j += 1) {
      if (times[j] <= t) idx = j;
      else break;
    }
    out.push(history[idx][key]);
  }
  return out;
}

export function Sparkline({
  claimed,
  verified,
  width = 120,
  height = 34,
  className = "",
}: {
  claimed: number[];
  verified?: number[];
  width?: number;
  height?: number;
  className?: string;
}) {
  const rawId = useId().replace(/[:]/g, "");
  const gradId = `sp-${rawId}`;
  const n = claimed.length;
  if (n < 2) {
    return (
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={`spark-svg spark-svg-empty ${className}`} aria-hidden="true">
        <line x1="2" y1={height - 3} x2={width - 2} y2={height - 3} stroke="#262a31" strokeWidth="1.5" strokeDasharray="3 4" />
      </svg>
    );
  }
  const px = (i: number) => 2 + (i / (n - 1)) * (width - 4);
  const py = (v: number) => height - 3 - (Math.max(0, Math.min(100, v)) / 100) * (height - 6);
  const path = (arr: number[]) =>
    arr.map((v, i) => `${i === 0 ? "M" : "L"}${px(i).toFixed(1)} ${py(v).toFixed(1)}`).join(" ");
  const claimedPath = path(claimed);
  const areaPath = `${claimedPath} L${px(n - 1).toFixed(1)} ${height - 1} L${px(0).toFixed(1)} ${height - 1} Z`;
  const verifiedPath = verified && verified.length === n ? path(verified) : null;
  const lastClaimed = claimed[n - 1];
  const lastVerified = verified && verified.length === n ? verified[n - 1] : null;
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={`spark-svg ${className}`}
      role="img"
      aria-label={`Progress sparkline: claimed ${lastClaimed}%${lastVerified !== null ? `, verified ${lastVerified}%` : ""}`}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#a5b4ff" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#a5b4ff" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path d={claimedPath} fill="none" stroke="#a5b4ff" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      {verifiedPath && <path d={verifiedPath} fill="none" stroke="#63d29b" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />}
      <circle cx={px(n - 1)} cy={py(lastClaimed)} r="2.2" fill="#111317" stroke="#a5b4ff" strokeWidth="1.5" />
      {lastVerified !== null && lastVerified > 0 && (
        <circle cx={px(n - 1)} cy={py(lastVerified)} r="2.2" fill="#111317" stroke="#63d29b" strokeWidth="1.5" />
      )}
    </svg>
  );
}

/* -------------------------------- mini stack ------------------------------- */

export function MiniStack({
  segments,
  height = 6,
}: {
  segments: Array<{ value: number; color: string; label?: string }>;
  height?: number;
}) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  return (
    <div className="mini-stack" style={{ height }} role="presentation">
      {total === 0 ? (
        <i style={{ width: "100%", background: "#23272e" }} />
      ) : (
        segments
          .filter((s) => s.value > 0)
          .map((s, i) => (
            <i
              key={i}
              title={s.label}
              style={{ width: `${(s.value / total) * 100}%`, background: s.color }}
            />
          ))
      )}
    </div>
  );
}

/** Progress-bar style split of verified + claimed-only + remaining. */
export function ClaimBar({
  percent,
  verifiedPercent,
  height = 5,
}: {
  percent: number;
  verifiedPercent: number;
  height?: number;
}) {
  const p = Math.max(0, Math.min(100, percent));
  const v = Math.max(0, Math.min(100, verifiedPercent));
  return (
    <div className="kpi-claimbar" style={{ height }}>
      <i style={{ width: `${v}%`, background: "var(--green)" }} />
      <i style={{ width: `${Math.max(0, p - v)}%`, background: "var(--accent)" }} />
    </div>
  );
}
