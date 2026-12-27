// GOAL-LAND-REPAIR-56356-PROOF — PR #56356 merges origin/main keeping both behaviours, passes land/GOAL-SECURITY-FU-49536-PROOF,
// and clears the landing train's proof-only gate when the PR body carries the «Changes: tests only — <why>» declaration.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const WORLDS = resolve(import.meta.dir, '../../worlds');
const PR = 56356;
const OLD_HEAD = '64d08a71e7f970dfd2fda47ef995bfb51d595246';
const REPAIRED_HEAD = '56356deadbeef'.padEnd(40, 'b');
const CELL = 'SECURITY-FU-49536';
const TESTS_ONLY_BODY =
  'Changes: tests only — proves PR #49536 Grok mirror auth & readiness keeps secrets off argv/stdout/disk-world and refuses expired/refreshable mirrors; no product defect found.';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56356-PROOF',
    title: 'PR #56356 keeps SECURITY-FU-49536 green on merged main and clears proof-only gate with tests-only declaration',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const baseFacts: Omit<ProofFacts, 'body'> = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'TC' }],
      };
      const prFiles = [
        { path: 'src/ux-sim/sim-world/land/goal-security-fu-49536-proof.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/land/goal-security-fu-49536-proof.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/land/goal-security-fu-49536-proof.yaml', removed: '0' },
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56356-PROOF.sim.test.ts', removed: '0' },
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56356-PROOF.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-56356-PROOF.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-56356-PROOF.yaml', removed: '0' },
      ];

      // C1: without «Changes: tests only — <why>», proofOnly refuses with the exact message; with it, proofOnly returns null.
      const refused = proofOnly(prFiles, { ...baseFacts, body: `칸: ${CELL}` });
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'proof-only file set without tests-only declaration must be refused');
      }
      const cleared = proofOnly(prFiles, { ...baseFacts, body: TESTS_ONLY_BODY });
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'PR #56356 with «Changes: tests only — <why>» must pass proofOnly');
      }
      const productFiles = [...prFiles, { path: 'src/grok/cli-policy.ts', removed: '2' }];
      const clearedByProduct = proofOnly(productFiles, { ...baseFacts, body: `칸: ${CELL}` });
      if (clearedByProduct !== null) {
        return simWorldFailure(JSON.stringify(clearedByProduct), 'PR #56356 with src/grok/cli-policy.ts product change must pass proofOnly without tests-only body');
      }

      // E1: land/GOAL-SECURITY-FU-49536-PROOF remains green on the merged head with origin/main.
      const secRun = await runSimWorldPackInProcess({
        world: 'land',
        seed: ctx.seed,
        engine: 'both',
        only: 'GOAL-SECURITY-FU-49536-PROOF',
        runDir: join(ctx.universeRoot, 'sec-49536-run'),
        packRoot: WORLDS,
        expectFile: join(WORLDS, 'expect/land/goal-security-fu-49536-proof.json'),
        expectBaseFile: null,
      });
      if (secRun.rows.length !== 2 || secRun.rows.some(r => r.verdict !== 'pass')) {
        return simWorldFailure(JSON.stringify(secRun.rows), 'land/GOAL-SECURITY-FU-49536-PROOF must pass on both engines after merging origin/main');
      }

      // U1: landOwned refuses the old head without the declaration and lands the repaired head with a green same-head receipt.
      let landCalls = 0;
      const events: Record<string, unknown>[] = [];
      const oldLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => proofOnly(prFiles, { ...baseFacts, body: `칸: ${CELL}` }),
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
          proofOnly: () => proofOnly(prFiles, { ...baseFacts, body: TESTS_ONLY_BODY }),
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: REPAIRED_HEAD } as never,
        { checks: 'fast', head: REPAIRED_HEAD } as never,
      );
      if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old head and land repaired head once');
      }

      ctx.recorder.event('land-repair-56356', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
        secVerdicts: secRun.rows.map(r => ({ engine: r.engine, verdict: r.verdict })),
      });
      return { ok: true };
    },
  },
];
