// The strategy "achieved" criterion — shared by `strategyService.getStrategyOverview`
// (the commodity overview) and its drilldown. Kept beside `intelexLevels.ts`
// since it reads that module's sequence-aware level index.
//
// Mirrors `frontend/src/utils/strategy-helpers.ts` — the frontend cannot import
// this file (separate deploys), so the rule is duplicated there, not shared.

import { intelexLevelIndex } from './intelexLevels';

/**
 * THE level a supplier must close in Intelex to count as "achieved" against a
 * commodity's strategy need — the single point to change if the business
 * criterion moves to another level (today L3: L4 takes roughly a year and
 * isn't expected).
 */
export const STRATEGY_ACHIEVED_LEVEL = 'L3';

const STRATEGY_ACHIEVED_INDEX = intelexLevelIndex(STRATEGY_ACHIEVED_LEVEL);

/**
 * A supplier counts as "achieved" once it has reached Completed, or Intelex
 * Handoff with its sequence-aware sub-level (`IntelexData.currentLevel` —
 * see `intelexLevels.deriveIntelexLevelBy`) at or past `STRATEGY_ACHIEVED_LEVEL`
 * (L3). `currentLevel` already stops at the first gap in the Real-date
 * sequence, so an L3 Real date captured without the earlier levels' (e.g.
 * imported Excel data) does not count — Intelex Handoff alone isn't enough
 * either.
 */
export function isAchievedSupplier(stage: string, currentLevel: string | null | undefined): boolean {
  if (stage === 'Completed') return true;
  return stage === 'Intelex Handoff' && intelexLevelIndex(currentLevel) >= STRATEGY_ACHIEVED_INDEX;
}
