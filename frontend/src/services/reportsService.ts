import { apiGetCached } from './api.config';
import type { RecentActivityItem } from '../types';

// Wire shapes — mirror backend/src/services/reportsService.ts exactly.

export interface StageSnapshotRow {
  commodityId: number;
  commodityName: string;
  stageId: number;
  stageName: string;
  count: number;
  /**
   * Intelex Handoff rows only: how `count` splits across the Intelex sub-levels
   * (Investigate/L0…L4/Completed), e.g. `{ L0: 2, L3: 1 }`. null for every other
   * stage. `count` stays the stage total, so the comparison table is unaffected.
   *
   * Historically accurate: the backend derives each supplier's level from its
   * Intelex "Real" dates **as of the snapshot date**, not from the live level, so
   * a past report shows where suppliers were then. Only levels with at least one
   * supplier appear as keys.
   */
  levelCounts: Record<string, number> | null;
}

export interface ReportMovement {
  supplierId: string;
  supplierName: string;
  commodityId: number;
  commodityName: string;
  /** null for a supplier's birth entry (nothing preceded the initial stage). */
  fromStage: string | null;
  toStage: string;
  date: string;
  note: string | null;
  user: string;
  role: string;
}

export interface ReportNote {
  id: string;
  supplierId: string;
  supplierName: string;
  commodityId: number;
  commodityName: string;
  stage: string;
  text: string;
  author: string;
  role: string;
  date: string;
  /** ISO instant the note was written — day + hour. */
  createdAt: string;
}

export interface WeeklyReport {
  from: string;
  to: string;
  snapshotFrom: StageSnapshotRow[];
  snapshotTo: StageSnapshotRow[];
  movements: ReportMovement[];
  notes: ReportNote[];
}

function withCommodity(base: string, commodityId?: number): string {
  const params = new URLSearchParams();
  const [path, existing] = base.split('?');
  if (existing) for (const [k, v] of new URLSearchParams(existing)) params.set(k, v);
  if (commodityId != null) params.set('commodityId', String(commodityId));
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

/** Week-over-week diff for an explicit date range. Cached for 60s (see api.config's apiGetCached). */
export function getWeeklyReport(from: string, to: string, commodityId?: number): Promise<WeeklyReport> {
  const params = new URLSearchParams({ from, to });
  if (commodityId != null) params.set('commodityId', String(commodityId));
  return apiGetCached(`/reports/weekly?${params.toString()}`);
}

/** Convenience: the last 7 days ending today (backend computes the range). Cached for 60s. */
export function getLatestWeeklyReport(commodityId?: number): Promise<WeeklyReport> {
  return apiGetCached(withCommodity('/reports/weekly/latest', commodityId));
}

/**
 * Unified, newest-first feed of real system events (supplier stage moves +
 * scouting event creations). Not yet wired into any screen — see
 * frontend/src/types's RecentActivityItem for the shape. Cached for 60s.
 */
export function getRecentActivity(limit?: number): Promise<RecentActivityItem[]> {
  const params = new URLSearchParams();
  if (limit != null) params.set('limit', String(limit));
  const qs = params.toString();
  return apiGetCached(`/reports/recent-activity${qs ? `?${qs}` : ''}`);
}
