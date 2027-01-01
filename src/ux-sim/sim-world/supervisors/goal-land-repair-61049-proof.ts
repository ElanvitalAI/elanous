import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldScenarios as original } from './case-repair-e2e0b050-4762-1-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61049-PROOF',
  title: 'Queue evidence survives the newer dispatch path',
  async run(ctx) {
    const originalResult = await original[0]!.run(ctx);
    if (!originalResult.ok) return originalResult;
    const kinds = loadJobKinds();
    const at = Date.parse('2026-12-28T01:00:00Z');
    const store = fileDeskStore(join(ctx.universeRoot, 'main-requeue'));
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '4762', head: 'a'.repeat(40), merged: 'true' } }, at).job;
    const report = dispatchOnce(store, kinds, {
      nowMs: at, runnerHost: 'hq', alive: () => true, kill: () => {},
      room: () => [{ host: 'vm1', free: 1, tags: [] }], registryHosts: () => new Set(['vm1']),
      launch: (running) => {
        const { host: _host, runner: _runner, startedAt: _startedAt, ...queued } = store.read(running.key)!;
        store.write({ ...queued, status: 'queued', updatedAt: new Date(at).toISOString() });
        return 7;
      },
    });
    assert.equal(report.waiting?.find(row => row.key === job.key)?.why, 'queue changed during dispatch');
    ctx.recorder.event('queue-evidence', { reason: 'queue changed during dispatch' });
    return { ok: true };
  },
}];
