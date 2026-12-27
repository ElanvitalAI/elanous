// GOAL-LAND-REPAIR-56388-PROOF — PR #56388 merges origin/main, fixes the upstream board-root leak in failure-inbox,
// and is no longer refused by the landing train's proof-only gate for JUDGE-UP-SCENE-RED-0-4-25.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promoteRepeatFailures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const WORLDS = resolve(import.meta.dir, '../../worlds');
const PR = 56388;
const OLD_HEAD = '4fe6610ab5b77e8fc6e23be515fdc9dbee50dc99';
const REPAIRED_HEAD = '56388deadbeef'.padEnd(40, 'a');
const CELL = 'JUDGE-UP-SCENE-RED-0-4-25';
const PINNED_BOARD = '0.4.25';
const TEST_REF = 'src/ux-sim/sim-world/supervisors/goal-guardian-spot-oscillation-proof.test.ts > GOAL-GUARDIAN-SPOT-OSCILLATION-PROOF warms once and drains in steps';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56388-PROOF',
    title: 'PR #56388 includes product repair in failure-inbox and passes train proof-only gate with green receipt',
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
        { path: 'src/ux-sim/sim-world/ops/fu-main-356e3f7b0a8a3c19de7c.ts', removed: '1' },
        { path: 'src/ux-sim/sim-world/supervisors/judge-up-scene-red-0-4-25.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/judge-up-scene-red-0-4-25.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/judge-up-scene-red-0-4-25.yaml', removed: '0' },
      ];
      const repairedFiles = [...oldFiles, { path: 'src/kit/failure-inbox/index.ts', removed: '3' }];

      // C1: old proof-only file set is refused with the exact message; repaired file set with failure-inbox product change is accepted.
      const refused = proofOnly(oldFiles, facts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'old proof-only file set must still be refused by proofOnly');
      }
      const cleared = proofOnly(repairedFiles, facts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'repaired PR #56388 with failure-inbox product change must pass proofOnly');
      }

      // E1: failure-inbox honors root/release/current-board.json in an isolated universe and ops/FU-MAIN-356E3F7B0A8A3C19DE7C stays green.
      const inboxRoot = join(ctx.universeRoot, 'inbox');
      const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', inboxRoot);
      mkdirSync(join(inboxRoot, 'release'), { recursive: true });
      mkdirSync(conductorDir, { recursive: true });
      writeFileSync(join(inboxRoot, 'release', 'current-board.json'), JSON.stringify({
        current: PINNED_BOARD, previous: '0.4.24', flippedAt: '2026-12-21T00:00:00.000Z', by: 'sim', cause: 'pin', seq: 1,
      }));
      const at = Date.parse('2026-12-21T12:00:00.000Z');
      recordFailure(TEST_REF, { kind: 'test', ref: TEST_REF, goalId: 'FU-MAIN-56388-CHECK', by: 'RECOVERY' }, inboxRoot, at);
      const seenBoards: string[] = [];
      await sweepFailures(inboxRoot, at, { brain: async () => 'P0 medium STRUCTURAL', register: (v) => { seenBoards.push(v); } });
      await sweepFailures(inboxRoot, at + 1_000, { brain: async () => 'P0 medium STRUCTURAL', register: (v) => { seenBoards.push(v); } });
      const goalBoard = readLedger({ dir: conductorDir }).goals['FU-MAIN-56388-CHECK']?.version;
      const repeatRef = 'src/kit/failure-inbox/working-board-root.test.ts > repeat';
      for (let i = 0; i < 4; i++) {
        recordFailure(repeatRef, { kind: 'test', ref: repeatRef, evidence: 'repeat failure', by: 'RECOVERY' }, inboxRoot, at + 2_000 + i * 100);
      }
      const structBoards: string[] = [];
      const promoted = promoteRepeatFailures(inboxRoot, at + 3_000, (v) => { structBoards.push(v); });
      if (seenBoards.length !== 1 || seenBoards[0] !== PINNED_BOARD || goalBoard !== PINNED_BOARD || promoted.length !== 1 || structBoards[0] !== PINNED_BOARD) {
        return simWorldFailure(JSON.stringify({ seenBoards, goalBoard, promoted, structBoards }), 'failure-inbox must register goals and structural cells on the universe pinned board');
      }

      const opsRun = await runSimWorldPackInProcess({
        world: 'ops', seed: ctx.seed, engine: 'legacy', only: 'FU-MAIN-356E3F7B0A8A3C19DE7C',
        runDir: join(ctx.universeRoot, 'ops-run'), packRoot: WORLDS,
        expectFile: join(WORLDS, 'sim-world-expect.json'), expectBaseFile: null,
      });
      if (opsRun.rows.length !== 1 || opsRun.rows[0]?.verdict !== 'pass') {
        return simWorldFailure(JSON.stringify(opsRun.rows), 'ops/FU-MAIN-356E3F7B0A8A3C19DE7C must pass using pinned board isolation');
      }

      // U1: landOwned refuses the old proof-only head and lands PR #56388's repaired head with a green same-head receipt.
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
      if (oldLand.landed || !oldLand.unproven || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old proof-only head and land repaired head once');
      }

      ctx.recorder.event('land-repair-56388', {
        pr: PR, oldRefused: oldLand.detail, repairedLanded: newLand.landed, landCalls, goalBoard, opsVerdict: opsRun.rows[0]?.verdict,
      });
      return { ok: true };
    },
  },
];
