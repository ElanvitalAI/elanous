import { expect, test } from 'bun:test';
import { ceoTick, loadMandate, type CeoFacts } from './index.js';

const base: CeoFacts = {
  guardianDiagnosisAgeMin: 1, opThinkAgeMin: 1,
  guardian: { brainExhausted: false, turns: null, acts: null, harmful: null, ledgerSplit: null },
  hq: { loadPerCpu: 3, rebooting: false, causes: [], top: ['alpha 4.0', 'beta 3.0', 'gamma 2.0'] },
  elans: [], kpis: [], patterns: [], budgetOverrun: null,
};

test('unknown overload with measured CPU keeps cause-search and carries the latest CPU sample', () => {
  const mandate = loadMandate();
  const first = ceoTick({ facts: base, mandate, prev: [], nowMs: 0, version: '0.4.24' });
  const second = ceoTick({
    facts: { ...base, hq: { ...base.hq, top: ['delta 5.0', 'gamma 2.5', 'beta 1.0'] } },
    mandate, prev: [first], nowMs: 900000, version: '0.4.24',
  });
  const h1 = [first.heal, ...(first.also ?? [])].find(x => x?.symptom === 'hq-overload');
  const h2 = [second.heal, ...(second.also ?? [])].find(x => x?.symptom === 'hq-overload');
  expect([h1?.search, h1?.held]).toEqual(['cause-search:hq-overload', 'first-sight']);
  expect(h1?.orders).toBeUndefined();
  expect(h1?.argv.join(' ')).toContain('busiest alpha 4.0, beta 3.0, gamma 2.0');
  expect([h2?.search, h2?.held]).toEqual(['cause-search:hq-overload', undefined]);
  expect(h2?.orders?.map(o => o.cause)).toEqual(['measured-cpu']);
  expect(h2?.orders?.[0]?.argv.join(' ')).toContain('busiest delta 5.0, gamma 2.5, beta 1.0');
  expect(h2?.orders?.[0]?.argv.join(' ')).not.toContain('alpha 4.0');
  expect(h2?.argv.join(' ')).toContain('busiest delta 5.0, gamma 2.5, beta 1.0');
  expect(h2?.argv.join(' ')).not.toContain('alpha 4.0');

  const noSearch = ceoTick({ facts: base, mandate: { ...mandate, cause_search: undefined }, prev: [], nowMs: 0, version: '0.4.24' });
  const h3 = [noSearch.heal, ...(noSearch.also ?? [])].find(x => x?.symptom === 'hq-overload');
  expect(h3?.orders?.[0]?.cause).toBe('measured-cpu');
  expect(h3?.orders?.[0]?.argv.join(' ')).toContain('busiest alpha 4.0, beta 3.0, gamma 2.0');
});
