import { expect, test } from 'bun:test';
import { runFleetBatch, type RunFleetBatchInput } from './fleet-batch.js';
import { host, POLICY } from './fixtures/fleet-batch-policy.js';

test('local capsule reports elapsed time even without a body measurement', async () => {
  let time = 1000;
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn() { return { ok: true, workerId: 'w', driver: 'child-harness', selection: null }; },
    async collect(id) { time += 12000; return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: null }; },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  const r = await runFleetBatch({ goals: [{ goal: 'one' }], kind: 'child-harness', fleet, host: host(16), policy: POLICY, now: () => time });
  expect(r.envelopes[0]?.elapsedMs).toBe(12000);
  expect(r.envelopes[0]?.measurement).toBeUndefined();
});
