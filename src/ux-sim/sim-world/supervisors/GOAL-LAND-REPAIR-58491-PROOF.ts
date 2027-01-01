// Synthetic receipts exercise admission; they do not prove that a live pregate ran.
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { exerciseGetRetCodeAgain } from '../desktop/prl-transient-getretcode-again.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58491-PROOF',
  title: 'PR 58491 retry repair and same-head landing admission',
  async run(ctx) {
    // This invokes the shipped guest path with only the Parallels responses faked.
    const retry = exerciseGetRetCodeAgain();
    const oldHead = 'a'.repeat(40);
    const repairedHead = 'b'.repeat(40);
    const pr: PrInfo = { number: 58491, head: repairedHead, base: 'main', state: 'OPEN', draft: false,
      title: 'Repair Parallels retry', author: 'fixture', files: ['src/land-graph/win-scenario-prlctl-transport.ts'] };
    let receiptHead = oldHead;
    let failed: string | null = null;
    const reads: Array<[number, string]> = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-31T00:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, head): Receipt | null => {
        reads.push([number, head]);
        return number === pr.number && head === receiptHead ? {
          head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['retry.test.ts'],
          ...(failed ? { red: { failed: [{ name: failed, exit: 1 }] } } : {}),
        } : null;
      },
      olderReceiptHead: (number, head) => number === pr.number && head !== receiptHead ? receiptHead : null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Shadow tick must not merge'); }, post: () => {}, record: () => {},
    };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = repairedHead;
    failed = 'changed-tsc';
    const red = (await tickLand(deps)).decisions[0];
    failed = 'merge-main';
    const conflict = (await tickLand(deps)).decisions[0];
    failed = null;
    const green = (await tickLand(deps)).decisions[0];
    const actual = [stale?.cls, red?.cls, conflict?.cls, green?.action, green?.head];
    const readSameHead = reads.some(([number, head]) => number === 58491 && head === repairedHead);
    ctx.recorder.event('land.repair.58491', { retry, actual, readSameHead });
    return JSON.stringify(actual) === JSON.stringify(['stale-head', 'pregate-red', 'merge-conflict', 'land', repairedHead]) && readSameHead
      ? { ok: true }
      : { ok: false, reason: 'Landing admission changed', diff: JSON.stringify({ actual, readSameHead }) };
  },
}];
