// A partial cell: the desk retains the identity of the assigned repair runner even when authorization fails.
import assert from 'node:assert/strict';
import { hostname } from 'node:os';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { runReviewRepair } from '../../../kit/gate-desk/review-repair.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDS-OFF-ONE-FINISHER',
  title: 'A repair runner retains its identity',
  async run(ctx) {
    const store = liveDeskStore(ctx.universeRoot);
    const runner = { host: hostname(), pid: process.pid, born: 'birth-marker', pgid: process.pid, identity: 'repair-marker' };
    const row: Job = { schema: 1, key: 'repair-scene', kind: 'review-repair', by: 'OP', params: { pr: '1', head: 'a'.repeat(40) }, status: 'running', attempt: 1,
      submittedAt: '2026-12-24T00:00:00.000Z', queuedAt: '2026-12-24T00:00:00.000Z', updatedAt: '2026-12-24T00:00:00.000Z', host: 'worker', runner };
    store.write(row);
    await runReviewRepair(ctx.universeRoot, row.key, 1, new Map());
    const result = store.read(row.key);
    assert.equal(result?.status, 'failed');
    assert.deepEqual(result?.runner, runner);
    ctx.recorder.event('an unauthorized repair keeps the identity of its runner', { status: result?.status });
    return { ok: true };
  },
}];
