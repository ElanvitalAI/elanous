import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as recipeScenes } from '../browser/two-replans-two-attempts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// This models a receipt; it does not assert that the parent has run the real pregate.
const PR = 55178;
const HEAD = '662ffbb3c0cc91105c73085710a58d37d16f0ff2';
const OLD_HEAD = 'b3628f1976e71bc0471ebb7ed1a71ba1c319796e';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55178-PROOF',
  title: 'Recipe repair and same-head landing admission',
  async run(ctx) {
    const recipe = await recipeScenes[0]!.run(ctx);
    if (!recipe.ok) return simWorldFailure('C1 recipe repair failed', JSON.stringify(recipe));

    const pr: PrInfo = { number: PR, head: HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Recipe repair', author: 'fixture', files: ['src/graph-runner/capability-providers/computer-use-recipe.ts'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: HEAD, host: 'fixture',
      focused: ['src/graph-runner/capability-providers/computer-use-recipe.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    const tick = async (name: string, receipt: Receipt | null) => {
      const stateRoot = join(ctx.universeRoot, name);
      const deps: LandDeps = { stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => null,
        focused: row => row.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 }, security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {} };
      const result = await tickLand(deps);
      if (result.error) throw new Error(result.error);
      return { decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed') };
    };
    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: OLD_HEAD });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } });
    if (missing.decision?.cls !== 'no-receipt' || stale.decision?.cls !== 'no-receipt'
      || conflict.decision?.cls !== 'merge-conflict' || red.decision?.cls !== 'pregate-red' || attempts.length) {
      return simWorldFailure('E1 refusal failed', JSON.stringify({ missing, stale, conflict, red, attempts }));
    }
    const accepted = await tick('green', green);
    const again = await tick('green', green);
    if (accepted.decision?.action !== 'land' || accepted.landed?.head !== HEAD || again.decision !== undefined
      || attempts.join(',') !== 'green') {
      return simWorldFailure('U1 same-head admission failed', JSON.stringify({ accepted, again, attempts }));
    }
    ctx.recorder.event('land.repair.55178', { head: HEAD, missing: missing.decision.cls, stale: stale.decision.cls,
      conflict: conflict.decision.cls, red: red.decision.cls, landed: accepted.landed.head, attempts });
    return { ok: true };
  },
}];
