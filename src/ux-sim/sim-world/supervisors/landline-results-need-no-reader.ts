// Partial evidence: a pregate lost to timeout is retried, but only within the desk's existing limit.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDLINE-RESULTS-NEED-NO-READER',
  title: 'Partial: a timed-out pregate is retried by the desk',
  async run(ctx) {
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => 0);
    const kinds = loadJobKinds();
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'TRAIN', params: { pr: '42', head: 'a'.repeat(40) } }, 0).job;
    const deps = { nowMs: 1000, runnerHost: 'hq', alive: () => false, kill: () => {}, launch: () => 9, room: () => [] };
    for (let attempt = 1; attempt <= 3; attempt++) {
      store.write({ ...store.read(job.key)!, status: 'lost', attempt, endedAt: new Date(500).toISOString(), result: { rc: null, why: 'past timeout 15m × 2' } });
      dispatchOnce(store, kinds, deps);
      assert.equal(store.read(job.key)!.status, attempt < 3 ? 'queued' : 'lost');
    }
    ctx.recorder.event('partial-timeout-retry', { attempts: 3 });
    return simWorldFailure('partial: current-head recheck and repair not implemented', 'partial: current-head recheck and repair not implemented');
  },
}];
