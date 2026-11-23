import { apiGetCached, apiPatch } from './api.config';
import type {
  CommodityStrategyRow, SupplierListItem, StrategyEntry,
} from '../types';

/** Cached for 60s (see api.config's apiGetCached). */
export function getStrategyEntries(): Promise<StrategyEntry[]> {
  return apiGetCached('/strategy/entries');
}

export function updateStrategyEntry(
  id: string,
  patch: Partial<StrategyEntry>,
): Promise<StrategyEntry> {
  return apiPatch(`/strategy/entries/${id}`, patch);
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

/** Per-commodity roll-up — the backend runs the same algorithm StrategyPage used to. Cached for 60s. */
export function getStrategyOverview(): Promise<CommodityStrategyRow[]> {
  return apiGetCached('/strategy/overview');
}

/** Cached for 60s — keyed by the full URL, so each commodity gets its own entry. */
export function getCommodityDrilldown(
  commodity: string,
): Promise<{ row: CommodityStrategyRow; suppliers: SupplierListItem[] }> {
  return apiGetCached(`/strategy/commodity/${encodeURIComponent(commodity)}`);
}
