import { expect, test } from 'bun:test';
import { kitTriggerLockSimulationHandler as lock, kitSecretLeaseSimulationHandler as lease } from './kit-lock-lease-simulation-handler.js';
const base = { graphId: 'test', runId: 'test', nodeId: 'test', outputs: {} };
test('synthetic lock and lease reject invalid inputs and never echo secret data', async () => {
  expect(await lock({ ...base, input: { syntheticLock: { occupied: 'false' } } })).toMatchObject({ ok: false, outcome: 'error' });
  expect(await lease({ ...base, input: { syntheticLease: { ttlSeconds: 3601 } } })).toMatchObject({ ok: false, outcome: 'error' });
  expect(await lock({ ...base, input: { syntheticLock: { occupied: true } } })).toMatchObject({ result: { available: false, simulation: true }, evidence: { executed: false } });
  const r = await lease({ ...base, input: { syntheticLease: { ttlSeconds: 60, secret: 'DO-NOT-EMIT' } } });
  expect(JSON.stringify(r)).not.toContain('DO-NOT-EMIT');
});
