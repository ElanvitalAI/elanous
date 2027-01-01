import { strict as assert } from 'node:assert';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { liveFlowPorts } from '../../../land-graph/goal-flow/live.js';
import { issueSupplyReceipt, loadSupplyContracts, readSupplyLedger, requisitionFromGoalContract, supplyLedgerPath } from '../../../kit/supply-requisition/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'EVERY-LAUNCH-HAS-A-SUPPLY-RECEIPT',
  title: 'Fleet and goal-flow put supply receipts on their launch records',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'supply-scene');
    mkdirSync(root, { recursive: true });
    const old = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    const store = new WorkerRegistryStore(join(root, 'workers.sqlite'));
    const started: string[] = [];
    const driver: FleetDriver = {
      id: 'child-harness',
      async spawn(input, _policy, emit) {
        const id = `capsule:scene-${started.length + 1}`;
        // Check issuance before the body starts, not after the launch record exists.
        if (input.params?.supplyReceiptId && !input.params?.sceneSupplied) {
          assert.ok(readSupplyLedger(supplyLedgerPath(root)).some(row => row.receiptId === input.params?.supplyReceiptId));
        }
        started.push(id);
        emit({ kind: 'result', ok: true, summary: 'done' });
        return { ref: id, registryId: id, adopt: false };
      },
      async collect() { return {}; }, async stop() { return 'stopped'; },
    };
    try {
      const fleet = createWorkerFleet({ store, drivers: [driver] });
      const host = { hostname: 'scene', totalRamMb: 65536, freeRamMb: 32768, cpus: 8, load1: 0 };
      const batch = { kind: 'child-harness' as const, fleet, host, policy: loadFleetBatchPolicy(), sleep: async () => {} };
      const first = await runFleetBatch({ ...batch, goals: [{ id: 'plain', goal: 'Do ordinary work' }] });
      assert.equal(first.envelopes[0]?.state, 'done');
      const ports = liveFlowPorts(root, resolve(import.meta.dir, '../../../..'), { goal: 'Do goal-flow work' }, 'scene', { fleet });
      assert.equal(await ports.wrap!.step('place'), null);
      const capabilities = (id: string) => JSON.parse(store.getWorker(id)!.capabilitiesJson!) as Record<string, unknown>;
      const plain = capabilities(started[0]!);
      const flow = capabilities(started[1]!);
      assert.ok(plain.supplyReceiptId);
      assert.ok(flow.supplyReceiptId);
      assert.notEqual(plain.supplyReceiptId, flow.supplyReceiptId);

      const contract: GoalContract = { contract: 'goal-contract@1', goal: 'own', core: [{ id: 'C1', claim: 'own', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/EVERY-LAUNCH-HAS-A-SUPPLY-RECEIPT', status: 'new' } }], edges: [] };
      const contracts = loadSupplyContracts();
      const issued = issueSupplyReceipt(requisitionFromGoalContract({ goalId: 'own', contract, requisitionId: 'req-own' }, contracts), contracts);
      assert.equal(issued.status, 'issued');
      const own = await runFleetBatch({ ...batch, goals: [{ id: 'own', goal: 'Use supplied receipt', contract }], params: { requisitionId: issued.receipt.requisitionId, supplyReceiptId: issued.receipt.receiptId, sceneSupplied: true } });
      assert.equal(own.envelopes[0]?.state, 'done');
      assert.equal(capabilities(started[2]!).supplyReceiptId, issued.receipt.receiptId);
      const wrong = await runFleetBatch({ ...batch, goals: [{ id: 'wrong', goal: 'Reject wrong receipt', contract }], params: { requisitionId: 'req-wrong', supplyReceiptId: 'rcpt_wrong' } });
      assert.equal(wrong.envelopes[0]?.state, 'refused');
      assert.equal(started.length, 3);

      renameSync(join(root, 'resource-ledger'), join(root, 'saved-ledger'));
      writeFileSync(join(root, 'resource-ledger'), 'not a directory');
      const outage = await runFleetBatch({ ...batch, goals: [{ id: 'outage', goal: 'Work through ledger outage' }] });
      assert.equal(outage.envelopes[0]?.state, 'done');
      const missing = capabilities(started[3]!);
      assert.equal(missing.supplyReceiptId, undefined);
      assert.ok(typeof missing.supplyReceiptMissing === 'string' && missing.supplyReceiptMissing.length > 0);
      ctx.recorder.event('supply.launches', { plain, flow, own: capabilities(started[2]!), missing, wrong: wrong.envelopes[0] });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    } finally {
      store.close();
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    }
  },
}];
