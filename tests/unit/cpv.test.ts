import { describe, expect, it } from 'vitest';
import {
  cpvMatchesHierarchically,
  cpvSignificantPrefix,
  normalizeCpvCode,
} from '../../src/domain/cpv.js';
import { parseActorInput } from '../../src/domain/tender-schema.js';

describe('cpv helpers', () => {
  it('pads short prefixes to 8 digits', () => {
    expect(normalizeCpvCode('45')).toBe('45000000');
    expect(normalizeCpvCode('722')).toBe('72200000');
    expect(normalizeCpvCode('72000000')).toBe('72000000');
  });

  it('extracts the significant prefix per CPV level', () => {
    expect(cpvSignificantPrefix('72000000')).toBe('72');
    expect(cpvSignificantPrefix('72200000')).toBe('722');
    expect(cpvSignificantPrefix('72500000')).toBe('725');
    expect(cpvSignificantPrefix('72210000')).toBe('7221');
    expect(cpvSignificantPrefix('42600000')).toBe('426');
    expect(cpvSignificantPrefix('33692300')).toBe('336923');
  });

  it('matches hierarchically', () => {
    expect(cpvMatchesHierarchically('72110000', '72000000')).toBe(true);
    expect(cpvMatchesHierarchically('72110000', '72')).toBe(true);
    expect(cpvMatchesHierarchically('72110000', '72200000')).toBe(false);
    expect(cpvMatchesHierarchically('48311000', '72000000')).toBe(false);
  });

  it('normalizes short CPV codes in the actor input', () => {
    const criteria = parseActorInput({ cpvCodes: ['45', '722', '33692300'] });
    expect(criteria.cpvCodes).toEqual(['45000000', '72200000', '33692300']);
  });
});
