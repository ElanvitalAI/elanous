import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { repairs } from '../../../kit/host-readiness/normalize.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50756-REST-REMAINING-REST-REMAINING',
  title: 'Preserve host repairs and require a same-head landing receipt',
  async run(ctx) {
    // Synthetic receipts test the landing door; they are not evidence of a real PR or pregate.
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 50756, head, base: 'main', state: 'OPEN', draft: false, title: 'Host repair', author: 'fixture', files: ['src/kit/host-readiness/normalize.ts'] };
    for (const item of [
      { name: 'missing', receipt: null, action: 'wait', cls: 'no-receipt' },
      { name: 'red', receipt: { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['host.test.ts'], red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, action: 'refuse', cls: 'pregate-red' },
      { name: 'green', receipt: { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['host.test.ts'] }, action: 'land', cls: undefined },
    ] as const) {
      const deps: LandDeps = { now: () => new Date('2026-12-24T00:00:00Z'), stateRoot: join(ctx.universeRoot, item.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => item.receipt as Receipt | null, olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => { throw new Error('unexpected landing'); }, post: () => {}, record: () => {} };
      const result = await tickLand(deps);
      if (result.error || result.decisions[0]?.action !== item.action || result.decisions[0]?.cls !== item.cls)
        return { ok: false, diff: JSON.stringify({ case: item.name, result }) };
    }
    const host: HostFact = { host: 'fixture', roles: ['gate'], paid: true, paidApproved: true, preemptible: true, health: 'healthy', hq: false, source: 'ledger', state: 'active', priority: 0, ncpu: null, note: null, tags: ['billing:spot'] };
    const sweep = { host: host.host, kind: 'relay' as const, outcome: 'ready' as const, failed: [], passed: ['ssh', 'tailnet'], checks: [
      { id: 'data_disk' as const, ok: false, value: 'unmeasured', required: false },
      { id: 'root_scratch' as const, ok: false, value: 'unmeasured', required: false },
    ], why: 'synthetic', measuredAt: '2026-12-24T00:00:00Z' };
    // Invoke the real repair selector with the gap input supplied by the repair branch.
    const spotActions = repairs(host, sweep, false, []);
    const fixed = { ...host, preemptible: false, tags: ['billing:fixed'] };
    const fixedActions: string[] = repairs(fixed, sweep, false, ['data_disk']);
    ctx.recorder.event('host.repair.actions', { spotActions, fixedActions });
    if (!spotActions.includes('spot-kit') || !fixedActions.includes('data-disk'))
      return { ok: false, reason: 'Both host repair behaviors are required', diff: `Expected spot-kit for spot and data-disk for fixed; got ${JSON.stringify({ spotActions, fixedActions })}` };
    return { ok: true };
  },
}];
