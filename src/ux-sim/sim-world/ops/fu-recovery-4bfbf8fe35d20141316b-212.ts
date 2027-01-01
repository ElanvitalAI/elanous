import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCausePolicy, nameFailures } from '../../../kit/fleet-conductor/failure-causes.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-4BFBF8FE35D20141316B-212',
  title: 'Repair scope refusal is correctly identified',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'outcomes.json');
    const reason = 'repair-diff-refused Repair diff refused for 53c11d8fdce4068feb93df5f19b441dd581ff94a at d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f: Error: files 7/60, outside target 4/3';
    const ancestry = 'repair-diff-refused Error: pinned repair base is not an ancestor of the proposed head';
    writeFileSync(file, JSON.stringify([
      { goal: 'scope', class: 'agent-fail', reason, wallMin: 1, peakRssMb: 128, body: 'child-harness' },
      { goal: 'ancestry', class: 'agent-fail', reason: ancestry, wallMin: 1, peakRssMb: 128, body: 'child-harness' },
    ]));
    const rows = JSON.parse(readFileSync(file, 'utf8')) as GoalOutcome[];
    nameFailures(rows, loadCausePolicy());
    const actual = rows.map(({ cause, owner, action }) => ({ cause, owner, action }));
    const expected = [
      { cause: 'repair-scope-limit', owner: 'TC', action: 'Inspect the named outside files and bring the repair within scope, or arrange a scope change' },
      { cause: 'repair-base-moved', owner: 'TC', action: 'Compare the repair with the main it was built on; send it out again' },
    ];
    ctx.recorder.event('failure.classified', { actual });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`classification mismatch: ${JSON.stringify(actual)}`);
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2 });
    return { ok: true };
  },
}];
