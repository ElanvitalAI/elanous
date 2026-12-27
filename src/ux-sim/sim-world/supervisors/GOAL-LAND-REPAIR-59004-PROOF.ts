import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as opsScenes } from '../ops/immune-failure-to-struct-p0.js';

// Synthetic landing facts exercise the real admission path; they are not a live GitHub or pregate result.
const PR = 59004;
const REPAIRED_HEAD = '5'.repeat(40);
const OLD_HEAD = '4'.repeat(40);
const CHANGED_FILE = 'src/ux-sim/sim-world/ops/immune-failure-to-struct-p0.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59004-PROOF',
  title: 'Failure recovery repair runs and only a same-head green receipt lands once',
  async run(ctx) {
    const opsScene = opsScenes.find(scene => scene.id === 'IMMUNE-FAILURE-TO-STRUCT-P0');
    if (!opsScene) return simWorldFailure('Ops recovery scene missing', CHANGED_FILE);
    const opsResult = await opsScene.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'ops-recovery') });
    if (!opsResult.ok) return simWorldFailure('Repaired failure recovery scene is red', JSON.stringify(opsResult));

    const pr: PrInfo = { number: PR, head: REPAIRED_HEAD, base: 'main', state: 'OPEN', draft: false,
      title: 'Exercise failure recovery and resilient structural registration', author: 'fixture', files: [CHANGED_FILE] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['src/ux-sim/sim-world/ops/immune-failure-to-struct-p0.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-26T18:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, head) => number === PR && receipt?.head === head ? receipt : null,
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return { error: result.error, decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed') };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: OLD_HEAD });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } });
    const unchecked = await tick('unchecked', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { missing, stale, conflict, red, unchecked, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.59004.proof', observed);
    if (missing.error || missing.decision?.cls !== 'no-receipt'
      || stale.error || stale.decision?.cls !== 'no-receipt'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict'
      || red.error || red.decision?.cls !== 'pregate-red'
      || unchecked.error || unchecked.decision?.cls !== 'contract-scene-absent'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('Landing admission differs from the repaired PR contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
