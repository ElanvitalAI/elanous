import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as rtcuScenarios } from '../desktop/goal-rtcu-recipe-replay-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic landing facts exercise the real admission path; live pregate is measured separately by HQ.
const PR = 58345;
const OLD_HEAD = 'b14b99e59499cb71811cb4ef0eefe9a5fda9e185';
const REPAIRED_HEAD = '3752e3ab2bbe10f3e1b6732cabba98ce73504fed';
const RTCU_FILE = 'src/ux-sim/sim-world/desktop/goal-rtcu-recipe-replay-proof.ts';
const RTCU_TEST = 'src/ux-sim/sim-world/desktop/goal-rtcu-recipe-replay-proof.sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58345-PROOF',
  title: 'PR #58345 keeps the merged RTCU recipe replay proof green and lands once on a same-head green receipt',
  async run(ctx) {
    const rtcuScene = rtcuScenarios.find(row => row.id === 'GOAL-RTCU-RECIPE-REPLAY-PROOF');
    if (!rtcuScene) {
      return simWorldFailure('missing GOAL-RTCU-RECIPE-REPLAY-PROOF scenario', 'rtcu-scene-missing');
    }
    const rtcuResult = await rtcuScene.run(ctx);
    if (!rtcuResult.ok) return rtcuResult;

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair PR #58345 rules-and-ratchets failure', author: 'fixture',
      files: [RTCU_FILE, RTCU_TEST],
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: [RTCU_TEST, 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-58345-PROOF.sim.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null, olderReceiptHead: string | null = null) {
      const stateRoot = join(ctx.universeRoot, 'land', name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-29T01:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && receipt?.head === wanted ? receipt : null,
        olderReceiptHead: () => olderReceiptHead,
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
    const stale = await tick('stale', { ...green, head: OLD_HEAD }, OLD_HEAD);
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const unchecked = await tick('unchecked', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { missing, stale, conflict, red, unchecked, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.58345.proof', observed);

    if (missing.error || missing.decision?.cls !== 'no-receipt'
      || stale.error || stale.decision?.cls !== 'stale-head'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict'
      || red.error || red.decision?.cls !== 'pregate-red'
      || unchecked.error || unchecked.decision?.cls !== 'contract-scene-absent'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('landing admission differs from the PR #58345 repair contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
