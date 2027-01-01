import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as readinessScenes } from './GOAL-FAIL-STRUCT-866B4F5A0378494DE1E4-1698-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52193-PROOF',
  title: 'Mirror cleanup survives the merge and landing requires a same-head green receipt',
  async run(ctx) {
    const readiness = await readinessScenes[0]!.run(ctx);
    if (!readiness.ok) return readiness;

    // Fixture heads and receipts exercise the real landing decision; they are not live pregate evidence.
    const oldHead = 'a'.repeat(40), newHead = 'b'.repeat(40);
    const pr: PrInfo = { number: 52193, head: newHead, base: 'main', state: 'OPEN', draft: false,
      title: 'Clean stale invalid Codex CLI mirrors', author: 'fixture', files: ['src/kit/host-readiness/normalize.ts'] };
    let receiptHead: string | null = null;
    let red = false;
    const deps: LandDeps = {
      now: () => new Date('2026-12-23T12:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, head) => number === 52193 && head === receiptHead ? {
        head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/kit/host-readiness/live.test.ts'],
        ...(red ? { red: { failed: [{ name: 'merge-main', exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: (number, head) => number === 52193 && receiptHead && head !== receiptHead ? receiptHead : null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); }, post: () => {}, record: () => {},
      decideBudgetSec: 180, orderPriority: /\bp0\b/u,
    };
    const missing = (await tickLand(deps)).decisions[0];
    receiptHead = oldHead;
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = newHead;
    red = true;
    const failed = (await tickLand(deps)).decisions[0];
    red = false;
    const ready = (await tickLand(deps)).decisions[0];
    const actual = [missing?.cls, stale?.cls, failed?.cls, ready?.action, ready?.head];
    ctx.recorder.event('land.repair.52193', { actual });
    return missing?.cls === 'no-receipt' && stale?.cls === 'stale-head' && failed?.cls === 'merge-conflict'
      && ready?.action === 'land' && ready.head === newHead
      ? { ok: true } : { ok: false, reason: 'Unexpected landing decision', diff: JSON.stringify(actual) };
  },
}];
