import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { simWorldScenarios as organScenarios } from '../elan-organ/elan-sim-bind-organ.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 47621;
const CELL = 'ELAN-SIM-BIND-ORGAN';
const OLD_HEAD = 'dbb3f6bfa247a7f42b26e8a0938b95987e5469ab';
const REPAIRED_HEAD = '47621deadbeef'.padEnd(40, 'a');
const organScenario = organScenarios[0];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47621-PROOF',
  title: 'Prove the sealed LAND-REPAIR-47621 head through the organ lifecycle and proof-only gate',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
    const facts: ProofFacts = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      body: `칸: ${CELL}`,
      names: [CELL],
      cells: [{ id: CELL, kind: 'code', owner: 'TC' }],
    };
    const oldFiles = [
      { path: 'src/ux-sim/elan-sim/run.ts', removed: '1' },
      { path: 'src/ux-sim/elan-sim/scene.ts', removed: '1' },
      { path: 'src/ux-sim/elan-sim/worlds/organ.ts', removed: '0' },
      { path: 'src/ux-sim/sim-world/elan-organ/elan-sim-bind-organ.ts', removed: '0' },
    ];
    const repairedFiles = [...oldFiles, { path: 'src/cli/sim-elan-cli.ts', removed: '0' }];

    const refused = proofOnly(oldFiles, facts);
    const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
    if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
      return simWorldFailure(JSON.stringify(refused), 'old ux-sim-only file set must be refused by proofOnly');
    }
    const cleared = proofOnly(repairedFiles, facts);
    if (cleared !== null) {
      return simWorldFailure(JSON.stringify(cleared), 'repaired PR #47621 with src/cli/sim-elan-cli.ts must pass proofOnly');
    }

    if (!organScenario) return { ok: false, diff: 'Missing organ lifecycle scenario' };
    const result = await organScenario.run(ctx);
    if (!result.ok) return result;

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
      {} as never,
    );
    const repairedLand = await landOwned(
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
      {} as never,
    );
    if (oldLand.landed || !repairedLand.landed || landCalls !== 1) {
      return simWorldFailure(JSON.stringify({ oldLand, repairedLand, landCalls, events }), 'landOwned must refuse old head and land repaired head once');
    }

    ctx.recorder.event('land.repair.proof', { cell: 'LAND-REPAIR-47621', head: 'repaired' });
    return { ok: true };
  },
}];
