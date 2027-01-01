import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57058-PROOF',
  title: 'PR #57058 repaired head refuses red or conflict and lands only on a green same-head receipt',
  async run(ctx) {
    const workDir = mkdtempSync(join(ctx.universeRoot, 'land-repair-57058-'));
    try {
      const oldHead = 'a'.repeat(40);
      const repairedHead = 'b'.repeat(40);
      const files = ['src/ux-sim/sim-world/browser/promise-kept-browser-recipe-r2-model-zero-replay.ts'];
      const basePr = (head: string): PrInfo => ({
        number: 57058,
        head,
        title: 'fleet: PROMISE-KEPT-BROWSER-RECIPE-R2-MODEL-ZERO-REPLAY',
        author: 'fixture',
        state: 'OPEN',
        base: 'main',
        draft: false,
        files,
      });
      const greenReceipt: Receipt = {
        head: repairedHead,
        dir: workDir,
        rawDir: workDir,
        host: 'fixture',
        focused: files,
        focusedExit: 0,
      };

      const runStep = async (
        name: string,
        pr: PrInfo,
        receipt: Receipt | null,
        olderHead: string | null = null,
      ) => {
        const stateRoot = join(workDir, `land-${name}`);
        mkdirSync(stateRoot, { recursive: true });
        const reads: Array<[number, string]> = [];
        const deps: LandDeps = {
          now: () => new Date('2026-12-31T00:00:00Z'),
          stateRoot,
          mode: 'live',
          dry: true,
          slots: 1,
          listPrs: async () => [pr],
          prNow: async () => pr,
          receipt: (number, wanted) => {
            reads.push([number, wanted]);
            return receipt && number === pr.number && wanted === receipt.head ? receipt : null;
          },
          olderReceiptHead: () => olderHead,
          focused: () => ({ pass: 1, fail: 0 }),
          security: () => [],
          land: async () => { throw new Error('expected a dry tick, observed a land call'); },
          post: () => {},
          record: () => {},
        };
        const result = await tickLand(deps);
        const decision = result.decisions.find(d => d.pr === pr.number && d.head === pr.head);
        return { result, decision, reads };
      };

      // C1: the sealed changed-tsc receipt on the old head is refused.
      const sealedRed = await runStep(
        'sealed-red',
        basePr(oldHead),
        { ...greenReceipt, head: oldHead, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } },
      );
      // E1: a merged head that conflicts with main is pinned and refused.
      const conflict = await runStep(
        'conflict',
        basePr(repairedHead),
        { ...greenReceipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } },
      );
      // E1: a merged head that is red on main's new definitions is refused.
      const redOnMain = await runStep(
        'red-on-main',
        basePr(repairedHead),
        { ...greenReceipt, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } },
      );
      // U1: a land tick reads the repaired head and its green receipt on the exact same head.
      const repaired = await runStep('repaired-green', basePr(repairedHead), greenReceipt);

      const checks = {
        sealedRed: sealedRed.decision?.action === 'refuse' && sealedRed.decision?.cls === 'pregate-red',
        conflict: conflict.decision?.action === 'refuse' && conflict.decision?.cls === 'merge-conflict',
        redOnMain: redOnMain.decision?.action === 'refuse' && redOnMain.decision?.cls === 'pregate-red',
        repairedReadSameHead: repaired.reads.some(([number, head]) => number === 57058 && head === repairedHead),
        repairedLand: !repaired.result.error && repaired.decision?.action === 'land' && repaired.decision?.cls === undefined,
      };
      ctx.recorder.event('land.repair.57058', { oldHead, repairedHead, checks });
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key);
      return failed.length === 0
        ? { ok: true }
        : simWorldFailure(
            `failed checks: ${failed.join(', ')}; decisions=${JSON.stringify({ sealedRed: sealedRed.decision, conflict: conflict.decision, redOnMain: redOnMain.decision, repaired: repaired.decision })}`,
            `LAND-REPAIR-57058 proof failed: ${failed.join(', ')}`,
          );
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  },
}];
