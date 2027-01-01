// GOAL-LAND-REPAIR-60555-PROOF — PR #60555 merges origin/main keeping both graph/verb-test
// behaviours, clears proofOnly via «Changes: tests only — <why>», and lands on a same-head green receipt.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as restRemainingScenarios } from '../graph/elan-ask-run-3acc56e2-e75b-4fdb-88ef-d7286a8176ec-3-rest-remaining.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 60555;
const OLD_HEAD = 'a0ce9696e863bf3014c4ab5fefc82f3c353d2b49';
const REPAIRED_HEAD = '4359275270e70b7901fa245f831fc6717e517c55';
const CELL = 'ELAN-ASK-RUN-3ACC56E2-E75B-4FDB-88EF-D7286A8176EC-3';

const testOnlyFiles = [
  { path: 'src/ux-sim/sim-world/graph/elan-ask-run-3acc56e2-e75b-4fdb-88ef-d7286a8176ec-3-rest-remaining.ts', removed: '0' },
  { path: 'src/ux-sim/worlds/expect/graph/elan-ask-run-3acc56e2-e75b-4fdb-88ef-d7286a8176ec-3-rest-remaining.json', removed: '0' },
  { path: 'src/ux-sim/worlds/packs/graph/elan-ask-run-3acc56e2-e75b-4fdb-88ef-d7286a8176ec-3-rest-remaining.yaml', removed: '0' },
  { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-60555-PROOF.ts', removed: '0' },
  { path: 'src/ux-sim/worlds/packs/supervisors/goal-land-repair-60555-proof.yaml', removed: '0' },
  { path: 'src/ux-sim/worlds/expect/supervisors/goal-land-repair-60555-proof.json', removed: '0' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60555-PROOF',
  title: 'PR #60555 merges origin/main keeping both behaviours, clears proofOnly, and lands on green receipt',
  async run(ctx) {
    // C1: proofOnly refuses PR #60555 without «Changes: tests only — <why>» and clears it once explained.
    const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
    const baseFacts: ProofFacts = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      body: `칸: ${CELL}`,
      names: [CELL],
      cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
    };
    const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
    const refused = proofOnly(testOnlyFiles, baseFacts);
    if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
      return simWorldFailure(JSON.stringify(refused), 'proofOnly must refuse PR #60555 when body lacks Changes: tests only');
    }
    const blankWhy = proofOnly(testOnlyFiles, { ...baseFacts, body: 'Changes: tests only —   ' });
    if (!blankWhy || blankWhy.cell !== CELL) {
      return simWorldFailure(JSON.stringify(blankWhy), 'proofOnly must refuse blank Changes: tests only reason');
    }
    const cleared = proofOnly(testOnlyFiles, {
      ...baseFacts,
      body: `칸: ${CELL}\nChanges: tests only — ${CELL} asks for test-only changes in scripts/graph-units/verbs/headless-goal-loop.test.ts and scripts/graph-units/verbs-envelope.test.ts which are already on origin/main; this PR merges origin/main and keeps both direct runner Weave/old-form envelope execution and focused verb unit tests green.`,
    });
    if (cleared !== null) {
      return simWorldFailure(JSON.stringify(cleared), 'proofOnly must accept PR #60555 when body explains tests-only change');
    }

    // E1: merged head keeps both old-form/Weave verb unit tests and direct runner execution green on main's definitions.
    const restScenario = restRemainingScenarios[0];
    if (!restScenario) {
      return simWorldFailure('missing scenario', 'ELAN-ASK-RUN-3ACC56E2-E75B-4FDB-88EF-D7286A8176EC-3-REST-REMAINING not found');
    }
    const subUniverse = join(ctx.universeRoot, 'rest-remaining');
    mkdirSync(subUniverse, { recursive: true });
    const restResult = await restScenario.run({ ...ctx, universeRoot: subUniverse });
    if (!restResult.ok) {
      return simWorldFailure(restResult.diff ?? 'rest-remaining failed', 'merged head must keep both behaviours green on main');
    }

    // U1: landOwned refuses the old proof-only head and lands the repaired head; LandWorld lands once on a same-head green receipt.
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
    const repairedLand = await landOwned(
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
    if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !repairedLand.landed || landCalls !== 1) {
      return simWorldFailure(JSON.stringify({ oldLand, repairedLand, landCalls }), 'only the repaired PR #60555 may clear landOwned');
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: PR, head: REPAIRED_HEAD, receiptHead: OLD_HEAD, files: testOnlyFiles.map(f => f.path) });
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'a stale receipt head must not land');
      }
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(pr.number) !== 1 || world.violations.length) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'a same-head green receipt must land exactly once');
      }
    } finally {
      world.dispose();
    }

    ctx.recorder.event('land-repair-60555', { pr: PR, oldRefused: oldLand.detail, repairedLanded: repairedLand.landed, landCalls });
    return { ok: true, summary: 'PR #60555 keeps both behaviours green, clears proofOnly with Changes: tests only, and lands once on a same-head receipt' };
  },
}];
