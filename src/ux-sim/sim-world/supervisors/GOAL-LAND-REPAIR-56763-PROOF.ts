// GOAL-LAND-REPAIR-56763-PROOF — PR #56763 merges origin/main, converts test-diet graphs to Weave v2
// keeping both old and Weave graph behaviors, and clears the landing train's proof-only gate without editing the PR body.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkWeaveFiles } from '../../../graph-v2/from-old-form.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { LandWorld } from '../../land-graph-world.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const WORLDS = resolve(import.meta.dir, '../../worlds');
const PR = 56763;
const OLD_HEAD = '04f6bff6399722c51b3d503e34c14c49ab8c5a4f';
const REPAIRED_HEAD = '56763deadbeef'.padEnd(40, 'c');
const CELL = 'ELAN-ASK-RUN-2C9A6CB5-2296-494B-8BED-6C9C91059466-3';
const WEAVE_GRAPHS = [
  'graphs/test-diet/nightly-audit.yaml',
  'graphs/test-diet/test-diet.yaml',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56763-PROOF',
    title: 'PR #56763 ships Weave test-diet graphs, keeps both graph behaviors, and clears proof-only without PR body edit',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const baseFacts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'TC' }],
      };
      const oldTestOnlyFiles = [
        { path: 'scripts/test-diet/lib.test.ts', removed: '5' },
        { path: 'scripts/test-diet/main-failures.test.ts', removed: '3' },
        { path: 'src/ux-sim/sim-world/supervisors/weave-tests-test-diet-proof.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/weave-tests-test-diet-proof.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/weave-tests-test-diet-proof.yaml', removed: '0' },
      ];
      const repairedFiles = [
        ...oldTestOnlyFiles,
        ...WEAVE_GRAPHS.map((path) => ({ path, removed: '1' })),
      ];

      // C1: old test-only PR without «Changes: tests only — <why>» is refused; adding the Weave graph files clears proofOnly with the same PR body.
      const refused = proofOnly(oldTestOnlyFiles, baseFacts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'proof-only PR without product/graph files must be refused');
      }
      const cleared = proofOnly(repairedFiles, baseFacts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'repaired PR #56763 with Weave test-diet graphs must pass proofOnly without body edit');
      }

      // Verify the actual on-disk test-diet graphs are Weave v2 and equivalent to engine input.
      for (const rel of WEAVE_GRAPHS) {
        const text = readFileSync(join(REPO, rel), 'utf8');
        if (!text.includes('apiVersion: elanous.dev/graph/v2')) {
          return simWorldFailure(rel, 'test-diet graph must be in Weave v2 form on disk');
        }
      }
      const weaveCheck = checkWeaveFiles(WEAVE_GRAPHS.map((rel) => join(REPO, rel)));
      if (weaveCheck.length !== WEAVE_GRAPHS.length || weaveCheck.some((row) => row.status !== 'same')) {
        return simWorldFailure(JSON.stringify(weaveCheck), 'test-diet Weave graphs must pass checkWeaveFiles with status same');
      }

      // E1: the merged head still passes supervisors/WEAVE-TESTS-TEST-DIET-PROOF (Weave form and old form).
      const proofRun = await runSimWorldPackInProcess({
        world: 'supervisors',
        seed: ctx.seed,
        engine: 'legacy',
        only: 'WEAVE-TESTS-TEST-DIET-PROOF',
        runDir: join(ctx.universeRoot, 'proof-run'),
        packRoot: WORLDS,
        expectFile: join(WORLDS, 'sim-world-expect.json'),
        expectBaseFile: null,
      });
      if (proofRun.rows.length !== 1 || proofRun.rows[0]?.verdict !== 'pass') {
        return simWorldFailure(JSON.stringify(proofRun.rows), 'supervisors/WEAVE-TESTS-TEST-DIET-PROOF must pass on merged head');
      }

      // U1: landOwned refuses the old proof-only head and lands the repaired head once with a green same-head receipt.
      let landCalls = 0;
      const events: Record<string, unknown>[] = [];
      const oldLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => proofOnly(oldTestOnlyFiles, baseFacts),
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

      ctx.recorder.event('land-repair-56763', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
        proofVerdict: proofRun.rows[0]?.verdict,
      });
      return { ok: true, summary: 'PR #56763 ships Weave test-diet graphs, keeps both graph forms, and clears proof-only gate' };
    },
  },
];
