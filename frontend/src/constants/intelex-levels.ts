import type { IntelexLevel } from '../types';
import { ACCENT_COLORS } from './designTokens';

/**
 * The Intelex Handoff sub-levels, in sequence order.
 *
 * Intelex Handoff is ONE stage (see `TRACKER_STAGE_CONFIG`) with a sub-status
 * inside it — never seven stages. This array is the display order every consumer
 * shares: the Reports matrix's `levelCounts` breakdown and the Level filter of
 * the Tracker stage screen. `Completed` is the level a supplier carries once it
 * leaves the handoff, so it is last and normally empty on the active board.
 */
export const INTELEX_LEVELS: IntelexLevel[] = [
  'Investigate', 'L0', 'L1', 'L2', 'L3', 'L4', 'Completed',
];

/** The six levels a supplier moves through while it is IN the handoff (no `Completed`). */
export const INTELEX_HANDOFF_LEVELS: IntelexLevel[] = ['Investigate', 'L0', 'L1', 'L2', 'L3', 'L4'];

/** The level whose Real date closes the handoff for good (the move to stage Completed). */
export const INTELEX_FINAL_LEVEL: IntelexLevel = 'L4';

/** Stage colour of Intelex Handoff — the accent for every level-scoped chrome. */
export const INTELEX_LEVEL_COLOR = ACCENT_COLORS.info;

// ── Phases inside Intelex Handoff ──────────────────────────────────────────
// The handoff levels split in two phases around `MONITORING_START_LEVEL` (L2):
//   • development — Investigate, L0, L1 (not yet usable by a buyer);
//   • monitoring  — L2, L3, L4: a buyer can already use the supplier from L2
//     on, and it is followed until L4.
// This is deliberately independent of `STRATEGY_ACHIEVED_LEVEL` (L3, in
// `utils/strategy-helpers.ts`): that constant drives only the Strategy KPI
// criterion, never phase membership.
// A supplier in monitoring still belongs to the Intelex Handoff STAGE — the phase
// is only a view, so stage counts never change because of it.
// Mirrors the backend's `domain/intelexLevels.ts` (separate deploys, no shared code).

export type IntelexPhase = 'development' | 'monitoring';

export const INTELEX_PHASE_LABELS: Record<IntelexPhase, string> = {
  development: 'Development',
  monitoring: 'Ready for use – monitoring',
};

/**
 * The level from which a buyer can already use the supplier, and from which
 * the monitoring phase starts — the single place to change if that threshold
 * moves. Mirrors the backend's `domain/intelexLevels.ts`.
 */
export const MONITORING_START_LEVEL: IntelexLevel = 'L2';

const MONITORING_START_INDEX = INTELEX_HANDOFF_LEVELS.indexOf(MONITORING_START_LEVEL);

/** The phase a level belongs to, or null when it is outside the handoff sequence. */
export function intelexPhaseOf(level: string | null | undefined): IntelexPhase | null {
  const i = INTELEX_HANDOFF_LEVELS.indexOf(level as IntelexLevel);
  if (i < 0) return null;
  return i >= MONITORING_START_INDEX ? 'monitoring' : 'development';
}

/** True once the level is at or past `MONITORING_START_LEVEL` (L2+). */
export function isIntelexMonitoringLevel(level: string | null | undefined): boolean {
  return intelexPhaseOf(level) === 'monitoring';
}

/** The handoff levels of one phase, in sequence order. */
export function intelexLevelsOfPhase(phase: IntelexPhase): IntelexLevel[] {
  return INTELEX_HANDOFF_LEVELS.filter(level => intelexPhaseOf(level) === phase);
}

// ── Tab checkmarks — derived, never client-set ─────────────────────────────
// Mirrors the backend's `domain/intelexLevels.ts` tab-completion rule (separate
// deploys, no shared code — see the phases comment above): a ✓ means "every
// required field of this tab is filled", not "the user clicked Save". The
// frontend uses this ONLY to decide whether "Save & continue" may advance and
// what to tell the user when it can't — the real ✓ always comes back from the
// server on the next fetch (`TrackerSupplier.intelexTabsCompleted`), since the
// backend is what persists and re-derives it.

/** Every Timeline field pair, in sequence order — the unprefixed `intelex_*` key names. */
export const INTELEX_LEVEL_SEQUENCE: { expectedKey: string; realKey: string; label: string }[] = [
  { expectedKey: 'investigateExpected', realKey: 'investigateReal', label: 'Investigate' },
  { expectedKey: 'l0Expected', realKey: 'l0Real', label: 'L0' },
  { expectedKey: 'l1Expected', realKey: 'l1Real', label: 'L1' },
  { expectedKey: 'l2Expected', realKey: 'l2Real', label: 'L2' },
  { expectedKey: 'l3Expected', realKey: 'l3Real', label: 'L3' },
  { expectedKey: 'l4Expected', realKey: 'l4Real', label: 'L4' },
];

/** The fields `deriveIntelexTabFlags` reads: the Record tab's two fields plus every Timeline date. */
export type IntelexTabFlagInput = Partial<Record<string, string | null>> & {
  recordCreationDate?: string | null;
  investigateRecordNumber?: string | null;
};

/** A real 'YYYY-MM-DD' day — same rule as the backend's `realDay` (an ISO instant also qualifies). */
function hasIntelexDay(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim().slice(0, 10));
}

/** Record ✓ rule: both required fields captured. */
export function isIntelexRecordComplete(data: IntelexTabFlagInput | null | undefined): boolean {
  if (!data) return false;
  return hasIntelexDay(data.recordCreationDate) && !!data.investigateRecordNumber?.trim();
}

/**
 * Timeline ✓ rule: every level Investigate → L4 has BOTH its Expected and Real
 * date. Efficiency reuses this same predicate: it is derived from the
 * Timeline, never reviewed on its own.
 */
export function isIntelexTimelineComplete(data: IntelexTabFlagInput | null | undefined): boolean {
  if (!data) return false;
  return INTELEX_LEVEL_SEQUENCE.every(l => hasIntelexDay(data[l.expectedKey]) && hasIntelexDay(data[l.realKey]));
}

/** Efficiency ✓ rule — literally the Timeline rule. */
export const isIntelexEfficiencyComplete = isIntelexTimelineComplete;

/** The three tab checkmarks, derived together so every caller agrees on the same rule. */
export function deriveIntelexTabFlags(
  data: IntelexTabFlagInput | null | undefined,
): { record: boolean; timeline: boolean; efficiency: boolean } {
  const timeline = isIntelexTimelineComplete(data);
  return { record: isIntelexRecordComplete(data), timeline, efficiency: timeline };
}
