// GOAL-LAND-REPAIR-56996-PROOF — PR #56996 merges origin/main, ships product repair in scripts/dr/hq-golden-bake.sh
// alongside GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF, and clears the landing train's proof-only gate without editing the PR body.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { LandWorld } from '../../land-graph-world.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const WORLDS = resolve(import.meta.dir, '../../worlds');
const PR = 56996;
const OLD_HEAD = '5600cda313945f8db96f908a3331c4722efb59bd';
const REPAIRED_HEAD = '56996deadbeef'.padEnd(40, 'a');
const CELL = 'FU-GOLDEN-BAKE-READS-THE-MACHINE';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56996-PROOF',
    title: 'PR #56996 merges origin/main, resolves GU once in hq-golden-bake.sh, keeps GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF green, and clears proofOnly',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const baseFacts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'GUARDIAN' }],
      };
      const oldProofOnlyFiles = [
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF.ts', removed: '4' },
        { path: 'src/ux-sim/worlds/expect/supervisors/GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF.json', removed: '1' },
      ];
      const repairedFiles = [
        ...oldProofOnlyFiles,
        { path: 'scripts/dr/hq-golden-bake.sh', removed: '3' },
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56996-PROOF.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-56996-PROOF.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-56996-PROOF.yaml', removed: '0' },
      ];

      // C1: old proof-only file set is refused; adding scripts/dr/hq-golden-bake.sh clears proofOnly without PR body edit.
      const refused = proofOnly(oldProofOnlyFiles, baseFacts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'old proof-only file set must be refused by proofOnly');
      }
      const cleared = proofOnly(repairedFiles, baseFacts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'repaired PR #56996 with scripts/dr/hq-golden-bake.sh must pass proofOnly without body edit');
      }

      // E1: GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF passes on the merged head with no host eln inheritance.
      const proofRun = await runSimWorldPackInProcess({
        world: 'supervisors',
        seed: ctx.seed,
        engine: 'legacy',
        only: 'GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF',
        runDir: join(ctx.universeRoot, 'revive-proof'),
        packRoot: WORLDS,
        expectFile: join(WORLDS, 'sim-world-expect.json'),
        expectBaseFile: null,
      });
      if (proofRun.rows.length !== 1 || proofRun.rows[0]?.verdict !== 'pass') {
        return simWorldFailure(JSON.stringify(proofRun.rows), 'supervisors/GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF must pass on merged head');
      }

      // U1: landOwned refuses old proof-only head and lands repaired head once; LandWorld requires green same-head receipt.
      let landCalls = 0;
      const events: Record<string, unknown>[] = [];
      const oldLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => proofOnly(oldProofOnlyFiles, baseFacts),
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: OLD_HEAD } as never,
        { checks: 'fast', head: OLD_HEAD } as never,
      );
      const newLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => proofOnly(repairedFiles, baseFacts),
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: REPAIRED_HEAD } as never,
        { checks: 'fast', head: REPAIRED_HEAD } as never,
      );
      if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old proof-only PR and land repaired PR once');
      }

      const world = new LandWorld(ctx.seed);
      try {
        const pr = world.add({
          number: PR,
          head: REPAIRED_HEAD,
          receiptHead: OLD_HEAD,
          files: repairedFiles.map((f) => f.path),
        });
        await world.tick();
        if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) {
          return simWorldFailure(JSON.stringify(world.ledger()), 'stale receipt head must be refused');
        }
        pr.receiptHead = pr.head;
        await world.tick();
        await world.tick();
        if (world.merges.get(pr.number) !== 1 || world.violations.length) {
          return simWorldFailure(JSON.stringify(world.ledger()), 'same-head green receipt must land once with zero violations');
        }
      } finally {
        world.dispose();
      }

      ctx.recorder.event('land-repair-56996', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
        proofVerdict: proofRun.rows[0]?.verdict,
      });
      return { ok: true, summary: 'PR #56996 ships hq-golden-bake.sh repair, keeps GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF green, and clears proofOnly' };
    },
  },
];
