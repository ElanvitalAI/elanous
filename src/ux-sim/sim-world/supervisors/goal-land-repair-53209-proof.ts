import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as rest53209Scenarios } from './LAND-REPAIR-53209-REST-REMAINING.js';

const PR_NUMBER = 53209;
const OLD_HEAD = '1b3b6c3eebc2d78fb1ed6f447aa79e38fc931af9';
const REPAIRED_HEAD = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-53209-PROOF',
    title: 'PR #53209 keeps both behaviours, pins conflicts or pregate-red, and lands once on a green same-head receipt',
    async run(ctx) {
      const restScene = rest53209Scenarios.find(s => s.id === 'LAND-REPAIR-53209-REST-REMAINING');
      if (!restScene) {
        return simWorldFailure('missing LAND-REPAIR-53209-REST-REMAINING', 'PR #55581 scene must exist on main');
      }

      const subRoot = join(ctx.universeRoot, `land-repair-53209-${ctx.seed}`);
      mkdirSync(subRoot, { recursive: true });
      const world = new LandWorld(ctx.seed, {}, 1, 'live');
      try {
        // C1: #53209 merges origin/main keeping both behaviours (replays #55581 shipped scene).
        const restResult = await restScene.run({ ...ctx, universeRoot: subRoot });
        if (!restResult.ok) return restResult;

        const pr: PrInfo = {
          number: PR_NUMBER,
          head: REPAIRED_HEAD,
          base: 'main',
          draft: false,
          state: 'OPEN',
          title: 'HQ backup T2 gets its turn',
          author: 'fixture',
          files: ['scripts/hq-survival-backup.sh'],
        };

        let currentReceipt: Receipt | null = {
          dir: subRoot,
          rawDir: subRoot,
          head: REPAIRED_HEAD,
          host: 'fixture',
          focused: ['scripts/hq-backup-chain.test.ts'],
          focusedExit: 0,
          red: { failed: [{ name: 'merge-main', exit: 1 }] },
        };
        let olderHead: string | null = null;
        let landAttempts = 0;
        const getLandAttempts = (): number => landAttempts;

        const makeDeps = (stateDir: string): LandDeps => {
          mkdirSync(stateDir, { recursive: true });
          return {
            stateRoot: stateDir,
            now: () => new Date('2026-12-25T00:00:00Z'),
            mode: 'live',
            synthetic: true,
            slots: 1,
            listPrs: async () => [pr],
            prNow: async () => pr,
            receipt: () => currentReceipt,
            olderReceiptHead: () => olderHead,
            focused: () => ({ pass: 1, fail: 0 }),
            security: () => [],
            land: async () => {
              landAttempts++;
              return { rc: 0, text: 'merged' };
            },
            post: () => {},
            record: () => {},
          };
        };

        // E1a: Merge conflict on origin/main remains pinned (merge-conflict, 0 lands).
        const conflictTick = await tickLand(makeDeps(join(subRoot, 'tick-conflict')));
        const conflictDecision = conflictTick.decisions.find(d => d.pr === PR_NUMBER);
        if (conflictDecision?.cls !== 'merge-conflict' || getLandAttempts() !== 0) {
          return simWorldFailure(
            JSON.stringify({ conflictDecision, landAttempts: getLandAttempts() }),
            'E1: merge-main conflict on #53209 must be pinned as merge-conflict',
          );
        }

        // E1b: Red result on main's new definitions remains pinned (pregate-red, 0 lands).
        currentReceipt = {
          dir: subRoot,
          rawDir: subRoot,
          head: REPAIRED_HEAD,
          host: 'fixture',
          focused: ['scripts/hq-backup-chain.test.ts'],
          focusedExit: 0,
          red: { failed: [{ name: 'changed-tsc', exit: 1 }] },
        };
        const pregateRedTick = await tickLand(makeDeps(join(subRoot, 'tick-pregate-red')));
        const pregateRedDecision = pregateRedTick.decisions.find(d => d.pr === PR_NUMBER);
        if (pregateRedDecision?.cls !== 'pregate-red' || getLandAttempts() !== 0) {
          return simWorldFailure(
            JSON.stringify({ pregateRedDecision, landAttempts: getLandAttempts() }),
            'E1: red result on main definitions must be pinned as pregate-red',
          );
        }

        // E1c: Stale receipt from old head remains pinned (stale-head, 0 lands).
        currentReceipt = null;
        olderHead = OLD_HEAD;
        const staleTick = await tickLand(makeDeps(join(subRoot, 'tick-stale')));
        const staleDecision = staleTick.decisions.find(d => d.pr === PR_NUMBER);
        if (staleDecision?.cls !== 'stale-head' || getLandAttempts() !== 0) {
          return simWorldFailure(
            JSON.stringify({ staleDecision, landAttempts: getLandAttempts() }),
            'E1: stale receipt for old head must be pinned as stale-head',
          );
        }

        // C1 + U1: Repaired head with green same-head receipt is no longer refused for pregate-red and lands once.
        olderHead = null;
        currentReceipt = {
          dir: subRoot,
          rawDir: subRoot,
          head: REPAIRED_HEAD,
          host: 'fixture',
          focused: ['scripts/hq-backup-chain.test.ts'],
          focusedExit: 0,
        };
        const acceptedDir = join(subRoot, 'tick-accepted');
        const acceptedTick = await tickLand(makeDeps(acceptedDir));
        const acceptedDecision = acceptedTick.decisions.find(d => d.pr === PR_NUMBER);
        const landedRow = readLedger(acceptedDir).find(r => r.pr === PR_NUMBER && r.event === 'landed');
        if (
          acceptedDecision?.cls === 'pregate-red' ||
          acceptedDecision?.action !== 'land' ||
          landedRow?.event !== 'landed' ||
          landedRow.head !== REPAIRED_HEAD ||
          getLandAttempts() !== 1
        ) {
          return simWorldFailure(
            JSON.stringify({ acceptedDecision, landedRow, landAttempts: getLandAttempts() }),
            'C1/U1: repaired head with green same-head receipt must land once without pregate-red refusal',
          );
        }

        // U1 via LandWorld: confirm same-head receipt admission and no double-land across ticks.
        const worldPr = world.add({
          number: PR_NUMBER,
          head: REPAIRED_HEAD,
          receiptHead: OLD_HEAD,
          files: ['scripts/hq-survival-backup.sh'],
        });
        await world.tick();
        if (world.lastClass(PR_NUMBER) !== 'stale-head' || world.merges.size !== 0) {
          return simWorldFailure(JSON.stringify(world.ledger()), 'LandWorld must refuse stale-head before same-head receipt');
        }
        worldPr.receiptHead = REPAIRED_HEAD;
        await world.tick();
        await world.tick();
        if (world.merges.get(PR_NUMBER) !== 1 || world.violations.length > 0) {
          return simWorldFailure(
            JSON.stringify({ merges: world.merges.get(PR_NUMBER), violations: world.violations }),
            'LandWorld must land #53209 exactly once on green same-head receipt',
          );
        }

        ctx.recorder.event('land.repair.53209.proof', {
          pr: PR_NUMBER,
          repairedHead: REPAIRED_HEAD,
          conflict: conflictDecision.cls,
          pregateRed: pregateRedDecision.cls,
          stale: staleDecision.cls,
          acceptedAction: acceptedDecision.action,
          landedHead: landedRow.head,
          worldMerges: world.merges.get(PR_NUMBER),
        });

        return { ok: true };
      } finally {
        world.dispose();
        if (existsSync(subRoot)) {
          rmSync(subRoot, { recursive: true, force: true });
        }
      }
    },
  },
];
