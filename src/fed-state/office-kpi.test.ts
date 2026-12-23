import { expect, test } from 'bun:test';
import { officeKpi, type OfficeJobReceipt } from './office-kpi.js';
import type { Fact } from './ledger.js';

const start = new Date('2026-12-21T11:00:00Z'), end = new Date('2026-12-21T12:00:00Z');
const row: OfficeJobReceipt = { jobHandle: 'fixture-job', pcHandle: 'fixture-pc',
  startedAt: '2026-12-21T11:00:00Z', finishedAt: '2026-12-21T11:10:00Z',
  outcome: 'completed', humanSteps: 0, layer1Steps: 0, totalSteps: 0 };
const fact = (patch: Partial<OfficeJobReceipt> = {}, ts = '2026-12-21T11:20:00Z'): Fact =>
  ({ type: 'work', kind: 'office-job', ts, officeJob: { ...row, ...patch } });

test('latest valid collector receipt wins regardless of input order; PC scope is retained', () => {
  const result = officeKpi([fact({ outcome: 'failed' }, '2026-12-21T11:30:00Z'), fact(),
    fact({ pcHandle: 'fixture-other-pc' })], start, end);
  expect(result).toMatchObject({
    jobs: 2, pcs: 2, completed: 1, completionPct: 50, layer1Pct: 0,
  });
  expect(result.minutesPerPc).toBe(10);
});

test('malformed counters cannot inflate totals or overwrite a valid receipt', () => {
  const result = officeKpi([fact(), fact({ totalSteps: -1 }), fact({ layer1Steps: 1 }),
    fact({ humanSteps: NaN }), fact({ jobHandle: '' }), fact({ startedAt: 'invalid' })], start, end);
  expect(result).toMatchObject({ jobs: 1, completed: 1, invalidExcluded: 4, clockSkewExcluded: 1 });
  expect(result.minutesPerPc).toBe(10);
});
