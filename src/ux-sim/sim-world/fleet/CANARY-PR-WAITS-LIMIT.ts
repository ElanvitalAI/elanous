import assert from 'node:assert/strict';
import { canary } from './canary-pr-waits-limit-walk.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-PR-WAITS-LIMIT',
  title: 'A finished canary waits out the GitHub limit and retries only the PR',
  async run() {
    const r = await canary({ create: 2, close: 1, waitMs: 240_000 });
    assert.deepEqual([r.stage, r.reason, r.runs, r.closed, r.waited], ['S10', 'ok', 1, 1, 720_000]);
    const bounded = await canary({ create: 99, close: 0, waitMs: 900_000 });
    assert.deepEqual([bounded.reason, bounded.waited], ['pr/open-failed', 900_000]);
    assert.match(bounded.detail, /not measured, GitHub's limit outlasted the wait/);
    return { ok: true };
  },
}];
