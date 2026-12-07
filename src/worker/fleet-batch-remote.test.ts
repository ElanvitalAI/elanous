import { expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { loadFleetBatchPolicy, type BatchFleet } from './fleet-batch.js';
import { runRemoteFleetCapsule } from './fleet-batch-remote.js';

test('worker consumes the stop frame and waits for capsule cleanup before replying', async () => {
  const control = new PassThrough();
  const events: string[] = [];
  let stopped = false;
  const fleet: BatchFleet = {
    async spawn(input) {
      events.push('spawn');
      expect(input).toMatchObject({ goal: 'repair this PR', owner: 'cli', target: 'child-harness',
        params: { repairPr: 123, goalId: 'original-id', repo: process.cwd() } });
      expect(input.cellId).toBeUndefined();
      return { ok: true, driver: 'child-harness', workerId: 'remote-id', selection: null };
    },
    async collect(workerId) {
      if (!stopped) {
        control.write('"goal timeout: ');
        control.end('deadline"\n');
        return { workerId, state: 'working', final: false, result: null, cleanup: null, tail: null };
      }
      events.push('cleanup');
      return { workerId, state: 'failed', final: true, result: { ok: false, summary: 'stopped', outputPr: '#123' },
        cleanup: { removed: ['capsule'], salvaged: [], left: [] }, tail: null };
    },
    async stop(workerId, reason) {
      events.push(`stop:${workerId}:${reason}`);
      stopped = true;
      return { ok: true, detail: 'stopped' };
    },
  };
  const completion = await runRemoteFleetCapsule({
    target: 'child-harness', owner: 'cli', goal: 'repair this PR', cellId: 'hq-claim',
    params: { repairPr: 123, goalId: 'original-id', repo: '/caller-repo' },
  }, fleet, control, {
    host: { hostname: 'synthetic-worker', totalRamMb: 32768, freeRamMb: 32768, cpus: 8 },
    policy: { ...loadFleetBatchPolicy(), pollMs: 1 },
  });
  expect(events).toEqual(['spawn', 'stop:remote-id:goal timeout: deadline', 'cleanup']);
  expect(completion.result?.outputPr).toBe('#123');
  expect(completion.cleanup?.removed).toEqual(['capsule']);
  expect(control.listenerCount('data')).toBe(0);
});
