// Intelex Handoff sub-levels — the single definition of the level sequence and
// of what "the level a supplier had reached" means.
//
// Intelex Handoff is ONE tracker stage (see domain/constants.ts) with a sub-status
// inside it: Investigate → L0 → L1 → L2 → L3 → L4 (→ Completed, set only when the
// supplier leaves the stage — see trackerService). The sub-status is never stored
// per transition: the "Real" date of each level IS the historical record, so the
// level on any date is derived from those dates rather than read from a log.
//
// Two consumers share this module:
//   • suppliersService.updateSupplier — sequencing rule + the LIVE currentLevel it
//     persists on IntelexData (every Real that exists, regardless of date).
//   • reportsService.getStageSnapshot — the level a supplier had ON a past date
//     (only the Reals captured on/before that date count).

export type IntelexRealKey =
  | 'investigateReal' | 'l0Real' | 'l1Real' | 'l2Real' | 'l3Real' | 'l4Real';

export type IntelexExpectedKey =
  | 'investigateExpected' | 'l0Expected' | 'l1Expected' | 'l2Expected' | 'l3Expected' | 'l4Expected';

/** The level before any Real is captured — also the DB default of `currentLevel`. */
export const INTELEX_BASE_LEVEL = 'Investigate';

/**
 * Level order. `realKey`/`expectedKey` are the IntelexData columns holding that
 * level's "Real"/"Expected" date (post prefix-strip, i.e. the wire's
 * `intelex_l0Real` → `l0Real`), `label` is how the level is named in
 * user-facing errors.
 */
export const INTELEX_LEVEL_SEQUENCE: {
  realKey: IntelexRealKey; expectedKey: IntelexExpectedKey; label: string; level: string;
}[] = [
  { realKey: 'investigateReal', expectedKey: 'investigateExpected', label: 'Investigate', level: 'Investigate' },
  { realKey: 'l0Real', expectedKey: 'l0Expected', label: 'L0', level: 'L0' },
  { realKey: 'l1Real', expectedKey: 'l1Expected', label: 'L1', level: 'L1' },
  { realKey: 'l2Real', expectedKey: 'l2Expected', label: 'L2', level: 'L2' },
  { realKey: 'l3Real', expectedKey: 'l3Expected', label: 'L3', level: 'L3' },
  { realKey: 'l4Real', expectedKey: 'l4Expected', label: 'L4', level: 'L4' },
];

/** The Real-date columns, for a Prisma `select`. */
export const INTELEX_REAL_SELECT = Object.fromEntries(
  INTELEX_LEVEL_SEQUENCE.map(l => [l.realKey, true]),
) as Record<IntelexRealKey, true>;

/** Just the Real dates — what every derivation here needs off an IntelexData row. */
export type IntelexRealDates = Partial<Record<IntelexRealKey, string | null>>;

/**
 * THE criterion, in one place: the furthest level such that it and every level
 * before it counts as reached. Stops at the first gap, so an out-of-order Real
 * (which the update path rejects anyway, but legacy/imported rows may carry)
 * never skips a level. `reached(i)` decides what "reached" means for the caller
 * — mere existence of the Real, or existence *on or before* a given date.
 */
export function deriveIntelexLevelBy(reached: (index: number) => boolean): string {
  let level = INTELEX_BASE_LEVEL;
  for (let i = 0; i < INTELEX_LEVEL_SEQUENCE.length; i++) {
    if (!reached(i)) break;
    level = INTELEX_LEVEL_SEQUENCE[i].level;
  }
  return level;
}

/**
 * The 'YYYY-MM-DD' day of a stored Real date, or null when it is absent or not a
 * date. The columns are NVarChar and the UI writes plain 'YYYY-MM-DD', but an ISO
 * instant would also arrive day-first — slicing keeps both comparable, and that
 * format sorts chronologically under plain string comparison (same convention as
 * the history `date` columns; see reportsService).
 */
