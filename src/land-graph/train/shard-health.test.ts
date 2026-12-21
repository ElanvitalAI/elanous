import { expect, test } from 'bun:test';
import { hostObservation } from '../../kit/host-liveness/observations.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { setOpsValue } from '../../kit/ops-values/live.js';
import { trainShardHealth, shardHealth } from './shard-health.js';
import { ledgerSignals } from './adapt.js';

test('capacity holds expire at the boundary and ignore unrelated or failed probes', () => {
  const now = Date.now();
  const limits = { after: 2, windowMin: 1 };
  const host = 'worker';
  const hold = hostObservation({ host, at: new Date(now).toISOString(), signal: 'train-shard', source: 'train:quarantine', ok: false });
  const probe = hostObservation({ host, at: new Date(now + 1).toISOString(), signal: 'probe', source: 'guardian:lease-probe', by: 'GUARDIAN', ok: false });
  expect(shardHealth([hold, probe, { ...probe, host: 'other', ok: true }], now + 1, limits).get(host)?.until).toBe(now + 60_000);
  expect(shardHealth([hold], now + 60_000, limits).size).toBe(0);
});

test('only host faults count against placement', () => {
  const row = { event: 'train.shard', host: 'worker', verdict: 'red' };
  expect(ledgerSignals([row, { ...row, infra: true }, { ...row, verdict: 'green', hostFault: false },
    { ...row, verdict: 'unmeasured', hostFault: false }], 5).hosts.worker).toEqual({ pass: 1, fail: 1 });
});

test('the ops ledger overrides the shipped failure threshold', async () => {
  const root = mkdtempSync('/tmp/train-shard-ops-');
  try {
    const write = await setOpsValue({ key: 'land-train-check.yaml#check.host_unmeasured_bench.after',
      value: '3', by: 'GUARDIAN', why: 'test threshold' }, { stateRoot: root });
    expect(write.ok).toBeTrue();
    const health = trainShardHealth(root, { after: 2, windowMin: 45 });
    health.fail('worker', 'tsc', 'timeout');
    health.fail('worker', 'ratchet', 'queued');
    expect(health.blocked().size).toBe(0);
    health.fail('worker', 'ratchet', 'queued');
    expect(health.blocked().has('worker')).toBeTrue();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
