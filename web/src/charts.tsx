import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useContainerWidth } from "./hooks";
import type { ActivityDay, HistoryPoint, ProgressCounts, TaskStatus } from "./types";
import { formatClock, formatPct, formatShortDate } from "./utils";

const ACCENT = "#a5b4ff";
const GREEN = "#63d29b";

/* ---------------------------------- line chart ---------------------------- */

const MIN_ZOOM_SPAN_MS = 5 * 60_000;
const MAX_ZOOM_FACTOR = 400;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const TIME_STEPS = [
  60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000, 30 * 60_000,
  HOUR_MS, 2 * HOUR_MS, 3 * HOUR_MS, 6 * HOUR_MS, 12 * HOUR_MS,
  DAY_MS, 2 * DAY_MS, 3 * DAY_MS, 7 * DAY_MS, 14 * DAY_MS, 30 * DAY_MS, 90 * DAY_MS, 180 * DAY_MS, 365 * DAY_MS,
];

interface TimeView {
  s: number;
  e: number;
}

function baseDomain(history: HistoryPoint[]): { min: number; max: number } {
  if (history.length === 0) return { min: 0, max: 0 };
  const t0 = new Date(history[0].t).getTime();
  let t1 = new Date(history[history.length - 1].t).getTime();
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return { min: 0, max: 0 };
  if (!(t1 > t0)) t1 = t0 + 60_000;
  return { min: t0, max: t1 };
}

function minZoomSpan(baseSpan: number): number {
  return Math.max(MIN_ZOOM_SPAN_MS, baseSpan / MAX_ZOOM_FACTOR);
}

function clampView(view: TimeView | null, baseMin: number, baseMax: number): TimeView | null {
  if (!view) return null;
  const baseSpan = baseMax - baseMin;
  if (!(baseSpan > 0)) return null;
  const minSpan = minZoomSpan(baseSpan);
  const span = Math.max(minSpan, Math.min(baseSpan, view.e - view.s));
  if (span >= baseSpan * 0.999) return null;
  const s = Math.max(baseMin, Math.min(view.s, baseMax - span));
  return { s, e: s + span };
}

function zoomTimeView(current: TimeView, baseMin: number, baseMax: number, factor: number, anchor: number): TimeView | null {
  const baseSpan = baseMax - baseMin;
  if (!(baseSpan > 0)) return null;
  const minSpan = minZoomSpan(baseSpan);
  const curSpan = Math.max(1, current.e - current.s);
  const span = Math.max(minSpan, Math.min(baseSpan, curSpan * factor));
  if (span >= baseSpan * 0.999) return null;
  const ratio = Math.max(0, Math.min(1, (anchor - current.s) / curSpan));
  let s = anchor - ratio * span;
  s = Math.max(baseMin, Math.min(s, baseMax - span));
  return { s, e: s + span };
}

function panTimeView(current: TimeView, baseMin: number, baseMax: number, delta: number): TimeView | null {
  const span = current.e - current.s;
  const s = Math.max(baseMin, Math.min(current.s + delta, baseMax - span));
  if (span >= baseMax - baseMin - 1) return null;
  return { s, e: s + span };
}

function buildTimeTicks(t0: number, t1: number, targetCount: number): { ticks: number[]; step: number } {
  const span = Math.max(1, t1 - t0);
  let step = TIME_STEPS[TIME_STEPS.length - 1];
  for (const candidate of TIME_STEPS) {
    if (span / candidate <= targetCount) {
      step = candidate;
      break;
    }
  }
  const first = Math.ceil(t0 / step) * step;
  const ticks: number[] = [];
  for (let t = first; t <= t1 + 1 && ticks.length < targetCount + 2; t += step) ticks.push(t);
  if (ticks.length === 0) ticks.push((t0 + t1) / 2);
  return { ticks, step };
}

