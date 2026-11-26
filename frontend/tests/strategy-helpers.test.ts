import { describe, expect, it } from 'vitest';
import { isAchievedSupplier, isHighPotentialSupplier } from '../src/utils/strategy-helpers';
import type { IntelexLevel } from '../src/types';

describe('isAchievedSupplier', () => {
  it('is true for Completed regardless of level', () => {
    const levels: IntelexLevel[] = ['Investigate', 'L0', 'L1', 'L2', 'L3', 'L4', 'Completed'];
    for (const level of levels) {
      expect(isAchievedSupplier('Completed', level)).toBe(true);
    }
  });

  it('is true for Intelex Handoff at L3 or L4', () => {
    expect(isAchievedSupplier('Intelex Handoff', 'L3')).toBe(true);
    expect(isAchievedSupplier('Intelex Handoff', 'L4')).toBe(true);
  });

  it('is false for Intelex Handoff below L3', () => {
    const levels: IntelexLevel[] = ['Investigate', 'L0', 'L1', 'L2'];
    for (const level of levels) {
      expect(isAchievedSupplier('Intelex Handoff', level)).toBe(false);
    }
  });

  it('is false for any other stage, even with a high level value', () => {
    expect(isAchievedSupplier('Preliminary Evaluation', 'L4')).toBe(false);
    expect(isAchievedSupplier('Supplier Evaluation', 'L4')).toBe(false);
    expect(isAchievedSupplier('Scouting Event', 'L4')).toBe(false);
    expect(isAchievedSupplier('Parking Lot', 'L4')).toBe(false);
  });
});

describe('isHighPotentialSupplier', () => {
  it('is true for Preliminary Evaluation and Supplier Evaluation', () => {
    expect(isHighPotentialSupplier('Preliminary Evaluation')).toBe(true);
    expect(isHighPotentialSupplier('Supplier Evaluation')).toBe(true);
  });

  it('is false for every other stage', () => {
    expect(isHighPotentialSupplier('Scouting Event')).toBe(false);
    expect(isHighPotentialSupplier('Parking Lot')).toBe(false);
    expect(isHighPotentialSupplier('Intelex Handoff')).toBe(false);
    expect(isHighPotentialSupplier('Completed')).toBe(false);
  });
});
