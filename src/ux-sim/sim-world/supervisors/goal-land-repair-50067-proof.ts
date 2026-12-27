import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as restRemaining } from './LAND-REPAIR-50067-REST-REMAINING.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-50067-PROOF',
    title: 'LAND-REPAIR-50067 proof: repaired pregate head lands, red or conflicting head refuses, and duplicate registration clears',
    async run(ctx) {
      const workDir = mkdtempSync(join(ctx.universeRoot, 'land-repair-50067-'));
      try {
        // Verify #55560's shipped duplicate-registration repair check inside an isolated root.
        const restRoot = join(workDir, 'rest-remaining');
        mkdirSync(restRoot, { recursive: true });
        const restResult = await restRemaining[0]!.run({ ...ctx, universeRoot: restRoot });
        if (!restResult.ok) {
          return simWorldFailure(restResult.diff ?? 'rest-remaining failed', 'LAND-REPAIR-50067-REST-REMAINING failed');
        }

        const oldHead = 'a'.repeat(40);
        const repairedHead = 'b'.repeat(40);
        const files = ['src/ux-sim/sim-world/supervisors/LAND-REPAIR-50067-REST-REMAINING.ts'];
        const basePr = (head: string): PrInfo => ({
          number: 50067,
          head,
          title: 'Repair pregate RED on PR #50067',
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

        // C1 (red): sealed pregate failure on #50067's old head refuses with pregate-red.
        const sealedRed = await runStep(
          'sealed-red',
          basePr(oldHead),
          { ...greenReceipt, head: oldHead, red: { failed: [{ name: 'rules', exit: 1 }] } },
        );
        // E1 (conflict): merged head of #50067 conflicts on main's new definitions -> merge-conflict (pinned/refused).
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
        // C1 + U1 + E1 recovery: in the same process after failures, a land tick reads #50067's repaired head with a green same-head receipt -> land.
        const repaired = await runStep('repaired-green', basePr(repairedHead), greenReceipt);

        const checks = {
          restRemainingOk: restResult.ok,
          sealedRed: sealedRed.decision?.action === 'refuse' && sealedRed.decision?.cls === 'pregate-red',
          conflict: conflict.decision?.action === 'refuse' && conflict.decision?.cls === 'merge-conflict',
          redOnMain: redOnMain.decision?.action === 'refuse' && redOnMain.decision?.cls === 'pregate-red',
          stale: stale.decision?.action === 'refuse' && stale.decision?.cls === 'stale-head',
          repairedReadSameHead: repaired.reads.some(([n, h]) => n === 50067 && h === repairedHead),
          repairedLand: !repaired.result.error && repaired.decision?.action === 'land' && repaired.decision?.cls === undefined,
        };
        ctx.recorder.event('land.repair.50067', checks);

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
              `LAND-REPAIR-50067 proof failed: ${failed.join(', ')}`,
            );
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
];
