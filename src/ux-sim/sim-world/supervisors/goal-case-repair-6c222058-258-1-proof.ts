// The failure naming door reads the shipped policy against recorded and synthetic diagnostics.
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadCausePolicy, nameFailures } from '../../../kit/fleet-conductor/failure-causes.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-6C222058-258-1-PROOF',
  title: 'Ancestry failures retain only established causes',
  async run(ctx) {
    try {
      const policyFile = join(ctx.universeRoot, 'failure-causes.yaml');
      copyFileSync(resolve(import.meta.dir, '../../../../graphs/policies/fleet-failure-causes.yaml'), policyFile);
      const policy = loadCausePolicy(policyFile);
      const reasons = [
        'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for c14f3046e1826cb56c7f8621a3f0f96838daec1a at 5b6bf58d5ca6f77b3e43b8f98264924a9ee359c7: Error: Command failed: git merge-base --is-ancestor 33b9f2bc09665e915b473181e1b9f3702765222f 5b6bf58d5ca6f77b3e43b8f98264924a9ee359c7 Repair budget spent. Hand off the diagnostics.',
        'repair-diff-refused: pinned repair base is not an ancestor of the proposed head',
        'repair-diff-refused: could not check pinned repair base ancestry (git status 128): Command failed: git merge-base --is-ancestor a b\nfatal: not a git repository',
        'repair-diff-refused: files 7/60, outside target 4/3: a, b, c, d',
      ];
      const rows = reasons.map((reason, i) => ({ goal: `synthetic-${i}`, class: 'agent-fail', failureClass: 'repair-diff-refused', reason } as GoalOutcome));
      nameFailures(rows, policy);
      ctx.recorder.event('failure names', { results: rows.map(({ cause, action }) => ({ cause, action })) });
      assert.deepEqual(rows.map(({ cause, action }) => ({ cause, action })), [
        { cause: 'repair-ancestry-check-unconfirmed', action: 'Inspect Git status, stderr, and the relevant history before deciding what to do' },
        { cause: 'repair-base-moved', action: 'Compare the repair with the main it was built on; send it out again' },
        { cause: 'repair-ancestry-check-unconfirmed', action: 'Inspect Git status, stderr, and the relevant history before deciding what to do' },
        { cause: 'repair-scope-limit', action: 'Inspect the named outside files and bring the repair within scope, or arrange a scope change' },
      ], 'recorded failure and contrasting diagnostics must retain their distinct meanings');
      return { ok: true };
    } catch (e) { return { ok: false, diff: e instanceof Error ? e.message : String(e) }; }
  },
}];
