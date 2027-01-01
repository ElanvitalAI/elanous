import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { simWorldScenarios as repairPinScenarios } from './goal-one-51121-proof.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the shipped hook through its existing real launch and push proof.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-417930C922',
  title: 'Missing tracking refs retain the pinned main comparison',
  async run(ctx) {
    const result = await repairPinScenarios[0]!.run(ctx);
    assert.deepEqual(result, { ok: true });
    // Run the named test itself and independent existing hook paths in the isolated universe.
    const runTest = (path: string) => {
      // source: .rules/30-harness/testing-gates.md (R-TST17); match the named proof test's 30-second limit.
      const test = spawnSync(process.execPath, ['test', '--timeout', '30000', path], {
        encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot },
      });
      const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
      assert.equal(test.status, 0, `${path}: ${output}`);
      return output;
    };
    assert.match(runTest('src/ux-sim/sim-world/supervisors/goal-one-51121-proof.test.ts'), /\b1 pass\b/);
    assert.match(runTest('src/ux-sim/sim-world/supervisors/goal-land-repair-65161-proof.sim.test.ts'), /\b1 pass\b/);
    assert.match(runTest('src/ux-sim/sim-world/supervisors/goal-fu-recovery-cdd943982cb8e854e5e2-18291-proof.sim.test.ts'), /\b1 pass\b/);
    return { ok: true };
  },
}];
