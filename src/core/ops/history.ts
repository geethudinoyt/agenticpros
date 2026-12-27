import { computeProgress } from "../progress.ts";
import type { HistoryPoint, Progress, ProgressSnapshot, Project } from "../types.ts";
import type { SqlStore } from "../../store/sql-store.ts";
import { nowIso, clampDays, DAY_MS, roundPct } from "./base.ts";

export async function recordSnapshot(store: SqlStore, projectId: string): Promise<void> {
  const tasks = await store.listTasks(projectId);
  const p = computeProgress(tasks);
  await store.createSnapshot({
    projectId,
    percent: p.percent,
    verifiedPercent: p.verifiedPercent,
    totalWeight: p.totalWeight,
    completedWeight: p.completedWeight,
    verifiedWeight: p.verifiedWeight,
    createdAt: nowIso(),
  });
}

/**
 * Progress history for one project over the last `days` days.
 * Starts at the window start with the last known values so the chart always spans the window.
 * Returns [] when the project has never had a snapshot (e.g. still in planning).
 */

export async function getProjectHistory(
  store: SqlStore,
  projectId: string,
  daysRaw: number = 14,
  now: number = Date.now(),
): Promise<HistoryPoint[]> {
  const days = clampDays(daysRaw);
  const all = await store.listSnapshots(projectId);
  if (all.length === 0) return [];

  const sinceIso = new Date(now - days * DAY_MS).toISOString();
  const nowIsoStr = new Date(now).toISOString();
  const before = all.filter((s) => s.createdAt < sinceIso);
  const within = all.filter((s) => s.createdAt >= sinceIso && s.createdAt <= nowIsoStr);
  const base = before.length > 0 ? before[before.length - 1] : null;

  const points: HistoryPoint[] = [
    {
      t: sinceIso,
      percent: base?.percent ?? 0,
      verifiedPercent: base?.verifiedPercent ?? 0,
    },
  ];
  for (const s of within) {
    const last = points[points.length - 1];
    if (s.createdAt === last.t) {
      points[points.length - 1] = {
        t: s.createdAt,
        percent: s.percent,
        verifiedPercent: s.verifiedPercent,
      };
    } else if (s.createdAt > last.t) {
      points.push({
        t: s.createdAt,
        percent: s.percent,
        verifiedPercent: s.verifiedPercent,
      });
    }
  }
  const last = points[points.length - 1];
  if (last.t < nowIsoStr) {
    points.push({ t: nowIsoStr, percent: last.percent, verifiedPercent: last.verifiedPercent });
  }
  return points;
}

export interface TrendSeries {
  claimed: number[];
  verified: number[];
}

/**
 * Resample progress history into a compact fixed-length series for sparklines.
 * Step function (last value at or before each bucket); 0 before the first snapshot,
 * and optionally clipped so it never starts before the project was created.
 */

export function historyToTrend(
  points: HistoryPoint[],
  buckets = 16,
  notBefore?: string | null,
): TrendSeries | null {
  if (points.length === 0) return null;
  const n = Math.max(2, Math.min(64, Math.floor(buckets)));
  const times = points.map((p) => new Date(p.t).getTime());
  let tMin = times[0];
  const tMax = times[times.length - 1];
  if (notBefore) {
    const floor = new Date(notBefore).getTime();
    if (Number.isFinite(floor) && floor > tMin && floor < tMax) tMin = floor;
  }
  const claimed: number[] = [];
  const verified: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const t = tMax <= tMin ? tMax : tMin + ((tMax - tMin) * i) / (n - 1);
    let idx = -1;
    for (let j = 0; j < points.length; j += 1) {
      if (times[j] <= t) idx = j;
      else break;
    }
    claimed.push(idx >= 0 ? points[idx].percent : 0);
    verified.push(idx >= 0 ? points[idx].verifiedPercent : 0);
  }
  return { claimed, verified };
}

export interface WeightState {
  total: number;
  completed: number;
  verified: number;
}

export function aggregateState(state: Map<string, WeightState>): {
  percent: number;
  verifiedPercent: number;
} {
  let total = 0;
  let completed = 0;
  let verified = 0;
  for (const s of state.values()) {
    total += s.total;
    completed += s.completed;
    verified += s.verified;
  }
  return { percent: roundPct(completed, total), verifiedPercent: roundPct(verified, total) };
}

/**
 * Weighted completion across all projects at each snapshot time (last 14 days by default).
 * Projects without snapshots contribute no weight yet, so a project starts counting once planned.
 */

export async function getPortfolioHistory(
  store: SqlStore,
  projects: Project[],
  daysRaw: number = 14,
  now: number = Date.now(),
): Promise<HistoryPoint[]> {
  if (projects.length === 0) return [];
  const days = clampDays(daysRaw);
  const snapshotsByProject = await Promise.all(projects.map((p) => store.listSnapshots(p.id)));
  if (snapshotsByProject.every((list) => list.length === 0)) return [];

  const sinceIso = new Date(now - days * DAY_MS).toISOString();
  const nowIsoStr = new Date(now).toISOString();
  const state = new Map<string, WeightState>();
  const changes: Array<{ t: string; projectId: string; snap: ProgressSnapshot }> = [];

  projects.forEach((project, i) => {
    const snaps = snapshotsByProject[i];
    const before = snaps.filter((s) => s.createdAt < sinceIso);
    const base = before.length > 0 ? before[before.length - 1] : null;
    state.set(
      project.id,
      base
        ? { total: base.totalWeight, completed: base.completedWeight, verified: base.verifiedWeight }
        : { total: 0, completed: 0, verified: 0 },
    );
    for (const snap of snaps) {
      if (snap.createdAt >= sinceIso && snap.createdAt <= nowIsoStr) {
        changes.push({ t: snap.createdAt, projectId: project.id, snap });
      }
    }
  });

  changes.sort((a, b) => a.t.localeCompare(b.t) || a.projectId.localeCompare(b.projectId));

  const points: HistoryPoint[] = [{ t: sinceIso, ...aggregateState(state) }];
  for (const change of changes) {
    state.set(change.projectId, {
      total: change.snap.totalWeight,
      completed: change.snap.completedWeight,
      verified: change.snap.verifiedWeight,
    });
    const agg = aggregateState(state);
    const last = points[points.length - 1];
    if (change.t === last.t) {
      points[points.length - 1] = { t: change.t, ...agg };
    } else if (change.t > last.t) {
      points.push({ t: change.t, ...agg });
    }
  }
  const last = points[points.length - 1];
  if (last.t < nowIsoStr) {
    points.push({ t: nowIsoStr, percent: last.percent, verifiedPercent: last.verifiedPercent });
  }
  return points;
}
