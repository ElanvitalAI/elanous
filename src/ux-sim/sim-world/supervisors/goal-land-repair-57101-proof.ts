import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 57101;
const OLD_HEAD = '33004915c0f643fb07a81b1f94b3c638e88ee4a2';
const REPAIRED_HEAD = '57101deadbeef'.padEnd(40, 'b');
const CELL = 'SCENE-WRITE-GRID-CAPTAIN-LEASES-CHUNKS';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-57101-PROOF',
    title: 'PR #57101 repairs src/kit/grid/captain-live.ts, keeps GRID-CAPTAIN-LEASES-CHUNKS, and clears proofOnly',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const facts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: GRID-CAPTAIN-LEASES-CHUNKS\n(${CELL})`,
        names: ['GRID-CAPTAIN-LEASES-CHUNKS', CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
      };
      const oldPrFiles = [
        { path: 'src/ux-sim/sim-world/supervisors/grid-captain-leases-chunks.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/grid-captain-leases-chunks.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/grid-captain-leases-chunks.yaml', removed: '0' },
      ];
      const repairedPrFiles = [
        ...oldPrFiles,
        { path: 'src/kit/grid/captain-live.ts', removed: '2' },
        { path: 'src/kit/grid/captain-live.test.ts', removed: '0' },
        { path: 'src/ux-sim/sim-world/supervisors/goal-land-repair-57101-proof.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/goal-land-repair-57101-proof.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/goal-land-repair-57101-proof.yaml', removed: '0' },
      ];

      // C1: Old tests-only PR #57101 file set is refused; repaired file set with src/kit/grid/captain-live.ts passes without changing the PR body.
      const refused = proofOnly(oldPrFiles, facts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'PR #57101 without product repair must be refused by proofOnly');
      }
      const cleared = proofOnly(repairedPrFiles, facts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'PR #57101 with src/kit/grid/captain-live.ts product repair must pass proofOnly');
      }

      // U1: A land tick refuses the old head for proof-only and lands the repaired head once on a green same-head receipt.
      let landCalls = 0;
      const oldLand = await landOwned(
        {
          ledger: () => {},
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => refused,
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: OLD_HEAD } as never,
        { checks: 'fast', head: OLD_HEAD } as never,
      );
      const newLand = await landOwned(
        {
          ledger: () => {},
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => cleared,
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: REPAIRED_HEAD } as never,
        { checks: 'fast', head: REPAIRED_HEAD } as never,
      );
      if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old proof-only head and land repaired head once');
      }

      ctx.recorder.event('land-repair-57101', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
      });
      return { ok: true };
    },
  },
];
