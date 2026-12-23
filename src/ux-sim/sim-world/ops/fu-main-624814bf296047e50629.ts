// FU-MAIN-624814BF296047E50629: a missing failure report is not evidence of a passing test.
// Test reports accept arbitrary names, including dynamic and non-JavaScript tests, so source scans
// cannot establish that a failure is absent or that the original test now passes.
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIXTURE = 'src/fixture/sample.test.ts > sample > fails';
const FIXTURE_HASH = 'D4A17A15EF98C11A8018';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-624814BF296047E50629',
  title: 'RECOVERY test failure 4D177D77F2870B08226E-238: original report required',
  async run(ctx) {
    const id = recordFailure(FIXTURE, { kind: 'test', ref: FIXTURE, by: 'sim' }, ctx.universeRoot, 1_800_000_000_000);
    ctx.recorder.event('fixture-failure', { id });
    if (id !== FIXTURE_HASH + '-0') return simWorldFailure(`fixture id ${id} != ${FIXTURE_HASH}-0`, 'identity formula drifted');
    if (failures(ctx.universeRoot).length !== 1) return simWorldFailure('fixture row count != 1', 'inbox did not persist one row');
    return simWorldFailure('original failure report and current execution are required',
      'original failure identity and current result unresolved');
  },
}];
