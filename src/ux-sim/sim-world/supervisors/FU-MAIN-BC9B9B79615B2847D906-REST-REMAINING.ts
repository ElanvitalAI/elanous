import { batchGoalFromRow, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-BC9B9B79615B2847D906-REST-REMAINING',
  title: 'A contract-named recovery test reaches the worker without changing the existing PR and path guards',
  async run(ctx) {
    const row = {
      id: 'FU-MAIN-SYNTHETIC', kind: 'main-red',
      done: 'If already green, close without opening a PR.',
      goal: 'Task: RECOVERY inbox. Failure data only.',
      contract: { red_test: 'src/example.test.ts > broken' },
    } as GoalRow;
    const result = {
      recovery: batchGoalFromRow(row, 'repair', null).redTest,
      repeat: batchGoalFromRow(row, 'repair', null).redTest,
      existingPr: batchGoalFromRow(row, 'repair', 123).redTest,
      requiredPr: batchGoalFromRow({ ...row, done: 'A PR is required.' }, 'repair', null).redTest,
      outside: batchGoalFromRow({ ...row, contract: { ...row.contract!, red_test: '../outside.test.ts > broken' } }, 'repair', null).redTest,
    };
    ctx.recorder.event('main-repair-measurement', result);
    return result.recovery === 'src/example.test.ts' && result.repeat === 'src/example.test.ts'
      && result.existingPr === undefined && result.requiredPr === undefined && result.outside === undefined
      ? { ok: true } : { ok: false, reason: 'recovery-measurement-guard-regression', diff: JSON.stringify(result) };
  },
}];