function realDay(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const day = value.trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/**
 * The Intelex sub-level the supplier had reached **as of `asOfDateISO`**: the
 * furthest level whose Real date (and every Real before it) is on or before that
 * day. `'Investigate'` when none is yet — including when the supplier has no
 * IntelexData row at all.
 *
 * This is what makes a PAST report show the level of that date instead of today's:
 * the live `currentLevel` column always reflects the present. Note it can never
 * return `'Completed'` — that value is set when the supplier leaves the stage, and
 * such suppliers are out of the snapshot (COMPLETED is not ACTIVE).
 */
export function deriveIntelexLevelAsOf(
  intelexData: IntelexRealDates | null | undefined,
  asOfDateISO: string,
): string {
  if (!intelexData) return INTELEX_BASE_LEVEL;
  return deriveIntelexLevelBy(i => {
    const day = realDay(intelexData[INTELEX_LEVEL_SEQUENCE[i].realKey]);
    return day !== null && day <= asOfDateISO;
  });
}

// ── Phases inside Intelex Handoff ──────────────────────────────────────────
// The six levels split in two phases around `MONITORING_START_LEVEL` (L2):
//   • development — Investigate, L0, L1 (not yet usable by a buyer);
//   • monitoring  — L2, L3, L4 ("Ready for use – monitoring"): a buyer can
//     already use the supplier from L2 on, and it is followed for about a
//     year until L4 and stays editable.
// This is deliberately independent of the Strategy KPI criterion (L3, see the
// frontend's `utils/strategy-helpers.ts` — the backend no longer computes this
// itself, see backend/README.md §2.2b): that criterion never gates phase
// membership — a supplier can be "ready for use" (L2) before the commodity's
// strategy KPI is met (L3).
// A supplier in monitoring is still in the Intelex Handoff STAGE — the phase is
// a view over `currentLevel`, never a stage of its own, so stage counts don't move.
// Mirrored in `frontend/src/constants/intelex-levels.ts`.

export type IntelexPhase = 'development' | 'monitoring';
export const INTELEX_PHASES: readonly IntelexPhase[] = ['development', 'monitoring'];

/** The level whose Real date closes the handoff for good (→ stage Completed). */
export const INTELEX_FINAL_LEVEL = INTELEX_LEVEL_SEQUENCE[INTELEX_LEVEL_SEQUENCE.length - 1];

/**
 * The level from which a buyer can already use the supplier, and from which
 * the monitoring phase starts — the single place to change if that threshold
 * moves. The Strategy KPI criterion is a separate concept (see the phases
 * comment above) and is never read here.
 */
export const MONITORING_START_LEVEL = 'L2';

/** Position of `level` in the sequence, or -1 for anything outside it ('Completed', legacy values). */
export function intelexLevelIndex(level: string | null | undefined): number {
  return INTELEX_LEVEL_SEQUENCE.findIndex(l => l.level === level);
}

const MONITORING_START_INDEX = intelexLevelIndex(MONITORING_START_LEVEL);

/** The phase a level belongs to, or null when the level is outside the sequence. */
export function intelexPhaseOf(level: string | null | undefined): IntelexPhase | null {
  const i = intelexLevelIndex(level);
  if (i < 0) return null;
  return i >= MONITORING_START_INDEX ? 'monitoring' : 'development';
}

/** True once the level is at or past `MONITORING_START_LEVEL` (L2+): "Ready for use – monitoring". */
export function isIntelexMonitoringLevel(level: string | null | undefined): boolean {
  return intelexPhaseOf(level) === 'monitoring';
}

/** The `currentLevel` values of each phase, for a Prisma `in` filter. */
export function intelexLevelsOfPhase(phase: IntelexPhase): string[] {
  return INTELEX_LEVEL_SEQUENCE.map(l => l.level).filter(level => intelexPhaseOf(level) === phase);
}

/** True when the given level's Real date is captured (a real 'YYYY-MM-DD' day). */
export function hasIntelexReal(
  intelexData: IntelexRealDates | null | undefined,
  realKey: IntelexRealKey,
): boolean {
  return realDay(intelexData?.[realKey]) !== null;
}

// ── Tab checkmarks — derived, never client-set ─────────────────────────────
// A ✓ means "every required field of this tab is filled and saved", not "the
// user clicked Save" — suppliers are saved level by level (to see efficiency
// and advance L1 → L2), so partial saves are normal and must not earn a ✓.
// This is the ONE place that answers "is this tab complete", reused by both
// `suppliersService.updateSupplier` (so a save can't persist a stale ✓) and
// `supplierMapper.toSupplierDTO` (so a GET re-derives it regardless of what is
// stored — a stale column, a client-sent flag, or data written by the Excel
// importer can never show a ✓ the data does not support).
// Mirrored in `frontend/src/constants/intelex-levels.ts` (separate deploys, no
// shared code — see the phases comment above).

/** The Record tab's two required fields — the input `deriveIntelexTabFlags` needs. */
export type IntelexRecordFields = {
  recordCreationDate?: string | null;
  investigateRecordNumber?: string | null;
};

/** Every field `deriveIntelexTabFlags` reads: the Record fields plus all twelve Timeline dates. */
export type IntelexTabData = IntelexRecordFields
  & Partial<Record<IntelexRealKey | IntelexExpectedKey, string | null>>;

/** Record ✓ rule: both required fields captured (a real day for the date, free text for the number). */
export function isIntelexRecordComplete(data: IntelexRecordFields | null | undefined): boolean {
  if (!data) return false;
  return realDay(data.recordCreationDate) !== null
    && typeof data.investigateRecordNumber === 'string'
    && data.investigateRecordNumber.trim().length > 0;
}

/**
 * Timeline ✓ rule: every level Investigate → L4 has BOTH its Expected and Real
 * date — not just the Real the sequencing rule requires. Efficiency reuses this
 * same predicate (`isIntelexEfficiencyComplete`): it is derived from the
 * Timeline, never reviewed on its own, so the two can never disagree.
 */
export function isIntelexTimelineComplete(
  data: Partial<Record<IntelexRealKey | IntelexExpectedKey, string | null>> | null | undefined,
): boolean {
  if (!data) return false;
  return INTELEX_LEVEL_SEQUENCE.every(
    l => realDay(data[l.expectedKey]) !== null && realDay(data[l.realKey]) !== null,
  );
}

/** Efficiency ✓ rule — literally the Timeline rule (see `isIntelexTimelineComplete`). */
export const isIntelexEfficiencyComplete = isIntelexTimelineComplete;

/** The three tab checkmarks, derived together so every caller agrees on the same rule. */
export function deriveIntelexTabFlags(
  data: IntelexTabData | null | undefined,
): { record: boolean; timeline: boolean; efficiency: boolean } {
  const timeline = isIntelexTimelineComplete(data);
  return { record: isIntelexRecordComplete(data), timeline, efficiency: timeline };
}

/** Record + every Expected/Real column — what the Completed-close gate needs, for a Prisma `select`. */
export const INTELEX_TAB_COMPLETION_SELECT = {
  recordCreationDate: true,
  investigateRecordNumber: true,
  ...INTELEX_REAL_SELECT,
  ...Object.fromEntries(INTELEX_LEVEL_SEQUENCE.map(l => [l.expectedKey, true])) as Record<IntelexExpectedKey, true>,
} as const;

/**
 * Exactly what keeps `deriveIntelexTabFlags` from being all-true, as
 * human-readable reasons: Record (when either required field is missing)
 * and/or each Timeline level still missing its Expected and/or Real date.
 * Empty once every tab checkmark holds — THE gate
 * `trackerService.moveSupplierToStage` uses to close Intelex Handoff into
 * 'Completed' (this already implies the L4 Expected and Real dates, since
 * Timeline covers every level in the sequence — one rule, one message
 * source, no separate L4-only check).
 */
export function describeIncompleteIntelexTabs(data: IntelexTabData | null | undefined): string[] {
  const reasons: string[] = [];
  if (!isIntelexRecordComplete(data)) {
    reasons.push('Record (creation date and/or Investigate record number missing)');
  }
  for (const l of INTELEX_LEVEL_SEQUENCE) {
    const missingParts: string[] = [];
    if (realDay(data?.[l.expectedKey]) === null) missingParts.push('Expected');
    if (realDay(data?.[l.realKey]) === null) missingParts.push('Real');
    if (missingParts.length > 0) {
      reasons.push(`${l.label} (${missingParts.join(' and ')} date missing)`);
    }
  }
  return reasons;
}
