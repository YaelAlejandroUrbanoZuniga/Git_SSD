import { describe, expect, it } from 'vitest';
import {
  deriveIntelexTabFlags,
  isIntelexEfficiencyComplete,
  isIntelexRecordComplete,
  isIntelexTimelineComplete,
} from '../../src/domain/intelexLevels';
import { toSupplierDTO } from '../../src/mappers/supplierMapper';
import { fakeSupplierRow } from '../helpers/mockPrisma';

/** Every level's Expected + Real, all captured — the fully-complete Timeline. */
const COMPLETE_TIMELINE = {
  investigateExpected: '2026-01-01', investigateReal: '2026-01-02',
  l0Expected: '2026-01-10', l0Real: '2026-01-12',
  l1Expected: '2026-02-01', l1Real: '2026-02-03',
  l2Expected: '2026-03-01', l2Real: '2026-03-03',
  l3Expected: '2026-04-01', l3Real: '2026-04-03',
  l4Expected: '2026-05-01', l4Real: '2026-05-03',
};

describe('isIntelexRecordComplete — Record ✓ rule', () => {
  it('is false when empty (no row at all)', () => {
    expect(isIntelexRecordComplete(null)).toBe(false);
    expect(isIntelexRecordComplete(undefined)).toBe(false);
    expect(isIntelexRecordComplete({})).toBe(false);
  });

  it('is false when only one of the two required fields is filled (partial)', () => {
    expect(isIntelexRecordComplete({ recordCreationDate: '2026-01-01', investigateRecordNumber: null })).toBe(false);
    expect(isIntelexRecordComplete({ recordCreationDate: null, investigateRecordNumber: 'REC-123' })).toBe(false);
    expect(isIntelexRecordComplete({ recordCreationDate: '  ', investigateRecordNumber: 'REC-123' })).toBe(false);
  });

  it('is true once both required fields are filled (complete)', () => {
    expect(isIntelexRecordComplete({ recordCreationDate: '2026-01-01', investigateRecordNumber: 'REC-123' })).toBe(true);
  });

  it('rejects a record number that is only whitespace', () => {
    expect(isIntelexRecordComplete({ recordCreationDate: '2026-01-01', investigateRecordNumber: '   ' })).toBe(false);
  });
});

describe('isIntelexTimelineComplete / isIntelexEfficiencyComplete — Timeline ✓ rule', () => {
  it('is false when empty (no dates at all)', () => {
    expect(isIntelexTimelineComplete(null)).toBe(false);
    expect(isIntelexTimelineComplete({})).toBe(false);
  });

  it('is false with only Investigate and L0 captured (partial — the acceptance-criteria scenario)', () => {
    const partial = {
      investigateExpected: '2026-01-01', investigateReal: '2026-01-02',
      l0Expected: '2026-01-10', l0Real: '2026-01-12',
    };
    expect(isIntelexTimelineComplete(partial)).toBe(false);
  });

  it('is false when every level has a Real but one is missing its Expected only', () => {
    const missingOneExpected = { ...COMPLETE_TIMELINE, l3Expected: null };
    expect(isIntelexTimelineComplete(missingOneExpected)).toBe(false);
  });

  it('is false when every level has an Expected but one is missing its Real only', () => {
    const missingOneReal = { ...COMPLETE_TIMELINE, l2Real: null };
    expect(isIntelexTimelineComplete(missingOneReal)).toBe(false);
  });

  it('is true once every level Investigate → L4 has both Expected and Real (complete)', () => {
    expect(isIntelexTimelineComplete(COMPLETE_TIMELINE)).toBe(true);
  });

  it('efficiency is literally the timeline rule', () => {
    expect(isIntelexEfficiencyComplete).toBe(isIntelexTimelineComplete);
  });
});

describe('deriveIntelexTabFlags — the one shared helper', () => {
  it('returns all three false for an empty row', () => {
    expect(deriveIntelexTabFlags(null)).toEqual({ record: false, timeline: false, efficiency: false });
  });

  it('scores Record and Timeline independently on a partial row', () => {
    expect(deriveIntelexTabFlags({
      recordCreationDate: '2026-01-01',
      investigateRecordNumber: 'REC-123',
      investigateExpected: '2026-01-01',
      investigateReal: '2026-01-02',
    })).toEqual({ record: true, timeline: false, efficiency: false });
  });

  it('is fully true once the Record fields and every level are complete', () => {
    expect(deriveIntelexTabFlags({
      recordCreationDate: '2026-01-01',
      investigateRecordNumber: 'REC-123',
      ...COMPLETE_TIMELINE,
    })).toEqual({ record: true, timeline: true, efficiency: true });
  });
});

describe('toSupplierDTO — the mapper never trusts a stored ✓ the data does not support', () => {
  it('shows no ✓ for an imported supplier whose stored flags are true but dates are missing', () => {
    const row = fakeSupplierRow({ stage: 'Intelex Handoff' });
    (row as unknown as { intelexData: unknown }).intelexData = {
      hasTabs: true,
      tabRecord: true,
      tabTimeline: true,
      tabEfficiency: true,
      currentLevel: 'Investigate',
      recordCreationDate: '2026-01-01',
      investigateRecordNumber: 'REC-123',
      investigateExpected: '2026-01-01',
      investigateReal: null,
      l0Expected: null, l0Real: null, l1Expected: null, l1Real: null,
      l2Expected: null, l2Real: null, l3Expected: null, l3Real: null,
      l4Expected: null, l4Real: null,
      efficiencyL0: null, efficiencyL1: null, efficiencyL2: null,
      efficiencyL3: null, efficiencyL4: null, efficiencyGlobal: null,
      saved: true,
    };

    const dto = toSupplierDTO(row);
    expect(dto.intelexTabsCompleted).toEqual({ record: true, timeline: false, efficiency: false });
  });

  it('shows a ✓ once the underlying data actually supports it', () => {
    const row = fakeSupplierRow({ stage: 'Intelex Handoff' });
    (row as unknown as { intelexData: unknown }).intelexData = {
      hasTabs: true,
      tabRecord: false,
      tabTimeline: false,
      tabEfficiency: false,
      currentLevel: 'L4',
      recordCreationDate: '2026-01-01',
      investigateRecordNumber: 'REC-123',
      ...COMPLETE_TIMELINE,
      efficiencyL0: 0.95, efficiencyL1: 0.95, efficiencyL2: 0.95,
      efficiencyL3: 0.95, efficiencyL4: 0.95, efficiencyGlobal: 0.95,
      saved: true,
    };

    const dto = toSupplierDTO(row);
    expect(dto.intelexTabsCompleted).toEqual({ record: true, timeline: true, efficiency: true });
  });
});
