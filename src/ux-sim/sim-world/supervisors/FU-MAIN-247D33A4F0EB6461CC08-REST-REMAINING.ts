import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

const file = 'src/ux-sim/sim-world/supervisors/GOAL-RAIL-DECIDED-MAIN-STUCK-PROOF.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-247D33A4F0EB6461CC08-REST-REMAINING',
  title: 'The dormant writer refuses an unreadable security policy',
  async run(ctx) {
    for (const [args, expected] of [
      [[file, '-t', 'C2 E2 dormant writer · security policy'], 1],
      [[file], 43],
    ] as const) {
      const result = spawnSync(process.execPath, ['test', ...args], { encoding: 'utf8', timeout: 120_000 });
      const output = (result.stdout ?? '') + (result.stderr ?? '');
      assert.equal(result.error, undefined, String(result.error));
      assert.equal(result.status, 0, output);
      assert.match(output, new RegExp(`\\b${expected} pass\\b`, 'u'));
      assert.match(output, /\b0 fail\b/u);
    }
    ctx.recorder.event('security-policy-regression', { selected: 'passed', fullFile: 'passed' });
    return { ok: true };
  },
}];