function tickLabel(t: number, step: number, span: number, prevDay: string): { label: string; day: string } {
  const d = new Date(t);
  const day = d.toDateString();
  if (step >= DAY_MS) return { label: formatShortDate(t), day };
  if (prevDay === "" && span <= DAY_MS * 1.1) return { label: formatClock(d.toISOString()), day };
  if (prevDay === "" || prevDay !== day) return { label: `${formatShortDate(t)} ${formatClock(d.toISOString())}`, day };
  return { label: formatClock(d.toISOString()), day };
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
  const [view, setView] = useState<TimeView | null>(null);
  const [dragging, setDragging] = useState(false);
  const gradId = useId().replace(/[:]/g, "");
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragRef = useRef<{ id: number; startX: number; view: TimeView } | null>(null);
  const pinchRef = useRef<{ dist: number; anchor: number; view: TimeView } | null>(null);

  const base = useMemo(() => baseDomain(history), [history]);
  const clampedView = clampView(view, base.min, base.max);
  const domain = clampedView ?? { s: base.min, e: base.max };
  const baseSpan = base.max - base.min;
  const minSpan = baseSpan > 0 ? minZoomSpan(baseSpan) : MIN_ZOOM_SPAN_MS;
  const canZoomIn = baseSpan > 0 && domain.e - domain.s > minSpan * 1.02;
  const zoomLevel = clampedView && baseSpan > 0 ? baseSpan / (domain.e - domain.s) : 1;

  // A new time window (range selector or different project history) starts unzoomed.
  useEffect(() => {
    setView(null);
    setHoverIdx(null);
  }, [base.min]);

  const chart = useMemo(() => {
    if (history.length === 0 || width <= 0 || !(baseSpan > 0)) return null;
    const m = { top: 14, right: 16, bottom: 26, left: 38 };
    const innerW = Math.max(20, width - m.left - m.right);
    const innerH = Math.max(20, height - m.top - m.bottom);
    const tMin = domain.s;
    const tMax = domain.e;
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

    const spanMs = tMax - tMin;
    const tickTarget = innerW < 240 ? 2 : innerW < 360 ? 3 : innerW < 560 ? 4 : innerW < 800 ? 5 : 6;
    const { ticks, step } = buildTimeTicks(tMin, tMax, tickTarget);
    let prevDay = "";
    const xTicks = ticks.map((t) => {
      const info = tickLabel(t, step, spanMs, prevDay);
      prevDay = info.day;
      const tx = x(t);
      const anchor: "start" | "middle" | "end" =
        tx < m.left + 28 ? "start" : tx > m.left + innerW - 28 ? "end" : "middle";
      return { t, x: tx, label: info.label, anchor };
    });

    const last = history[history.length - 1];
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
      lastTime: new Date(last.t).getTime(),
      spanDays: spanMs / 86_400_000,
      spanMs,
    };
  }, [history, width, height, domain.s, domain.e, baseSpan]);

  const liveRef = useRef({ chart, domain, base, height });
  liveRef.current = { chart, domain, base, height };

  const anchorFromClientX = (clientX: number): number => {
    const now = liveRef.current;
    if (!now.chart || !wrapRef.current) return (now.domain.s + now.domain.e) / 2;
    const rect = wrapRef.current.getBoundingClientRect();
    const px = Math.max(now.chart.m.left, Math.min(clientX - rect.left, now.chart.m.left + now.chart.innerW));
    return now.domain.s + ((px - now.chart.m.left) / now.chart.innerW) * (now.domain.e - now.domain.s);
  };

  function zoomBy(factor: number, anchor?: number) {
    const now = liveRef.current;
    if (!now.chart) return;
    const target = anchor ?? (now.domain.s + now.domain.e) / 2;
    setView(zoomTimeView(now.domain, now.base.min, now.base.max, factor, target));
    setHoverIdx(null);
  }

  function resetZoom() {
    setView(null);
    setHoverIdx(null);
  }

  // Native non-passive wheel listener: wheel / trackpad pinch zooms around the pointer, page does not scroll.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !chart) return;
    const onWheel = (e: WheelEvent) => {
      const now = liveRef.current;
      const c = now.chart;
      if (!c) return;
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      if (px < c.m.left || px > c.m.left + c.innerW || py < 0 || py > now.height) return;
      e.preventDefault();
      const clampedPx = Math.max(c.m.left, Math.min(px, c.m.left + c.innerW));
      const anchor = now.domain.s + ((clampedPx - c.m.left) / c.innerW) * (now.domain.e - now.domain.s);
      const intensity = e.ctrlKey ? 0.012 : 0.0018;
      const factor = Math.exp(Math.max(-0.45, Math.min(0.45, e.deltaY * intensity)));
      setView(zoomTimeView(now.domain, now.base.min, now.base.max, factor, anchor));
      setHoverIdx(null);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [chart, wrapRef]);

  function updateHover(clientX: number) {
    if (!chart || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const px = clientX - rect.left;
    if (px < chart.m.left - 6 || px > chart.m.left + chart.innerW + 6) {
      setHoverIdx(null);
      return;
    }
    const clampedPx = Math.max(chart.m.left, Math.min(px, chart.m.left + chart.innerW));
    const t = chart.tMin + ((clampedPx - chart.m.left) / chart.innerW) * (chart.tMax - chart.tMin);
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < history.length; i += 1) {
      const pt = new Date(history[i].t).getTime();
      if (!Number.isFinite(pt) || pt < chart.tMin - 1 || pt > chart.tMax + 1) continue;
      const d = Math.abs(pt - t);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    setHoverIdx(best >= 0 ? best : null);
  }

  const hoverPoint = hoverIdx !== null ? history[hoverIdx] : null;
  const hoverTime = hoverPoint ? new Date(hoverPoint.t).getTime() : 0;
  const hoverX = chart && hoverPoint ? chart.x(hoverTime) : 0;
  const tooltipLeft =
    chart && width > 0 ? Math.min(Math.max(chart.m.left, hoverX - 62), Math.max(chart.m.left, width - 172)) : 0;
  const tooltipTop = hoverX > Math.max(0, width - 205) ? 40 : 6;

  function onPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (!chart) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (pointersRef.current.size === 1) {
      dragRef.current = { id: e.pointerId, startX: e.clientX, view: { s: domain.s, e: domain.e } };
      pinchRef.current = null;
      setHoverIdx(null);
    } else if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      pinchRef.current = {
        dist: Math.max(1, dist),
        anchor: anchorFromClientX((pts[0].x + pts[1].x) / 2),
        view: { s: domain.s, e: domain.e },
      };
      dragRef.current = null;
      setDragging(false);
      setHoverIdx(null);
    }
  }

  function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    if (!chart) return;
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const pinch = pinchRef.current;
    if (pointersRef.current.size >= 2 && pinch) {
      const pts = [...pointersRef.current.values()].slice(0, 2);
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (dist > 0) {
        const now = liveRef.current;
        const factor = pinch.dist / dist;
        setView(zoomTimeView(pinch.view, now.base.min, now.base.max, factor, pinch.anchor));
      }
      return;
    }
    const drag = dragRef.current;
    if (drag && drag.id === e.pointerId) {
      const dx = e.clientX - drag.startX;
      if (Math.abs(dx) > 2) setDragging(true);
      const now = liveRef.current;
      if (clampedView && now.chart) {
        const dt = -(dx / now.chart.innerW) * (drag.view.e - drag.view.s);
        setView(panTimeView(drag.view, now.base.min, now.base.max, dt));
        setHoverIdx(null);
      }
      return;
    }
    updateHover(e.clientX);
  }

  function endPointer(e: ReactPointerEvent<SVGSVGElement>) {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (dragRef.current && dragRef.current.id === e.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!chart) return;
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomBy(0.6);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      zoomBy(1.7);
    } else if (e.key === "0" || e.key === "Home") {
      e.preventDefault();
      resetZoom();
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && clampedView) {
      e.preventDefault();
      const now = liveRef.current;
      const delta = (e.key === "ArrowRight" ? 1 : -1) * (now.domain.e - now.domain.s) * 0.15;
      setView(panTimeView(now.domain, now.base.min, now.base.max, delta));
      setHoverIdx(null);
    }
  }

  return (
    <div
      className={`chart-wrap completion-chart ${dragging ? "is-dragging" : ""} ${clampedView ? "is-zoomed" : ""}`}
      ref={wrapRef}
      style={{ height }}
      tabIndex={0}
      role="group"
      aria-label="Completion trend graph. Scroll or pinch to zoom, drag to pan. Keyboard: plus to zoom in, minus to zoom out, zero to reset, arrow keys to pan."
      data-zoomed={clampedView ? "true" : "false"}
      data-zoom-level={zoomLevel.toFixed(2)}
      data-view-start={domain.s}
      data-view-end={domain.e}
      onKeyDown={onKeyDown}
    >
      {history.length === 0 && (
        <div className="chart-empty" style={{ height }}>
          <svg width="120" height="36" viewBox="0 0 120 36" aria-hidden="true">
            <path d="M2 30 C 22 30, 34 24, 50 22 S 82 18, 118 6" fill="none" stroke="#2c313a" strokeWidth="1.6" strokeDasharray="4 5" strokeLinecap="round" />
          </svg>
          <span>{emptyText}</span>
        </div>
      )}
      {history.length > 0 && width > 0 && chart && (
        <>
          <div className="chart-tools" role="group" aria-label="Graph zoom controls">
            {zoomLevel > 1.01 && <span className="chart-zoom-badge">{zoomLevel.toFixed(zoomLevel < 10 ? 1 : 0)}×</span>}
            <button
              type="button"
              className="chart-tool-btn"
              onClick={() => zoomBy(1.7)}
              disabled={!clampedView}
              aria-label="Zoom out graph"
              title="Zoom out (−)"
            >
              −
            </button>
            <button
              type="button"
              className="chart-tool-btn"
              onClick={() => zoomBy(0.6)}
              disabled={!canZoomIn}
              aria-label="Zoom in graph"
              title="Zoom in (+)"
            >
              +
            </button>
            <button
              type="button"
              className="chart-tool-btn chart-tool-reset"
              onClick={resetZoom}
              disabled={!clampedView}
              aria-label="Reset graph zoom"
              title="Reset zoom (0)"
            >
              Reset
            </button>
          </div>
          <span className="chart-zoom-hint" aria-hidden="true">
            {clampedView ? "Drag to pan · scroll to zoom · 0 resets" : "Scroll or pinch to zoom · drag to pan"}
          </span>
          <svg
            className="completion-chart-svg"
            width={width}
            height={height}
            role="img"
            aria-label="Weighted completion trend over the selected window. Interactive: scroll or pinch to zoom, drag to pan."
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endPointer}
            onPointerCancel={endPointer}
            onPointerLeave={(e) => {
              if (!dragRef.current && pointersRef.current.size === 0) setHoverIdx(null);
              if (e.pointerType === "mouse" && e.buttons === 0) endPointer(e);
            }}
            onDoubleClick={(e) => {
              if (!chart || !wrapRef.current) return;
              const rect = wrapRef.current.getBoundingClientRect();
              const px = e.clientX - rect.left;
              if (px < chart.m.left || px > chart.m.left + chart.innerW) return;
              zoomBy(0.5, anchorFromClientX(e.clientX));
            }}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={ACCENT} stopOpacity="0.22" />
                <stop offset="100%" stopColor={ACCENT} stopOpacity="0.01" />
              </linearGradient>
              <clipPath id={`plot-${gradId}`}>
                <rect x={chart.m.left} y={chart.m.top - 3} width={chart.innerW} height={chart.innerH + 6} />
              </clipPath>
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
              <text key={`${t.t}-${i}`} x={t.x} y={height - 7} textAnchor={t.anchor} className="chart-tick">
                {t.label}
              </text>
            ))}

            <g clipPath={`url(#plot-${gradId})`}>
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
                    stroke="#4a5160"
                    strokeWidth="1"
                    strokeDasharray="3 4"
                  />
                  <circle cx={hoverX} cy={chart.y(hoverPoint.percent)} r="3.5" fill="#111317" stroke={ACCENT} strokeWidth="1.8" />
                  <circle cx={hoverX} cy={chart.y(hoverPoint.verifiedPercent)} r="3.5" fill="#111317" stroke={GREEN} strokeWidth="1.8" />
                </g>
              )}
            </g>
          </svg>
        </>
      )}

      {hoverPoint && chart && (
        <div className="chart-tip" style={{ left: tooltipLeft, top: tooltipTop }}>
          <span className="chart-tip-date">
            {`${formatShortDate(hoverPoint.t)} · ${formatClock(hoverPoint.t)}`}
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
