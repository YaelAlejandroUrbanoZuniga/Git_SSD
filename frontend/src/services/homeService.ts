import { apiGetCached } from './api.config';

/** Aggregated, anonymous home summary. */
export interface HomeSummary {
  stageCounts: { stage: string; color: string; count: number }[];
  topCommodities: { commodity: string; count: number }[];
  totalActive: number;
  totalCompleted: number;
  totalBlacklisted: number;
  upcomingEvents: { id: string; name: string; dateStart: string; location: string }[];
}

/** Cached for 60s (see api.config's apiGetCached). */
export function getHomeSummary(): Promise<HomeSummary> {
  return apiGetCached('/home/summary');
}
