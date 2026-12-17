import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { defaultRecipeDir, findRecipes, readRecipeBook } from '../../../kit/recipe-book/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The first repair in each family supplies the single recipe/1 device.evidence path.
const repairs = [
  ['L-LAND-DECIDE-REMOTE-FACTS', 'TRAIN-MANAGER', [[44989, 'graphs/policies/land-train.yaml']],
    ['gh not found', 'decide-facts-worker', 'land-facts']],
  ['L-TICK-PHASE-OVERRUN', 'TRAIN-MANAGER', [[45069, 'src/land-graph/main-cell-link.ts'],
    [45044, 'src/land-graph/land-graph.ts'], [45042, 'src/kit/feature-overlap/policy.yaml']],
    ['timed out after 2700000 ms', 'timed out after 1800000 ms', 'reconcileReads', 'cell-link-state', 'feature-overlap.hot-split']],
  ['L-HAND-RECEIPT-NOT-AT-HQ', 'GATE-DESK', [[45049, 'src/kit/work-pull/pregate-receipt-deliver.ts']],
    ['receipt-not-delivered', 'receipt-refused', 'PREGATE_RECEIPT_KPI']],
  ['L-REPAIR-LANE-NEEDS-REBUILD', 'TRAIN-MANAGER', [[45057, 'src/kit/smart-merge/repair-lane.ts']],
    ['repair-lane-conflict', 'repair lane: needs-rebuild', 'needs-rebuild']],
  ['L-SHARD-HOST-COLD', 'TRAIN-MANAGER', [[45079, 'src/land-graph/train/live.ts']],
    ['slots full: 0 tsc', 'train.shard-cold-bench', 'unmeasured']],
  ['L-STALE-HEAD-HOTLOOP', 'TRAIN-MANAGER', [[45080, 'src/land-graph/train/green-intake.ts']],
    ['remote head mismatch', 'stale-head', 'train.green-intake-skip']],
  ['L-DOCTOR-BRAIN-TIMEOUT', 'COS', [[45024, 'src/kit/bottleneck-doctor/index.ts']],
    ['ended at brain', 'brain-failed', 'tick-incomplete']],
  ['L-ACTUATOR-RESERVE-DEFERRED', 'GUARDIAN', [[45032, 'graphs/policies/trigger-registry.yaml']],
    ['reached for ordinary runs', '빈 후보 호스트 없음']],
  ['L-ORPHAN-SIM-CHILD', 'GUARDIAN', [[45097, 'src/kit/immune/t-killer.ts'],
    [45100, 'src/ux-sim/sim-world/scene-children.ts'], [45091, 'src/kit/homeostasis/scene-respawn-sidecar.ts']],
    ['orphan-sim-child', 'host-census', 'kernel.scene-children-reaped', 'scene-respawn-sidecar', 'hq lease status']],
  ['L-LLM-WINDOW-RESET-LAG', 'GUARDIAN', [[45104, 'src/kit/resource-facts/llm-window-reset.ts']],
    ['llm.window.reset', 'used-drop']],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORGAN-SELF-HEAL-RECIPES-1210',
  title: 'Each December 10 repair signal finds its owning organ and repaired device first',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'graphs', 'recipes');
    cpSync(defaultRecipeDir(), dir, { recursive: true });
    const book = readRecipeBook(dir);
    if (book.errors.length) return simWorldFailure(book.errors.join('\n'));
    let queries = 0;
    for (const [id, owner, files, signals] of repairs) {
      const card = book.recipes.find(r => r.id === id);
      if (!card || card.file !== id + '.yaml' || card.owner !== owner || card.device.state !== 'present') {
        return simWorldFailure(`${id}: expected a present device owned by ${owner}, got ${card?.owner} / ${card?.device.state}`);
      }
      for (const [pr, path] of files) {
        const named = pr === files[0][0] ? card.device.evidence === path : card.device.name.includes(path);
        if (!named || !card.source.refs.includes('#' + pr) || !existsSync(join(defaultRecipeDir(), '../..', path))) {
          return simWorldFailure(`${id}: missing repair evidence for #${pr} in ${path}`);
        }
      }
      for (const signal of signals) {
        const first = findRecipes(book, signal)[0]?.recipe;
        ctx.recorder.event('recipe.find', { signal, first: first?.id, owner: first?.owner });
        if (first?.id !== id || !first.signals.some(s => s.match === signal)) {
          return simWorldFailure(`${signal}: expected ${id} first with this signal, got ${first?.id}`);
        }
        queries++;
      }
    }
    ctx.recorder.event('simkit.metric', { queries, errors: book.errors.length });
    return { ok: true };
  },
}];
