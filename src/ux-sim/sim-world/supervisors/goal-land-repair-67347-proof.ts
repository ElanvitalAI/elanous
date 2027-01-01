import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as repaired } from './goal-fu-recovery-d0622714313a4d3bd319-25131-proof.js';
import { simWorldScenarios as mainRecovery } from './cause-elsewhere-e1faa5d730.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-67347-PROOF',
  title: 'Async launch coverage and main recovery coexist',
  async run(ctx) {
    const pending = repaired[0]!.run(ctx);
    assert.ok(pending instanceof Promise, 'launch coverage must return a promise');
    const coverage = await pending;
    assert.equal(coverage.ok, true, 'launch coverage must pass');
    const main = await mainRecovery[0]!.run(ctx);
    assert.equal(main.ok, true, 'main recovery must still pass');
    ctx.recorder.event('land-repair-67347', { coverage: coverage.ok, main: main.ok });
    return { ok: true };
  },
}];
