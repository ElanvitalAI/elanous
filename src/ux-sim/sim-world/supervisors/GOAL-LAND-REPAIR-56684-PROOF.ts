// GOAL-LAND-REPAIR-56684-PROOF — PR #56684 merges origin/main keeping both C1+C2 behaviours
// of FU-EDGE-MINIM5-TAILNET-ROUTE-LOST, clears the landing train's proof-only gate via
// «Changes: tests only — <why>» (product code already landed on main), and lands on a same-head green receipt.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as minim5Scenarios } from './fu-edge-minim5-tailnet-route-lost.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 56684;
const OLD_HEAD = 'a0fcdad05acc9a3f8826e4559a369547a1131baf';
const REPAIRED_HEAD = '56684repaired'.padEnd(40, 'b');
const CELL = 'FU-EDGE-MINIM5-TAILNET-ROUTE-LOST';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56684-PROOF',
    title: 'PR #56684 keeps C1+C2 FU-EDGE-MINIM5-TAILNET-ROUTE-LOST behaviours, clears proof-only, and lands on green receipt',
    async run(ctx) {
      // E1: Merged head preserves both C1 (batch recovery suppression) and C2 (overdue direct route-away) on main's definitions.
      const scenario = minim5Scenarios.find(s => s.id === CELL);
      if (!scenario) {
        return simWorldFailure('missing scenario', `${CELL} scenario not found`);
      }
      const subUniverse = join(ctx.universeRoot, 'minim5');
      mkdirSync(subUniverse, { recursive: true });
      const simResult = await scenario.run({ ...ctx, universeRoot: subUniverse });
      if (!simResult.ok) return simResult;

      // C1: proofOnly refuses the original PR #56684 without «Changes: tests only — <why>», and accepts it once declared.
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const files = [
        { path: 'src/ux-sim/sim-world/supervisors/fu-edge-minim5-tailnet-route-lost.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/fu-edge-minim5-tailnet-route-lost.json', removed: '2' },
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56684-PROOF.ts', removed: '0' },
      ];
      const baseFacts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
      };
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      const refused = proofOnly(files, baseFacts);
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'proofOnly must refuse PR #56684 when body lacks Changes: tests only');
      }
      const blankWhy = proofOnly(files, { ...baseFacts, body: 'Changes: tests only —   ' });
      if (!blankWhy || blankWhy.cell !== CELL) {
        return simWorldFailure(JSON.stringify(blankWhy), 'proofOnly must refuse blank Changes: tests only reason');
      }
      const cleared = proofOnly(files, {
        ...baseFacts,
        body: `칸: ${CELL}\nChanges: tests only — product repair already landed on main (#54064/#49032); PR #56684 adds C2 live-wiring simulation coverage.`,
      });
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'proofOnly must accept PR #56684 when body explains tests-only change');
      }
      const repairedFiles = [
        { path: 'src/kit/host-liveness/host-heal-act.ts', removed: '2' },
        ...files,
      ];
      const clearedByProduct = proofOnly(repairedFiles, baseFacts);
      if (clearedByProduct !== null) {
        return simWorldFailure(JSON.stringify(clearedByProduct), 'proofOnly must accept PR #56684 when product file host-heal-act.ts is changed');
      }

      // U1: landOwned refuses old proof-only head and lands repaired head; tickLand only lands on a same-head green receipt.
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
          proofOnly: () => clearedByProduct,
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: REPAIRED_HEAD } as never,
        { checks: 'fast', head: REPAIRED_HEAD } as never,
      );
      if (oldLand.landed || oldLand.detail !== expectedRefusal || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old head and land repaired head once');
      }

      const pr: PrInfo = {
        number: PR,
        head: REPAIRED_HEAD,
        base: 'main',
        draft: false,
        state: 'OPEN',
        title: `fix(sim): verify overdue cover routes away through live wiring (${CELL})`,
        author: 'fixture',
        files: repairedFiles.map(f => f.path),
      };
      const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture', focused: ['src/ux-sim/sim-world/supervisors/fu-edge-minim5-tailnet-route-lost.ts'], focusedExit: 0 };
      const attempts: string[] = [];
      for (const [name, receipt] of [['missing', null], ['stale', { ...green, head: OLD_HEAD }], ['failed', { ...green, focusedExit: 1 }], ['green', green]] as const) {
        const stateRoot = join(ctx.universeRoot, 'tick', name);
        mkdirSync(stateRoot, { recursive: true });
        const tick = await tickLand({
          stateRoot,
          now: () => new Date('2026-12-25T08:00:00Z'),
          mode: 'live',
          synthetic: true,
          slots: 1,
          listPrs: async () => [pr],
          prNow: async () => pr,
          receipt: () => receipt,
          olderReceiptHead: () => null,
          focused: r => r.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 },
          security: () => [],
          land: async () => { attempts.push(name); return { rc: 0, text: '' }; },
          post: () => {},
          record: () => {},
        });
        if (tick.error) return simWorldFailure(tick.error, `${name} tick failed`);
      }
      if (attempts.join(',') !== 'green') {
        return simWorldFailure(JSON.stringify(attempts), 'Only a same-head green receipt may land PR #56684');
      }

      ctx.recorder.event('land.repair.56684.proof', { pr: PR, refused: refused.cell, cleared: cleared === null, attempts });
      return { ok: true };
    },
  },
];
