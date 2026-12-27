import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-82B2E330557FC010D0BA-PROOF',
  title: 'The reported seed type error stays fixed and returns when reverted',
  async run(ctx) {
    const result = spawnSync('node', ['src/ux-sim/sim-world/supervisors/fu-main-82b2e330557fc010d0ba-check.cjs'], {
      encoding: 'utf8', timeout: 120_000,
    });
    const expected = 'repaired: 0 diagnostics\nreverted: TS2322 at line 71\nmain: 0 diagnostics\n';
    if (result.error || result.status !== 0 || result.stdout !== expected) {
      return simWorldFailure('Seed type check failed', `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
    }
    ctx.recorder.event('seed-type-check', { repaired: 0, reverted: 'TS2322 at line 71', main: 0 });
    return { ok: true };
  },
}];
