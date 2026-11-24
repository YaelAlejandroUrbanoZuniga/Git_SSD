import { apiGetCached, apiPatch } from './api.config';
import type { StrategyEntry } from '../types';

/** Cached for 60s (see api.config's apiGetCached). */
export function getStrategyEntries(): Promise<StrategyEntry[]> {
  return apiGetCached('/strategy/entries');
}

/**
 * Upsert strategy needs by commodity name. Works whether or not the commodity
 * already has an entry — the backend creates one on first save.
 */
export function upsertStrategyNeeds(
  commodity: string,
  needs: Partial<StrategyEntry['strategyNeeds']>,
): Promise<StrategyEntry> {
  return apiPatch(`/strategy/entries/by-commodity/${encodeURIComponent(commodity)}`, { strategyNeeds: needs });
}
