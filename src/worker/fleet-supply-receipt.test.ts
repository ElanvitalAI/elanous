import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { readSupplyLedger, supplyLedgerPath } from '../kit/supply-requisition/index.js';
import { createWorkerFleet, type FleetDriver } from './fleet.js';

test('fleet records the receipt before starting a body and records an outage without stopping it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-supply-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  const store = new WorkerRegistryStore(join(root, 'registry.sqlite'));
  let calls = 0;
  let observed: unknown;
  const driver: FleetDriver = {
    id: 'ta',
    async spawn(input) {
      calls++; observed = input.params;
      if (calls === 1) {
        if (typeof input.params?.supplyReceiptId !== 'string') throw new Error('First spawn must have a receipt ID');
      if (calls === 1) expect(readSupplyLedger(supplyLedgerPath(root))[0]?.receiptId).toBe(input.params?.supplyReceiptId);
      }
      return { ref: String(calls), registryId: `ta:${calls}`, adopt: false };
    },
    async collect() { return {}; }, async stop() { return 'stopped'; },
  };
  try {
    const fleet = createWorkerFleet({ store, drivers: [driver] });
    expect((await fleet.spawn({ target: 'ta', owner: 'test', goal: 'work' })).ok).toBe(true);
    const capabilities = JSON.parse(store.getWorker('ta:1')!.capabilitiesJson!) as Record<string, unknown>;
    if (typeof capabilities.supplyReceiptId !== 'string') throw new Error('Worker must have a receipt ID');
    expect(capabilities.supplyReceiptId).toBeTruthy();
    expect((observed as Record<string, unknown>).supplyReceiptId).toBe(capabilities.supplyReceiptId);
    expect(readSupplyLedger(supplyLedgerPath(root))[0]?.receiptId).toBe(capabilities.supplyReceiptId);
    rmSync(join(root, 'resource-ledger'), { recursive: true });
    writeFileSync(join(root, 'resource-ledger'), 'not a directory');
    expect((await fleet.spawn({ target: 'ta', owner: 'test', goal: 'more work' })).ok).toBe(true);
    expect((JSON.parse(store.getWorker('ta:2')!.capabilitiesJson!) as Record<string, unknown>).supplyReceiptMissing).toBeTruthy();
  } finally {
    store.close();
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
