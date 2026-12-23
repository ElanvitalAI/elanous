// GOAL-ONE-49699-PROOF — Only the first message line determines inferred kind.
import { submitFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-49699-PROOF',
  title: 'Leading blank lines do not classify later signatures',
  async run(ctx) {
    const cases = [
      { message: '\nENOSPC', ref: 'blank-lf', expected: 'other' },
      { message: '  \r\nENOSPC', ref: 'blank-crlf', expected: 'other' },
      { message: 'unknown\nENOSPC', ref: 'unknown-first', expected: 'other' },
      { message: ' ENOSPC\nunknown', ref: 'signature-first', expected: 'disk' },
    ] as const;
    const results = [];
    for (const sample of cases) {
      const row = await submitFailure(sample.message, { ref: sample.ref }, ctx.universeRoot, 1);
      results.push({ ref: sample.ref, actual: row.kind, expected: sample.expected });
    }
    ctx.recorder.event('failure-classification', { results });
    return results.every(row => row.actual === row.expected)
      ? { ok: true }
      : simWorldFailure('FIRST-LINE-CLASSIFICATION', JSON.stringify(results));
  },
}];
