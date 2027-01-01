// Simulated receipts exercise admission; they are not evidence of a live PR receipt.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as backpressureScenes } from './harness-backpressure-remote-context.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52775-PROOF',
  title: 'Backpressure local-launch-context proof survives merge and landing requires a green same-head receipt',
  async run(ctx) {
    const testPath = 'src/harness/dispatch-backpressure.test.ts';
    const bpRoot = join(ctx.universeRoot, 'backpressure');
    mkdirSync(bpRoot, { recursive: true });
    const bp = await backpressureScenes[0]!.run({ ...ctx, universeRoot: bpRoot });
    if (!bp.ok) return bp;

    const head = 'c'.repeat(40), oldHead = 'a'.repeat(40);
    const pr: PrInfo = { number: 52775, head, title: 'test: prove backpressure uses local launch context', author: 'hand28',
      state: 'OPEN', base: 'main', draft: false, files: [testPath] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['harness-backpressure-remote-context.sim.test.ts'], focusedExit: 0 };
    const cases: { name: string; receipt: Receipt | null; older: string | null; action: string; cls?: string }[] = [
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', receipt: { ...green, red: { failed: [{ name: 'ratchet', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'green', receipt: green, older: null, action: 'land' },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = { stateRoot: join(ctx.universeRoot, row.name), now: () => new Date('2026-12-28T10:00:00Z'),
        mode: 'live', dry: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 52775 && row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(d => d.pr === 52775 && d.head === head);
      if (result.error || decision?.action !== row.action || decision?.cls !== row.cls || !reads.some(([n, h]) => n === 52775 && h === head)) {
        return simWorldFailure(JSON.stringify({ case: row.name, decision, error: result.error, reads }), 'landing admission mismatch');
      }
      ctx.recorder.event('land.repair.52775', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
