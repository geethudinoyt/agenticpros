import {
  useId,
  useMemo,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useContainerWidth } from "./hooks";
import type { ActivityDay, HistoryPoint, ProgressCounts, TaskStatus } from "./types";
import { formatClock, formatPct, formatShortDate } from "./utils";

const ACCENT = "#a5b4ff";
const GREEN = "#63d29b";

/* ---------------------------------- line chart ---------------------------- */

function niceTicks(values: number[], count: number): number[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (count <= 1 || max === min) return [min];
  const ticks: number[] = [];
  for (let i = 0; i < count; i += 1) {
    ticks.push(min + ((max - min) * i) / (count - 1));
  }
  return ticks;
}

export function CompletionChart({
  history,
  height = 236,
  emptyText = "Trend appears after the first plan is tracked.",
}: {
  history: HistoryPoint[];
  height?: number;
  emptyText?: string;
}) {
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradId = useId().replace(/[:]/g, "");

  const chart = useMemo(() => {
    if (history.length === 0 || width <= 0) return null;
    const m = { top: 14, right: 16, bottom: 26, left: 38 };
    const innerW = Math.max(20, width - m.left - m.right);
    const innerH = Math.max(20, height - m.top - m.bottom);
    const tMin = new Date(history[0].t).getTime();
    let tMax = new Date(history[history.length - 1].t).getTime();
    if (!(tMax > tMin)) tMax = tMin + 60_000;
    const x = (t: number) => m.left + ((t - tMin) / (tMax - tMin)) * innerW;
    const y = (v: number) => m.top + (1 - Math.max(0, Math.min(100, v)) / 100) * innerH;

    const claimedPath = history
      .map((p, i) => `${i === 0 ? "M" : "L"}${x(new Date(p.t).getTime()).toFixed(1)} ${y(p.percent).toFixed(1)}`)
      .join(" ");
    const verifiedPath = history
      .map((p, i) => `${i === 0 ? "M" : "L"}${x(new Date(p.t).getTime()).toFixed(1)} ${y(p.verifiedPercent).toFixed(1)}`)
      .join(" ");
    const firstX = x(new Date(history[0].t).getTime());
    const lastX = x(new Date(history[history.length - 1].t).getTime());
    const baseY = y(0);
    const areaPath = `${claimedPath} L${lastX.toFixed(1)} ${baseY.toFixed(1)} L${firstX.toFixed(1)} ${baseY.toFixed(1)} Z`;

    const spanDays = (tMax - tMin) / 86_400_000;
    const tickCount = innerW < 260 ? 3 : innerW < 460 ? 4 : 5;
    const xTicks = niceTicks([tMin, tMax], tickCount).map((t) => ({
      t,
      x: x(t),
      label:
        spanDays < 1.5
          ? formatClock(new Date(t).toISOString())
          : formatShortDate(new Date(t).toISOString()),
    }));
    const last = history[history.length - 1];
    const lastTime = new Date(last.t).getTime();
    return {
      m,
      innerW,
      innerH,
      x,
      y,
      tMin,
      tMax,
      claimedPath,
      verifiedPath,
      areaPath,
      baseY,
      xTicks,
      yTicks: [0, 25, 50, 75, 100],
      lastX,
      lastTime,
      spanDays,
    };
  }, [history, width, height]);

  const hoverPoint = hoverIdx !== null ? history[hoverIdx] : null;
  const hoverTime = hoverPoint ? new Date(hoverPoint.t).getTime() : 0;
  const hoverX = chart && hoverPoint ? chart.x(hoverTime) : 0;
  const tooltipLeft =
    chart && width > 0 ? Math.min(Math.max(chart.m.left, hoverX - 62), Math.max(chart.m.left, width - 166)) : 0;

  function onMove(e: ReactPointerEvent<SVGSVGElement>) {
    if (!chart) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < history.length; i += 1) {
      const d = Math.abs(chart.x(new Date(history[i].t).getTime()) - px);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    setHoverIdx(best);
  }

  return (
    <div className="chart-wrap" ref={wrapRef} style={{ height }}>
      {history.length === 0 && (
        <div className="chart-empty" style={{ height }}>
          <svg width="120" height="36" viewBox="0 0 120 36" aria-hidden="true">
            <path d="M2 30 C 22 30, 34 24, 50 22 S 82 18, 118 6" fill="none" stroke="#2c313a" strokeWidth="1.6" strokeDasharray="4 5" strokeLinecap="round" />
          </svg>
          <span>{emptyText}</span>
        </div>
      )}
      {history.length > 0 && width > 0 && chart && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label="Weighted completion trend over the selected window"
          onPointerMove={onMove}
          onPointerLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity="0.22" />
              <stop offset="100%" stopColor={ACCENT} stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {chart.yTicks.map((v) => (
            <g key={v}>
              <line
                x1={chart.m.left}
                x2={chart.m.left + chart.innerW}
                y1={chart.y(v)}
                y2={chart.y(v)}
                stroke={v === 100 ? "#30353f" : "#22262d"}
                strokeWidth="1"
                strokeDasharray={v === 100 ? "3 5" : "2 5"}
              />
              <text x={chart.m.left - 8} y={chart.y(v) + 3.5} textAnchor="end" className="chart-tick">
                {v}%
              </text>
            </g>
          ))}

          {chart.xTicks.map((t, i) => (
            <text
              key={i}
              x={t.x}
              y={height - 7}
              textAnchor={i === 0 ? "start" : i === chart.xTicks.length - 1 ? "end" : "middle"}
              className="chart-tick"
            >
              {t.label}
            </text>
          ))}

          <path d={chart.areaPath} fill={`url(#${gradId})`} className="chart-area" />
          <path
            d={chart.claimedPath}
            fill="none"
            stroke={ACCENT}
            strokeWidth="1.8"
            strokeLinejoin="round"
            strokeLinecap="round"
            pathLength={1}
            className="chart-line"
          />
          <path
            d={chart.verifiedPath}
            fill="none"
            stroke={GREEN}
            strokeWidth="1.8"
            strokeLinejoin="round"
            strokeLinecap="round"
            pathLength={1}
            className="chart-line chart-line-verified"
          />

          <circle cx={chart.lastX} cy={chart.y(history[history.length - 1].percent)} r="3" fill="#111317" stroke={ACCENT} strokeWidth="1.8" />
          <circle cx={chart.lastX} cy={chart.y(history[history.length - 1].verifiedPercent)} r="3" fill="#111317" stroke={GREEN} strokeWidth="1.8" />

          {hoverPoint && (
            <g pointerEvents="none">
              <line
                x1={hoverX}
                x2={hoverX}
                y1={chart.m.top}
                y2={chart.m.top + chart.innerH}
                stroke="#3b414d"
                strokeWidth="1"
                strokeDasharray="3 4"
              />
              <circle cx={hoverX} cy={chart.y(hoverPoint.percent)} r="3.5" fill="#111317" stroke={ACCENT} strokeWidth="1.8" />
              <circle cx={hoverX} cy={chart.y(hoverPoint.verifiedPercent)} r="3.5" fill="#111317" stroke={GREEN} strokeWidth="1.8" />
            </g>
          )}
        </svg>
      )}

      {hoverPoint && chart && (
        <div className="chart-tip" style={{ left: tooltipLeft, top: 6 }}>
          <span className="chart-tip-date">
            {chart.spanDays < 1.5
              ? `${formatShortDate(hoverPoint.t)} · ${formatClock(hoverPoint.t)}`
              : `${formatShortDate(hoverPoint.t)} · ${formatClock(hoverPoint.t)}`}
          </span>
          <span className="chart-tip-row">
            <i style={{ background: ACCENT }} /> Claimed <b>{formatPct(hoverPoint.percent)}%</b>
          </span>
          <span className="chart-tip-row">
            <i style={{ background: GREEN }} /> Verified <b>{formatPct(hoverPoint.verifiedPercent)}%</b>
          </span>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------- ring ---------------------------------- */

export function Ring({
  percent,
  verifiedPercent,
  size = 164,
  stroke = 11,
}: {
  percent: number;
  verifiedPercent: number;
  size?: number;
  stroke?: number;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, percent));
  const v = Math.max(0, Math.min(100, verifiedPercent));
  const claimed = Math.max(0, p - v);
  const vLen = (v / 100) * c;
  const cLen = (claimed / 100) * c;
  const mid = size / 2;
  const rotate = `rotate(-90 ${mid} ${mid})`;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="ring"
      role="img"
      aria-label={`${formatPct(p)} percent complete, ${formatPct(v)} percent verified`}
    >
      <circle cx={mid} cy={mid} r={r} fill="none" stroke="#20242b" strokeWidth={stroke} />
      {cLen > 0.5 && (
        <circle
          cx={mid}
          cy={mid}
          r={r}
          fill="none"
          stroke={ACCENT}
          strokeWidth={stroke}
          strokeDasharray={`${cLen} ${c - cLen}`}
          strokeDashoffset={-vLen}
          strokeLinecap="round"
          transform={rotate}
        />
      )}
      {vLen > 0.5 && (
        <circle
          cx={mid}
          cy={mid}
          r={r}
          fill="none"
          stroke={GREEN}
          strokeWidth={stroke}
          strokeDasharray={`${vLen} ${c - vLen}`}
          strokeLinecap="round"
          transform={rotate}
        />
      )}
    </svg>
  );
}

export function ProgressBar({
  percent,
  verifiedPercent,
  height = 6,
}: {
  percent: number;
  verifiedPercent: number;
  height?: number;
}) {
  const p = Math.max(0, Math.min(100, percent));
  const v = Math.max(0, Math.min(100, verifiedPercent));
  const claimed = Math.max(0, p - v);
  return (
    <div className="bar" style={{ height }}>
      <span className="bar-claimed" style={{ width: `${claimed}%` }} />
      <span className="bar-verified" style={{ width: `${v}%` }} />
    </div>
  );
}

/* ------------------------------- mini bar spark --------------------------- */

export function ActivityBars({ days }: { days: ActivityDay[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.total));
  const h = hover !== null ? days[hover] : null;
  const left = hover !== null && days.length > 0 ? ((hover + 0.5) / days.length) * 100 : 0;
  return (
    <div className="spark" onPointerLeave={() => setHover(null)}>
      <div className="spark-bars" role="img" aria-label="Actions per day over the last two weeks">
        {days.map((d, i) => {
          const barH = d.total === 0 ? 2 : Math.max(4, Math.round((d.total / max) * 40));
          const color =
            d.total === 0
              ? "#242831"
              : d.verifications > 0
                ? "var(--green)"
                : d.completions > 0
                  ? "var(--accent)"
                  : "#5b6472";
          return (
            <span
              key={d.date}
              className={`spark-col ${hover === i ? "hover" : ""}`}
              onPointerEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              tabIndex={0}
              role="button"
              aria-label={`${formatShortDate(`${d.date}T12:00:00Z`)}: ${d.total} actions, ${d.completions} completed, ${d.verifications} verified`}
            >
              <span
                className="spark-bar"
                style={{ height: barH, background: color, animationDelay: `${i * 24}ms` }}
              />
            </span>
          );
        })}
        {h && hover !== null && (
          <div className="spark-tip" style={{ left: `${left}%` }} role="tooltip">
            <strong>{formatShortDate(`${h.date}T12:00:00Z`)}</strong>
            <span>{h.total} action{h.total === 1 ? "" : "s"}</span>
            <span>
              <i className="tip-dot" style={{ background: "var(--accent)" }} /> {h.completions} completed
            </span>
            <span>
              <i className="tip-dot" style={{ background: "var(--green)" }} /> {h.verifications} verified
            </span>
          </div>
        )}
      </div>
      <div className="spark-axis">
        <span>{days.length > 0 ? formatShortDate(`${days[0].date}T12:00:00Z`) : ""}</span>
        <span>Last {days.length} days</span>
        <span>Today</span>
      </div>
    </div>
  );
}

/* ------------------------------ status mix bars --------------------------- */

export function StatusBars({
  counts,
  active = null,
  onSelect,
}: {
  counts: ProgressCounts;
  active?: TaskStatus | null;
  onSelect?: (status: TaskStatus | null) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const items: Array<{ status: TaskStatus; label: string; value: number; color: string }> = [
    { status: "verified", label: "Verified", value: counts.verified, color: "var(--green)" },
    { status: "done", label: "Claimed", value: counts.done, color: "var(--accent)" },
    { status: "in_progress", label: "In progress", value: counts.in_progress, color: "#6ea8dc" },
    { status: "blocked", label: "Blocked", value: counts.blocked, color: "var(--amber)" },
    { status: "todo", label: "To do", value: counts.todo, color: "#3d434d" },
  ];
  const max = Math.max(1, ...items.map((i) => i.value));
  const total = items.reduce((sum, i) => sum + i.value, 0);
  const hoveredItem = hover !== null ? items[hover] : null;
  return (
    <div
      className="mix"
      role="group"
      aria-label="Tasks by status — click a bar to filter the task list"
      onPointerLeave={() => setHover(null)}
    >
      {items.map((item, i) => {
        const isActive = active === item.status;
        const clickable = Boolean(onSelect);
        return (
          <button
            key={item.label}
            type="button"
            data-status={item.status}
            className={`mix-col ${hover === i ? "hover" : ""} ${isActive ? "active" : ""} ${clickable ? "clickable" : ""}`}
            title={`${item.label}: ${item.value} task${item.value === 1 ? "" : "s"}${clickable ? " — click to show these tasks" : ""}`}
            aria-label={`${item.label}: ${item.value} task${item.value === 1 ? "" : "s"}${clickable ? " — click to show them" : ""}`}
            aria-pressed={clickable ? isActive : undefined}
            disabled={!clickable}
            onPointerEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            onClick={() => onSelect?.(isActive ? null : item.status)}
          >
            <span className="mix-val" style={hover === i && item.value > 0 ? { color: item.color } : undefined}>
              {item.value}
            </span>
            <span className="mix-track">
              <span
                className="mix-bar"
                style={{
                  height: item.value === 0 ? "2px" : `${Math.max(6, Math.round((item.value / max) * 100))}%`,
                  background: item.value === 0 ? "#262a31" : isActive ? item.color : item.value === counts.todo ? "#5b6270" : item.color,
                  animationDelay: `${i * 45}ms`,
                }}
              />
            </span>
            <span className="mix-label">{item.label}</span>
          </button>
        );
      })}
      {hoveredItem && hover !== null && (
        <div className="mix-tip" role="tooltip" style={{ left: `${((hover + 0.5) / items.length) * 100}%` }}>
          <strong style={{ color: hoveredItem.color }}>{hoveredItem.label}</strong>
          <span>
            {hoveredItem.value} task{hoveredItem.value === 1 ? "" : "s"}
            {total > 0 ? ` · ${Math.round((hoveredItem.value / total) * 100)}% of tasks` : ""}
            {onSelect ? " · click to show" : ""}
          </span>
        </div>
      )}
    </div>
  );
}

/* --------------------------- segmented progress bar ----------------------- */

export function SegmentedProgress({
  percent,
  verifiedPercent,
  height = 8,
  points,
  label,
}: {
  percent: number;
  verifiedPercent: number;
  height?: number;
  points?: { total: number; completed: number; verified: number };
  label?: string;
}) {
  const [hover, setHover] = useState(false);
  const p = Math.max(0, Math.min(100, percent));
  const v = Math.max(0, Math.min(100, verifiedPercent));
  const claimed = Math.max(0, p - v);
  const remaining = Math.max(0, 100 - p);
  return (
    <div
      className={`seg-wrap ${hover ? "hover" : ""}`}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      tabIndex={0}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      role="img"
      aria-label={label ?? `${formatPct(p)} percent claimed, ${formatPct(v)} percent verified`}
    >
      <div className="seg-bar" style={{ height }}>
        <span className="seg seg-verified" style={{ width: `${v}%` }} />
        <span className="seg seg-claimed" style={{ width: `${claimed}%` }} />
      </div>
      {hover && (
        <div
          className="seg-tip"
          role="tooltip"
          style={{ left: `${Math.min(78, Math.max(22, p / 2))}%` }}
        >
          <span>
            <i style={{ background: "var(--green)" }} /> Verified <b>{formatPct(v)}%</b>
            {points ? (
              <em>
                {points.verified} / {points.total} pts
              </em>
            ) : null}
          </span>
          <span>
            <i style={{ background: "var(--accent)" }} /> Claimed only <b>{formatPct(claimed)}%</b>
            {points ? <em>{Math.round((points.completed - points.verified) * 10) / 10} pts</em> : null}
          </span>
          <span>
            <i style={{ background: "#3a404a" }} /> Remaining <b>{formatPct(remaining)}%</b>
            {points ? <em>{Math.round((points.total - points.completed) * 10) / 10} pts</em> : null}
          </span>
        </div>
      )}
    </div>
  );
}
