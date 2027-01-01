import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createRecipeStore, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { policy, type Shot } from '../../../kit/atelier-storyboard/shotlist.js';
import { checklistDevVersion, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { shootRecipe } from '../../../rtcu/recipe-shoot.js';
import { workNext } from '../../../steward/space/work-next.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54669-PROOF',
  title: 'A missing storyboard recipe can be claimed and landing requires the current head receipt',
  async run(ctx) {
    // The tick is simulated; it is not evidence of a real PR receipt or review.
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 54669, head: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', receiptHead: undefined });
      await world.tick();
      if (world.lastClass(54669) !== 'no-receipt' || world.merges.size) return simWorldFailure('Missing receipt allowed landing');
      pr.receiptHead = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      await world.tick();
      if (world.lastClass(54669) !== 'stale-head' || world.merges.size) return simWorldFailure('Stale receipt allowed landing');
      pr.receiptHead = pr.head;
      pr.focused = { pass: 1, fail: 1 };
      await world.tick();
      if (world.lastClass(54669) !== 'baseline-failing-focused' || world.merges.size) return simWorldFailure('Failing checks allowed landing');
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      await world.tick();
      if (world.merges.get(54669) !== 1 || world.violations.length) return simWorldFailure('Same-head green did not land exactly once');
    } finally { world.dispose(); }
    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      conflict.add({ number: 54669 });
      await conflict.tick();
      if (conflict.lastClass(54669) !== 'merge-conflict' || conflict.merges.size) return simWorldFailure('Conflict did not prevent landing');
    } finally { conflict.dispose(); }

    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const configRoot = join(ctx.universeRoot, 'config');
    setElanousConfigDir(configRoot, 'programmatic');
    try {
      const version = checklistDevVersion();
      const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), 'fixture-signing-key');
      const shot: Shot = { id: 'capture_missing', dur_s: policy.default_seconds, camera: policy.template[0]![0]!,
        action: 'Export the report', refs: ['prod'], takes: [], capture: { recipeKey: recipeKey('Export report', 'Notes'), reasons: ['Click Export'] },
        pick: { provider: Object.keys(policy.dialects)[0]!, source: policy.shot_sources[0]!, capability: 'video.shot', model: null, est_usd: 0 } };
      const result = await shootRecipe(shot, store, { allowedApps: ['Notes'], async observe() { throw Error('unexpected observe'); },
        async perform() { throw Error('unexpected perform'); } }, ctx.universeRoot, 'shoot', { requestOptions: { boardVersion: version, configRoot } });
      if (result.status !== 'needs-recipe' || !('cell' in result) || !result.cell?.created)
        return simWorldFailure('Missing recipe did not create a request');
      const cellId = result.cell.cellId;
      const again = await shootRecipe(shot, store, { allowedApps: ['Notes'], async observe() { throw Error('unexpected observe'); },
        async perform() { throw Error('unexpected perform'); } }, ctx.universeRoot, 'shoot', { requestOptions: { boardVersion: version, configRoot } });
      if (again.status !== 'needs-recipe' || !('cell' in again) || again.cell?.created !== false || listChecklist(version).items.length !== 1)
        return simWorldFailure('Repeated request did not retain exactly one cell');
      const pulled = workNext('TC-1', { now: Date.now, version, cells: () => listChecklist(version).items,
        scopeOf: () => 'TC', lastActiveMs: () => undefined, swap: (id, input) => swapOwnerIf(version, id, input) });
      if (pulled.code !== 0 || pulled.cell.id !== cellId || listChecklist(version).items[0]?.owner !== 'TC-1')
        return simWorldFailure(JSON.stringify({ pulled, disposition: listChecklist(version).items[0]?.disposition }), 'Missing recipe request was not assigned');
      const repo = resolve(import.meta.dir, '../../../..');
      // Main moves independently of this PR: test the main snapshot merged by the repair, not a moving remote ref.
      const mergedMain = '93d2a89934290eec8e56ea6c7fab5a5af9edfa78';
      const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', mergedMain, 'HEAD'], { cwd: repo });
      if (ancestry.status === 1) return simWorldFailure('The merged main snapshot is not an ancestor of the checked-out head');
      if (ancestry.status !== 0) return simWorldFailure('Could not determine merged main snapshot ancestry');
      return { ok: true };
    } finally {
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, previousSource);
    }
  },
}];
