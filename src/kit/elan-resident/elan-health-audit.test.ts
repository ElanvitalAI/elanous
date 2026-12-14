import { expect, test } from 'bun:test';
import type { ElanResult } from '../../loop-agent/v5/elan-life.js';
import type { WorkerOwnEvent } from '../../worker/contract.js';
import { loadWorkerFleetPolicy } from '../../worker/fleet.js';
import { createElanFleetDriver } from '../../worker/fleet-elan.js';

test('a crashed Elan has a collectable failed receipt', async () => {
  const done = Promise.withResolvers<ElanResult>();
  const events: WorkerOwnEvent[] = [];
  const driver = createElanFleetDriver(async () => ({
    id: 'audit-elan',
    done: done.promise,
    progress: () => ({ stage: 'running', weight: 'normal', steps: 0, ticks: 0 }),
    note: async () => {},
    stop: () => {},
  }));
  const policy = loadWorkerFleetPolicy();
  const elanPolicy = policy.drivers.elan!;
  const spawned = await driver.spawn({ goal: 'Audit the selected organ', owner: 'test' }, elanPolicy, event => events.push(event), policy);
  expect((await driver.collect(spawned.ref, elanPolicy, 'working')).result).toBeUndefined();

  done.reject(new Error('organ failed'));
  await done.promise.catch(() => undefined);

  expect(await driver.collect(spawned.ref, elanPolicy, 'failed')).toEqual({
    tail: 'audit-elan crashed: organ failed',
    result: { ok: false, summary: 'audit-elan crashed: organ failed' },
  });
  expect(events).toEqual([{ kind: 'result', ok: false, summary: 'audit-elan crashed: organ failed' }]);
});
