import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { refuseProductionLedgerWriteInTest } from '../../../harness/ledger-write-guard.js';
import { findSameHeadPregateReceipt, pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as tickScene } from './ONE-MOMENT-FROM-THE-TICK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The receipts and PR below are isolated fixtures, not evidence that the live PR has passed pregate.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53780-PROOF',
  title: 'A repaired tick and a matching green receipt reach the land tick',
  async run(ctx) {
    const scene = await tickScene[0]!.run(ctx);
    if (!scene.ok) return scene;
    const isolated = refuseProductionLedgerWriteInTest(ctx.universeRoot, 'resource-ledger')
      ? mkdtempSync('/tmp/land-repair-53780-') : null;
    const root = isolated ?? ctx.universeRoot;
    try {
    const org = join(root, 'land-repair-org.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const head = '53780abcdef0123456789abcdef0123456789abc';
    const oldHead = '53780abcdef0123456789abcdef0123456789abd'; // same short prefix
    const pr: PrInfo = { number: 53780, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair guardian tick', author: 'TC', files: ['src/ux-sim/sim-world/supervisors/ONE-MOMENT-FROM-THE-TICK.ts'] };
    const dir = join(pregateLaneDir('PREGATE-GREEN', root), `53780-${head.slice(0, 12)}-fixture`);
    const mark = { pr: 53780, head, host: 'fixture', status: 'LIGHT_PASS_NOT_FULL_GATE' };
    writePregateReceipt(dir, { ...mark, focused: ['src/ux-sim/sim-world/supervisors/one-moment-tick-entry.test.ts'], steps: [{ name: 'focused', exit: 0 }] }, mark);
    const green = findSameHeadPregateReceipt(root, 53780, head);
    if (!green || findSameHeadPregateReceipt(root, 53780, oldHead))
      return simWorldFailure('The fixture receipt did not bind the full repaired head.');
    const red: Receipt = { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } };
    const conflict: Receipt = { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } };
    const stale: Receipt = { ...green, head: oldHead };
    const observed: string[] = [];
    const landed: string[] = [];
    for (const [stage, receipt] of [['red', red], ['conflict', conflict], ['stale', stale], ['green', green]] as const) {
      const result = await tickLand({
        now: () => new Date('2026-12-23T21:00:00Z'), stateRoot: join(root, `land-${stage}`), mode: 'live', slots: 1, org: { path: org },
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async (candidate, measured) => { landed.push(`${candidate.head}:${measured.head}`); return { rc: 0, text: 'fixture landed' }; },
        post: () => {}, record: () => {},
      });
      const decision = result.decisions[0];
      observed.push(result.error ?? decision?.cls ?? decision?.action ?? 'no decision');
    }
    ctx.recorder.event('land.repair.53780', { observed, landed });
    const expected = ['pregate-red', 'merge-conflict', 'no-receipt', 'land'];
    return JSON.stringify(observed) === JSON.stringify(expected) && JSON.stringify(landed) === JSON.stringify([`${head}:${head}`])
      ? { ok: true } : simWorldFailure(`Expected ${JSON.stringify(expected)} and one matching land; observed ${JSON.stringify({ observed, landed })}`);
    } finally { if (isolated) rmSync(isolated, { recursive: true, force: true }); }
  },
}];
