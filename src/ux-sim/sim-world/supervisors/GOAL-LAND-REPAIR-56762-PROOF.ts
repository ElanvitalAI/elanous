// GOAL-LAND-REPAIR-56762-PROOF — PR #56762 merges origin/main, normalizes legacy params.avoid into avoid_hosts in gate-desk,
// preserves ops/GATE-DESK-AVOID-NORMALIZE, and clears the landing train's proof-only gate without editing the PR body.
import { mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileDeskStore, jobAvoidNow, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { LandWorld } from '../../land-graph-world.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const WORLDS = resolve(import.meta.dir, '../../worlds');
const PR = 56762;
const OLD_HEAD = '9a6769b2f5171f1655167cf2763afe9cc7a4f2c3';
const REPAIRED_HEAD = '56762deadbeef'.padEnd(40, 'e');
const CELL = 'GATE-DESK-PLATFORM-AWARE-DISPATCH-1';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56762-PROOF',
    title: 'PR #56762 normalizes params.avoid in gate-desk, preserves ops/GATE-DESK-AVOID-NORMALIZE, and clears proof-only',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const baseFacts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
      };
      const oldTestOnlyFiles = [
        { path: 'src/ux-sim/sim-world/ops/gate-desk-avoid-normalize.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/ops/gate-desk-avoid-normalize.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/ops/gate-desk-avoid-normalize.yaml', removed: '0' },
      ];
      const repairedFiles = [
        ...oldTestOnlyFiles,
        { path: 'src/kit/gate-desk/index.ts', removed: '6' },
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56762-PROOF.ts', removed: '0' },
      ];

      // C1: old proof-only PR without «Changes: tests only — <why>» is refused; adding the gate-desk product repair clears proofOnly.
      const refused = proofOnly(oldTestOnlyFiles, baseFacts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'old proof-only PR without product change must be refused');
      }
      const cleared = proofOnly(repairedFiles, baseFacts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'repaired PR #56762 with gate-desk product change must pass proofOnly without body edit');
      }

      // E1: legacy params.avoid is normalized into avoid_hosts exclusively, and ops/GATE-DESK-AVOID-NORMALIZE stays green.
      const kinds = loadJobKinds();
      const store = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'avoid-legacy-')));
      const submitted = submit(store, kinds, {
        kind: 'pregate-light',
        by: 'SIM',
        params: { pr: '56762', head: REPAIRED_HEAD, avoid: 'sim-a' },
      }, Date.UTC(2026, 11, 25)).job;
      const avoidNow = jobAvoidNow(submitted, kinds.desk, Date.UTC(2026, 11, 25) + 1);
      if ('avoid' in submitted.params || submitted.params.avoid_hosts !== 'sim-a' || !avoidNow.avoid.has('sim-a')) {
        return simWorldFailure(JSON.stringify(submitted.params), 'submit must normalize legacy params.avoid into avoid_hosts without retaining avoid');
      }

      const opsRun = await runSimWorldPackInProcess({
        world: 'ops',
        seed: ctx.seed,
        expectFile: join(WORLDS, 'expect.json'),
        expectBaseFile: null,
        packRoot: WORLDS,
        runDir: join(ctx.universeRoot, 'ops-run'),
        only: 'GATE-DESK-AVOID-NORMALIZE',
        engine: 'legacy',
      });
      if (opsRun.rows[0]?.verdict !== 'pass') {
        return simWorldFailure(JSON.stringify(opsRun.rows), 'ops/GATE-DESK-AVOID-NORMALIZE must remain green');
      }

      // U1: landOwned and LandWorld accept the repaired head on a same-head green receipt.
      let landCalls = 0;
      const oldLand = await landOwned(
        {
          ledger: () => {},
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
          ledger: () => {},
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

      ctx.recorder.event('land-repair-56762', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
        opsVerdict: opsRun.rows[0]?.verdict,
      });
      return { ok: true, summary: 'PR #56762 normalizes params.avoid in gate-desk and clears proof-only gate' };
    },
  },
];
