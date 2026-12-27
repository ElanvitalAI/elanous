// GOAL-LAND-REPAIR-56815-PROOF — PR #56815 merges origin/main, includes product repair in src/land-graph/land-graph.ts,
// keeps NOT-SEEN-PR-COUNTS-TWICE green on both engines, and clears the landing train's proof-only gate without editing the PR body.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { LandWorld } from '../../land-graph-world.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const WORLDS = resolve(import.meta.dir, '../../worlds');
const PR = 56815;
const OLD_HEAD = '93a8c89b5ac6f30594364e71d8125134d9546a15';
const REPAIRED_HEAD = '56815deadbeef'.padEnd(40, 'c');
const CELL = 'NOT-SEEN-PR-COUNTS-TWICE';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56815-PROOF',
    title: 'PR #56815 includes product change in land-graph.ts, keeps NOT-SEEN-PR-COUNTS-TWICE green, and clears proof-only',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const facts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
      };
      const oldFiles = [
        { path: 'src/ux-sim/sim-world/supervisors/not-seen-pr-counts-twice.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/not-seen-pr-counts-twice.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/not-seen-pr-counts-twice.yaml', removed: '0' },
      ];
      const repairedFiles = [
        ...oldFiles,
        { path: 'src/land-graph/land-graph.ts', removed: '7' },
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56815-PROOF.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-56815-PROOF.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-56815-PROOF.yaml', removed: '0' },
      ];

      // C1: old proof-only file set is refused with the exact message; repaired file set with land-graph.ts clears proofOnly without body edit.
      const refused = proofOnly(oldFiles, facts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'old proof-only file set must be refused by proofOnly');
      }
      const cleared = proofOnly(repairedFiles, facts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'repaired PR #56815 with land-graph.ts change must pass proofOnly without body edit');
      }

      // E1: NOT-SEEN-PR-COUNTS-TWICE remains green on both engines after the repair.
      const subDir = mkdtempSync(join(tmpdir(), 'land-repair-56815-'));
      let notSeenVerdict: string | undefined;
      try {
        const subRun = await runSimWorldPackInProcess({
          world: 'supervisors',
          only: CELL,
          packRoot: WORLDS,
          runDir: subDir,
          seed: ctx.seed,
          engine: 'both',
          expectFile: join(WORLDS, 'expect/supervisors/not-seen-pr-counts-twice.json'),
          expectBaseFile: null,
        });
        notSeenVerdict = subRun.rows.map((r) => `${r.engine}:${r.verdict}`).join(',');
        if (subRun.rows.length !== 2 || subRun.rows.some((r) => r.verdict !== 'pass')) {
          return simWorldFailure(JSON.stringify(subRun.rows), 'NOT-SEEN-PR-COUNTS-TWICE must stay pass on both engines');
        }
      } finally {
        rmSync(subDir, { recursive: true, force: true });
      }

      // U1: landOwned refuses old proof-only head and lands repaired head once; LandWorld requires same-head green receipt.
      let landCalls = 0;
      const events: Record<string, unknown>[] = [];
      const oldLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => proofOnly(oldFiles, facts),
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
          proofOnly: () => proofOnly(repairedFiles, facts),
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: REPAIRED_HEAD } as never,
        { checks: 'fast', head: REPAIRED_HEAD } as never,
      );
      if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old proof-only head and land repaired head once');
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

      ctx.recorder.event('land-repair-56815', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
        notSeenVerdict,
      });
      return { ok: true, summary: 'PR #56815 includes land-graph.ts repair, keeps NOT-SEEN-PR-COUNTS-TWICE green, and clears proof-only gate' };
    },
  },
];
