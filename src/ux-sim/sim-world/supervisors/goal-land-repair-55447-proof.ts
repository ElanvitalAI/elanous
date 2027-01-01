import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-55447-PROOF',
    title: 'LAND-REPAIR-55447 proof: repaired pregate head lands, red or conflicting head refuses, and the repaired head lands with a same-head receipt',
    async run(ctx) {
      const workDir = mkdtempSync(join(ctx.universeRoot, 'land-repair-55447-'));
      try {
        const oldHead = 'a'.repeat(40);
        const repairedHead = 'b'.repeat(40);
        const files = ['src/kit/failure-inbox/index.ts', 'src/kit/failure-inbox/close-evidence.ts'];
        const basePr = (head: string): PrInfo => ({
          number: 55447,
          head,
          title: 'Repair pregate changed-tsc on PR #55447',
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
            now: () => new Date('2026-12-25T00:00:00Z'),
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
            land: async () => {
              throw new Error('expected a dry tick, observed a land call');
            },
            post: () => {},
            record: () => {},
          };
          const result = await tickLand(deps);
          const decision = result.decisions.find(d => d.pr === pr.number && d.head === pr.head);
          return { result, decision, reads };
        };

        // C1 (red): sealed pregate failure on #55447's old head refuses with pregate-red.
        const sealedRed = await runStep(
          'sealed-red',
          basePr(oldHead),
          { ...greenReceipt, head: oldHead, red: { failed: [{ name: 'rules', exit: 1 }] } },
        );
        // E1 (conflict): merged head of #55447 conflicts on main's new definitions -> merge-conflict (pinned/refused).
        const conflict = await runStep(
          'conflict',
          basePr(repairedHead),
          { ...greenReceipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } },
        );
        // E1 (red on main): merged head turns red on main's new definitions -> pregate-red (pinned/refused).
        const redOnMain = await runStep(
          'red-on-main',
          basePr(repairedHead),
          { ...greenReceipt, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } },
        );
        // Stale head: only older receipt exists -> stale-head.
        const stale = await runStep('stale', basePr(repairedHead), null, oldHead);
        // C1 + U1 + E1 recovery: in the same process after failures, a land tick reads #55447's repaired head with a green same-head receipt -> land.
        const repaired = await runStep('repaired-green', basePr(repairedHead), greenReceipt);

        const checks = {
          sealedRed: sealedRed.decision?.action === 'refuse' && sealedRed.decision?.cls === 'pregate-red',
          conflict: conflict.decision?.action === 'refuse' && conflict.decision?.cls === 'merge-conflict',
          redOnMain: redOnMain.decision?.action === 'refuse' && redOnMain.decision?.cls === 'pregate-red',
          stale: stale.decision?.action === 'refuse' && stale.decision?.cls === 'stale-head',
          repairedReadSameHead: repaired.reads.some(([n, h]) => n === 55447 && h === repairedHead),
          repairedLand: !repaired.result.error && repaired.decision?.action === 'land' && repaired.decision?.cls === undefined,
        };
        ctx.recorder.event('land.repair.55447', checks);

        const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
        return failed.length === 0
          ? { ok: true }
          : simWorldFailure(
              `failed checks: ${failed.join(', ')}; decisions=${JSON.stringify({
                sealedRed: sealedRed.decision,
                conflict: conflict.decision,
                redOnMain: redOnMain.decision,
                stale: stale.decision,
                repaired: repaired.decision,
              })}`,
              `LAND-REPAIR-55447 proof failed: ${failed.join(', ')}`,
            );
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
];
