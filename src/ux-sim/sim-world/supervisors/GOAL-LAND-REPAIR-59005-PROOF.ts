import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as undoProofScenarios } from '../fleet/grid-step-undo-really-runs.js';

// Synthetic landing facts exercise the real admission path; live pregate is measured separately by HQ.
const PR = 59005;
const REPAIRED_HEAD = '0c91ddb89273146d82677617a5a68628bf391575';
const OLD_HEAD = '9af745d91be30000000000000000000000000000';
const PR_FILES = [
  'src/kit/grid/captain-live.ts',
  'src/kit/grid/ops-step.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-59005-PROOF.ts',
  'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-59005-PROOF.json',
  'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-59005-PROOF.yaml',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59005-PROOF',
  title: 'PR #59005 proof scene passes and only a green same-head receipt lands once',
  async run(ctx) {
    const prScene = undoProofScenarios.find(row => row.id === 'GRID-STEP-UNDO-REALLY-RUNS');
    if (!prScene) {
      return simWorldFailure('PR #59005 proof scenario is missing', 'GRID-STEP-UNDO-REALLY-RUNS');
    }
    const prSceneResult = await prScene.run(ctx);
    if (!prSceneResult.ok) {
      return simWorldFailure('PR #59005 proof scenario failed', JSON.stringify(prSceneResult));
    }

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'A captain really undoes an operating step that failed', author: 'fixture', files: PR_FILES,
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-59005-PROOF.sim.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-29T00:05:00Z'), mode: 'live', synthetic: true, slots: 1,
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
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const unchecked = await tick('unchecked', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { prSceneOk: prSceneResult.ok, missing, stale, conflict, red, unchecked, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.59005.proof', observed);

    if (missing.error || missing.decision?.cls !== 'no-receipt'
      || stale.error || stale.decision?.cls !== 'no-receipt'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict'
      || red.error || red.decision?.cls !== 'pregate-red'
      || unchecked.error || unchecked.decision?.cls !== 'contract-scene-absent'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('landing admission differs from the PR #59005 repair contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
