import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { liveStateRoot } from '../kit/stage-ledger/rail-live.js';
import { applyCanaryFact, harvestCanary, settleCanary, tidyCanaryDrafts, verifyCanary, type Ports } from './fleet-canary.js';

export function railCanaryNode(root: string, ports: Ports = {}): InProcessHandler {
  return async ({ nodeInput, input, outputs }) => {
    try {
      const { action, source } = nodeInput as { action: string; source: string };
      if (action === 'harvest') {
        const receipt = (input as { receipt: string }).receipt;
        const id = /rail-request=(rail-[a-z0-9-]+)\s*$/.exec(receipt)?.[1];
        if (!id) throw Error('Missing rail install receipt');
        const installSha = await harvestCanary(root, id, ports);
        tidyCanaryDrafts(root, ports); // the answer is in the ledger before anything old is cleaned up
        return { ok: true, outcome: 'ok', result: { installSha }, evidence: { request: id } };
      }
      const { installSha } = (outputs[source] as { result: { installSha: string } }).result;
      if (action === 'verify') {
        // FLEET-CANARY-ONE-PROBE: bulk-gate reads open (1 = bulk_open.required gating probes passed, or an OP decision row).
        const { passed, required, failures, observed, decided, open } = verifyCanary(root, installSha, ports);
        return { ok: true, outcome: open ? 'ok' : 'fail', result: { passed, required, open: open ? 1 : 0, decided, observed, installSha, failures } };
      }
      const open = action === 'open';
      if (!open && action !== 'hold') throw Error('Unknown canary action');
      const { fact, failures } = applyCanaryFact(root, installSha, open, ports);
      await settleCanary(root, installSha, ports);
      if (open) return { ok: true, outcome: 'ok', result: { installSha, fact } };
      const why = failures.map(r => `${r.goal} ${r.stage}/${r.reason} (${r.owner})`).join(', ') || 'Bulk placement decision';
      return { ok: true, outcome: 'ok', result: { installSha, fact, reported: 1, why, death: { kind: 'run-died', ref: installSha, text: why } } };
    } catch (error) {
      const why = String(error);
      return { ok: true, outcome: 'fail', result: { passed: 0, why, death: { kind: 'run-died', text: why } }, evidence: { why } };
    }
  };
}

export const liveRailCanaryNode: InProcessHandler = ctx => railCanaryNode(liveStateRoot())(ctx);
