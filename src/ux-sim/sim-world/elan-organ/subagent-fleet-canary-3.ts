import assert from 'node:assert/strict';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { subagentCanaryScene } from './GOAL-SUBAGENT-FLEET-CANARY-3-PROOF.js';
import type { SimWorldScenario } from '../types.js';

/**
 * Proof for the shipped rail-installed entry. The helper opens only the synthetic event; all
 * hosts, pool bodies, and runner responses are fake devices inside each isolated universe.
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-FLEET-CANARY-3',
    title: 'Rail-installed subagent fleet canary gate',
    async run(ctx) {
      const cases = [
        { mode: 'pass' as const, state: 'open', passed: 3, held: false },
        { mode: 'failure' as const, state: 'held', passed: 2, held: true },
        { mode: 'substitute' as const, state: 'open', passed: 3, held: false },
        { mode: 'missing' as const, state: 'held', passed: 2, held: true },
      ];
      const observed: Array<{ mode: string; state: string; passed: number; required: number }> = [];

      for (const testCase of cases) {
        const root = join(ctx.universeRoot, `subagent-fleet-canary-${testCase.mode}`);
        try {
          const result = await subagentCanaryScene(root, testCase.mode);
          // Independent literals: these are the contract rows, not values copied from product output.
          assert.equal(result.state, testCase.state);
          assert.equal(result.passed, testCase.passed);
          assert.equal(result.required, 3);
          observed.push({ ...result, mode: testCase.mode });
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }

      assert.deepEqual(observed.map(row => row.state), ['open', 'held', 'open', 'held']);
      assert.deepEqual(observed.map(row => row.passed), [3, 2, 3, 2]);
      assert.ok(observed.every(row => row.required === 3));
      ctx.recorder.event('subagent.canary', {
        event: 'rail-installed',
        lanes: ['local', 'remote', 'spot'],
        noShadowMode: true,
        cases: observed,
      });
      return { ok: true };
    },
  },
];
