import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as repairedScene } from './run-checks-approval-again.js';
import type { SimWorldScenario } from '../types.js';

const PR = 57630;
const OLD_HEAD = '3aadade188088e11ec130d36791382b705eb8b62';
const REPAIRED_HEAD = 'e31524616262c6049f2f18ed91e4c57002291fb9';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57630-PROOF',
  title: 'PR #57630 runs the repaired approval scene and lands once on a green same-head receipt',
  async run(ctx) {
    const scene = repairedScene.find(row => row.id === 'RUN-CHECKS-APPROVAL-AGAIN');
    if (!scene) return { ok: false, diff: 'RUN-CHECKS-APPROVAL-AGAIN scene is missing' };
    const sceneResult = await scene.run(ctx);
    if (!sceneResult.ok) return sceneResult;

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'fleet: RUN-CHECKS-APPROVAL-AGAIN', author: 'fixture',
      files: ['src/graph-runner/runner.ts', 'src/ux-sim/sim-world/supervisors/run-checks-approval-again.ts'],
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['src/graph-runner/runner.ts'], focusedExit: 0,
    };
    const attempts: string[] = [];
    const tick = async (name: string, receipt: Receipt | null, olderReceiptHead: string | null = null) => {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && wanted === REPAIRED_HEAD ? receipt : null,
        olderReceiptHead: () => olderReceiptHead,
        focused: row => row.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      if (result.error) return { result, decision: undefined, landed: undefined };
      const decision = result.decisions.find(row => row.pr === PR);
      const landed = readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed');
      return { result, decision, landed };
    };

    // E1: main's changed definitions can still refuse this head for a merge conflict or a red pregate.
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('pregate-red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    if (conflict.decision?.cls !== 'merge-conflict' || red.decision?.cls !== 'pregate-red' || attempts.length !== 0)
      return { ok: false, diff: `E1 admission: conflict=${JSON.stringify(conflict.decision)} red=${JSON.stringify(red.decision)} attempts=${JSON.stringify(attempts)}` };

    // A receipt for the old head is stale and cannot substitute for the repaired head.
    const stale = await tick('stale', null, OLD_HEAD);
    if (stale.decision?.cls !== 'stale-head' || attempts.length !== 0)
      return { ok: false, diff: `stale admission: ${JSON.stringify(stale.decision)} attempts=${JSON.stringify(attempts)}` };

    // C1/U1: only the repaired head with a green same-head receipt lands, and a second tick does not land twice.
    const accepted = await tick('green', green);
    const acceptedAgain = await tick('green', green);
    if (accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD || acceptedAgain.decision !== undefined || attempts.join(',') !== 'green')
      return { ok: false, diff: `green admission: first=${JSON.stringify(accepted.decision)} second=${JSON.stringify(acceptedAgain.decision)} attempts=${JSON.stringify(attempts)}` };

    ctx.recorder.event('land.repair.57630.proof', {
      pr: PR, repairedHead: REPAIRED_HEAD, conflict: conflict.decision?.cls, pregateRed: red.decision?.cls,
      stale: stale.decision?.cls, accepted: accepted.decision?.action, landedHead: accepted.landed?.head, attempts,
    });
    return { ok: true };
  },
}];
