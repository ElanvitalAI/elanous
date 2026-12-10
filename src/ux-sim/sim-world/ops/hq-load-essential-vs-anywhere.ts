import { liveHqLoadPolicy } from '../../../hq/load-policy.js';
import { recordHqLoad, type HqLoadReceipt } from '../../../hq/load-receipt.js';
import { eligibility, ROUTE_PURPOSES, PURPOSE_ROLE } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-LOAD-ESSENTIAL-VS-ANYWHERE',
  title: 'HQ placement and a 24-hour load and census receipt',
  async run(ctx) {
    const policy = liveHqLoadPolicy();
    if (!policy) return { ok: false, diff: 'HQ load policy is missing' };
    const worker: HostFact = {
      host: 'synthetic-worker', hq: false, roles: Object.values(PURPOSE_ROLE), health: 'healthy',
      priority: 1, ncpu: 4, paid: false, paidApproved: false, note: null, source: 'ledger',
    };
    const host = 'synthetic-authority';
    for (const purpose of ROUTE_PURPOSES) {
      if (!policy.anywhere.includes(purpose) || eligibility({ ...worker, host, hq: true }, purpose, null).ok ||
          !eligibility(worker, purpose, null).ok) {
        return { ok: false, diff: `Incorrect HQ or worker eligibility for ${purpose}` };
      }
    }

    const start = Date.UTC(2026, 0, 1);
    const coordinatorViews = [
      'eln hq arbiter',
      'bun src/els/holder-main.ts --state-root /var/lib/elanous --pane p1 --title COS -- bun bin/elanous.mjs loop view steward-mail',
      'bun bin/elanous.mjs loop view steward-mail --state-root /var/lib/elanous',
      'bun src/els/holder-main.ts --state-root /var/lib/elanous --pane p2 --title DSP -- bun bin/elanous.mjs loop view dsp',
      'bun bin/elanous.mjs loop view dsp --state-root /var/lib/elanous',
    ].join('\n');
    const sample = { host, at: start, load1: 4, ncpu: 4, processTable: coordinatorViews };
    let receipt: HqLoadReceipt | undefined;
    const minute = 60_000;
    const day = 24 * 60 * minute;
    for (let elapsed = 0; elapsed <= day; elapsed += minute) {
      receipt = recordHqLoad(policy, { ...sample, at: start + elapsed }, receipt);
      if (elapsed < day && receipt.done) return { ok: false, diff: 'Receipt cleared before 24 hours' };
    }
    if (!receipt?.done || receipt.ratio !== 1 || receipt.anywhereProcesses !== 0) {
      return { ok: false, diff: 'Healthy 24-hour window did not clear' };
    }
    ctx.recorder.event('hq.load.receipt', { ...receipt });
    const next = { ...sample, at: receipt.at + minute };
    for (const broken of [
      { ...next, processTable: null },
      { ...next, processTable: 'bun test src/hq/load-receipt.ts' },
      { ...next, processTable: 'tsc --noEmit' },
      { ...next, load1: 4.001 },
      { ...next, at: receipt.at + policy.maxGapMs + 1 },
      { ...next, host: worker.host },
    ]) {
      const rejected = recordHqLoad(policy, broken, receipt);
      if (rejected.done) return { ok: false, diff: 'Invalid sample retained a green receipt' };
    }
    return { ok: true };
  },
}];
