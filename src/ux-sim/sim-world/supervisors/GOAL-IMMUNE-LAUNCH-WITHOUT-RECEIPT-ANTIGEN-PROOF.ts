// Synthetic requests at the live fleet batch door; only process execution is replaced.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd)
// are n/a: this change decides admission before fleet.spawn and creates no process.
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { parseFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { WorkerFleet } from '../../../worker/fleet.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-IMMUNE-LAUNCH-WITHOUT-RECEIPT-ANTIGEN-PROOF';
export const simWorldScenarios: SimWorldScenario[] = [{
  id, title: 'Refuse supply without receipts and replace it with contract-issued supply',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const catalogue = parse(readFileSync(resolve(repo, 'graphs/policies/immune.yaml'), 'utf8'));
    const antigen = catalogue.antigens.find((row: { id: string }) => row.id === 'supply.launch-without-receipt');
    if (antigen?.first_aid?.action !== 'issue-from-goal-contract') return { ok: false, diff: 'Missing supply antigen or replacement action' };
    const policy = parseFleetBatchPolicy(readFileSync(resolve(repo, 'graphs/policies/worker-fleet.yaml'), 'utf8')).policy!;
    const launches: Array<Record<string, unknown> | undefined> = [];
    const fleet: Pick<WorkerFleet, 'spawn' | 'collect' | 'stop'> = {
      async spawn(req) {
        launches.push(req.params);
        return { ok: true, workerId: 'synthetic-worker', driver: 'child-harness', selection: null };
      },
      async collect(workerId) {
        return { workerId, driver: 'child-harness', state: 'done', final: true,
          result: { ok: true, summary: 'completed' }, tail: null, cleanup: null };
      },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const requisitionId = `req-proof-${ctx.seed}`;
    const common = { kind: 'child-harness' as const, fleet: fleet as WorkerFleet,
      host: { hostname: hostname(), totalRamMb: 65536, freeRamMb: 32768, cpus: 8, load1: 0 },
      policy, sleep: async () => {} };
    // Neither a requisition ID nor an asserted receipt ID proves issuance.
    for (const supplyReceiptId of [undefined, 'unissued-receipt']) {
      const refused = await runFleetBatch({ ...common,
        goals: [{ id, goal: 'Launch without an issued receipt' }],
        params: { requisitionId, supplyReceiptId },
      });
      if (launches.length || refused.envelopes[0]?.state !== 'refused' ||
          !refused.envelopes[0]?.summary.includes('supply.launch-without-receipt')) {
        return { ok: false, diff: `Unreceipted launch escaped: ${JSON.stringify(refused.envelopes)}` };
      }
    }
    const contract: GoalContract = { contract: 'goal-contract@1', goal: id,
      sim: { device: 'supervisors', status: 'new' },
      core: [{ id: 'C1', claim: 'receipt required', security4: 'none',
        proof: { kind: 'sim', ref: `supervisors/${id}`, status: 'new' } }], edges: [] };
    const replacement = await runFleetBatch({ ...common,
      goals: [{ id, goal: 'Issue replacement supply from the goal contract', contract }],
      params: { requisitionId, requireSupplyRequisition: true },
    });
    const receipt = launches[0];
    ctx.recorder.event('supply.launch-receipt-proof', { refused: 2, replacement: replacement.envelopes, launches });
    return launches.length === 1 && replacement.envelopes[0]?.state === 'done' &&
      receipt?.requisitionId === requisitionId && receipt?.supplyReceiptId === `rcpt_${requisitionId}`
      ? { ok: true } : { ok: false, diff: `Expected one receipted replacement: ${JSON.stringify({ launches, replacement })}` };
  },
}];
