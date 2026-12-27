// GOAL-LAND-REPAIR-60037-PROOF — PR #60037 keeps the real recovery road green and clears proofOnly with a product repair.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as recoveryScenarios } from './OPEN-FINDINGS-CLOSED-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 60037;
const OLD_HEAD = 'e93c444f4397a7d016e829f66d3eb52ec25baaad';
const REPAIRED_HEAD = '60037deadbeef'.padEnd(40, 'e');
const CELL = 'FU-RECOVERY-ED73E9CB7F4D3799AC1C-14';

const originalFiles = [
  { path: 'src/ux-sim/sim-world/ops/fu-recovery-ed73e9cb7f4d3799ac1c-14.ts', removed: '88' },
  { path: 'src/ux-sim/sim-world/supervisors/OPEN-FINDINGS-CLOSED-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14.sim.test.ts', removed: '0' },
  { path: 'src/ux-sim/sim-world/supervisors/OPEN-FINDINGS-CLOSED-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14.ts', removed: '0' },
  { path: 'src/ux-sim/worlds/expect/supervisors/open-findings-closed-fu-recovery-ed73e9cb7f4d3799ac1c-14.json', removed: '0' },
  { path: 'src/ux-sim/worlds/packs/ops/fu-recovery-ed73e9cb7f4d3799ac1c-14.yaml', removed: '0' },
  { path: 'src/ux-sim/worlds/packs/supervisors/open-findings-closed-fu-recovery-ed73e9cb7f4d3799ac1c-14.yaml', removed: '0' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60037-PROOF',
  title: 'PR #60037 keeps recovery green and clears proofOnly with the tick-card repair',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
    const facts: ProofFacts = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      body: `칸: ${CELL}`,
      names: [CELL],
      cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
    };
    const repairedFiles = [...originalFiles, { path: 'src/loops/trigger-tick-guard.ts', removed: '0' }];

    const refused = proofOnly(originalFiles, facts);
    const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
    if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
      return simWorldFailure(JSON.stringify(refused), 'the original scene-only PR must remain refused');
    }
    if (proofOnly(repairedFiles, facts) !== null) {
      return simWorldFailure('proofOnly still refused the repaired file set', 'the tick guard product line must clear proofOnly');
    }

    const recovery = await recoveryScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'recovery') });
    if (!recovery.ok) return simWorldFailure(recovery.diff ?? 'recovery scene failed', 'the original recovery road must stay green');

    let landCalls = 0;
    const oldLand = await landOwned(
      {
        ledger: () => {}, systemSharePct: () => 100, unnamedKinds: () => [], landsLeft: () => 1,
        headVerdict: () => 'green', proofOnly: () => proofOnly(originalFiles, facts),
        land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
      },
      { pr: PR, head: OLD_HEAD } as never,
      { checks: 'fast', head: OLD_HEAD } as never,
    );
    const repairedLand = await landOwned(
      {
        ledger: () => {}, systemSharePct: () => 100, unnamedKinds: () => [], landsLeft: () => 1,
        headVerdict: () => 'green', proofOnly: () => proofOnly(repairedFiles, facts),
        land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
      },
      { pr: PR, head: REPAIRED_HEAD } as never,
      { checks: 'fast', head: REPAIRED_HEAD } as never,
    );
    if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !repairedLand.landed || landCalls !== 1) {
      return simWorldFailure(JSON.stringify({ oldLand, repairedLand, landCalls }), 'only the repaired proof clears the land door');
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: PR, head: REPAIRED_HEAD, receiptHead: OLD_HEAD, files: repairedFiles.map(f => f.path) });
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

    ctx.recorder.event('land-repair-60037', { pr: PR, oldRefused: oldLand.detail, repairedLanded: repairedLand.landed, landCalls });
    return { ok: true, summary: 'PR #60037 keeps the recovery road green and clears proofOnly with a product repair' };
  },
}];
