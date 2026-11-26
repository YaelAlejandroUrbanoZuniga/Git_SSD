import { describe, expect, it } from 'vitest';
import {
  intelexLevelsOfPhase,
  intelexPhaseOf,
  isIntelexMonitoringLevel,
  MONITORING_START_LEVEL,
} from '../src/constants/intelex-levels';

describe('intelexPhaseOf', () => {
  it('returns development before MONITORING_START_LEVEL (L2)', () => {
    expect(intelexPhaseOf('Investigate')).toBe('development');
    expect(intelexPhaseOf('L0')).toBe('development');
    expect(intelexPhaseOf('L1')).toBe('development');
  });

  it('returns monitoring from MONITORING_START_LEVEL (L2) on', () => {
    expect(MONITORING_START_LEVEL).toBe('L2');
    expect(intelexPhaseOf('L2')).toBe('monitoring');
    expect(intelexPhaseOf('L3')).toBe('monitoring');
    expect(intelexPhaseOf('L4')).toBe('monitoring');
  });

  it('returns null outside the handoff sequence', () => {
    expect(intelexPhaseOf('Completed')).toBeNull();
    expect(intelexPhaseOf(null)).toBeNull();
    expect(intelexPhaseOf(undefined)).toBeNull();
    expect(intelexPhaseOf('bogus')).toBeNull();
  });
});

describe('isIntelexMonitoringLevel', () => {
  it('is false below L2', () => {
    expect(isIntelexMonitoringLevel('Investigate')).toBe(false);
    expect(isIntelexMonitoringLevel('L0')).toBe(false);
    expect(isIntelexMonitoringLevel('L1')).toBe(false);
  });

  it('is true at or past L2', () => {
    expect(isIntelexMonitoringLevel('L2')).toBe(true);
    expect(isIntelexMonitoringLevel('L3')).toBe(true);
    expect(isIntelexMonitoringLevel('L4')).toBe(true);
  });

  it('is false outside the handoff sequence', () => {
    expect(isIntelexMonitoringLevel('Completed')).toBe(false);
    expect(isIntelexMonitoringLevel(null)).toBe(false);
  });
});

describe('intelexLevelsOfPhase', () => {
  it('lists the development levels in sequence order', () => {
    expect(intelexLevelsOfPhase('development')).toEqual(['Investigate', 'L0', 'L1']);
  });

  it('lists the monitoring levels in sequence order', () => {
    expect(intelexLevelsOfPhase('monitoring')).toEqual(['L2', 'L3', 'L4']);
  });
});
