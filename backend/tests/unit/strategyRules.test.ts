import { describe, expect, it } from 'vitest';
import { isAchievedSupplier } from '../../src/domain/strategyRules';
import { deriveIntelexLevelBy, INTELEX_LEVEL_SEQUENCE, type IntelexRealDates } from '../../src/domain/intelexLevels';

/** The same sequencing rule suppliersService.updateSupplier uses to derive the live `currentLevel`. */
function currentLevelFrom(data: IntelexRealDates): string {
  return deriveIntelexLevelBy(i => !!data[INTELEX_LEVEL_SEQUENCE[i].realKey]);
}

describe('isAchievedSupplier (strategy KPI criterion)', () => {
  it('does not count Intelex Handoff below L3 (L2 closed)', () => {
    expect(isAchievedSupplier('Intelex Handoff', 'L2')).toBe(false);
  });

  it('does not count Intelex Handoff with no currentLevel', () => {
    expect(isAchievedSupplier('Intelex Handoff', null)).toBe(false);
    expect(isAchievedSupplier('Intelex Handoff', undefined)).toBe(false);
  });

  it('counts Intelex Handoff once the sequence-aware level reaches L3', () => {
    expect(isAchievedSupplier('Intelex Handoff', 'L3')).toBe(true);
  });

  it('counts Intelex Handoff past L3 (L4)', () => {
    expect(isAchievedSupplier('Intelex Handoff', 'L4')).toBe(true);
  });

  it('counts Completed regardless of currentLevel', () => {
    expect(isAchievedSupplier('Completed', null)).toBe(true);
    expect(isAchievedSupplier('Completed', 'Investigate')).toBe(true);
  });

  it('does not count any other stage', () => {
    expect(isAchievedSupplier('Parking Lot', 'L3')).toBe(false);
    expect(isAchievedSupplier('Preliminary Evaluation', null)).toBe(false);
  });

  // The acceptance-criteria scenario: with imported Excel data a supplier can carry
  // an l3Real with an earlier level missing. `currentLevel` (deriveIntelexLevelBy)
  // stops at the first gap, so it never reaches 'L3' in that case — isAchievedSupplier
  // trusts currentLevel completely and performs no date reads of its own.
  it('a supplier with l3Real but no l1Real is NOT achieved (currentLevel stops at the gap)', () => {
    const currentLevel = currentLevelFrom({
      investigateReal: '2026-01-01', l0Real: '2026-01-02', l1Real: null,
      l2Real: '2026-01-10', l3Real: '2026-01-20',
    });
    expect(currentLevel).toBe('L0');
    expect(isAchievedSupplier('Intelex Handoff', currentLevel)).toBe(false);
  });

  it('a supplier with Investigate through L3 Real all present IS achieved', () => {
    const currentLevel = currentLevelFrom({
      investigateReal: '2026-01-01', l0Real: '2026-01-02', l1Real: '2026-01-05',
      l2Real: '2026-01-10', l3Real: '2026-01-20',
    });
    expect(currentLevel).toBe('L3');
    expect(isAchievedSupplier('Intelex Handoff', currentLevel)).toBe(true);
  });
});
