import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldDevices, simWorldScenarios as prProofScenarios } from './undo-measures-run-by-themselves-rest-c1.js';

export { simWorldDevices };

// Synthetic landing facts exercise the real admission path; live pregate is measured separately by HQ.
const PR = 55818;
const REPAIRED_HEAD = '0f3625ed05025e3d167321edb17de3f05ac0567b';
const OLD_HEAD = '6a4b49647bd7cc85e73c039b81163a1c37d9cf07';
const PR_FILES = [
  'src/judge-butler/body.ts',
  'src/judge-butler/live.ts',
  'src/kit/fleet-conductor/external-goal.ts',
  'src/kit/undo-records/measurement-goal.ts',
  'src/kit/undo-records/remeasure.ts',
  'src/ux-sim/sim-world/judge/UNDO-RECORD-ANSWERS-THE-ROW.ts',
  'src/ux-sim/sim-world/supervisors/undo-measures-run-by-themselves-rest-c1.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-55818-PROOF.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55818-PROOF',
  title: 'PR #55818 proof scene passes and only a green same-head receipt lands once',
  devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    const prScene = prProofScenarios.find(row => row.id === 'UNDO-MEASURES-RUN-BY-THEMSELVES-REST-C1');
    if (!prScene) {
      return simWorldFailure('PR #55818 proof scenario is missing', 'UNDO-MEASURES-RUN-BY-THEMSELVES-REST-C1');
    }
    const prSceneResult = await prScene.run(ctx);
    if (!prSceneResult.ok) {
      return simWorldFailure('PR #55818 proof scenario failed', JSON.stringify(prSceneResult));
    }

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair PR #55818 changed-tsc failure', author: 'fixture', files: PR_FILES,
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-55818-PROOF.sim.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(ctx.universeRoot, 'land', name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-28T10:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && receipt?.head === wanted ? receipt : null,
        olderReceiptHead: () => null,
        focused: row => row.focusedExit === 0 ? { pass: 2, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return {
        error: result.error,
        decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: OLD_HEAD });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } });
    const unchecked = await tick('unchecked', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { prSceneOk: prSceneResult.ok, missing, stale, conflict, red, unchecked, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.55818.proof', observed);

    if (missing.error || missing.decision?.cls !== 'no-receipt'
      || stale.error || stale.decision?.cls !== 'no-receipt'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict'
      || red.error || red.decision?.cls !== 'pregate-red'
      || unchecked.error || unchecked.decision?.cls !== 'contract-scene-absent'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('landing admission differs from the PR #55818 repair contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
