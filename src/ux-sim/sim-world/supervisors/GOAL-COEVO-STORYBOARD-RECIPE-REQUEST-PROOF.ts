import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { parseShotlist, policy, splitDurations, type Shot } from '../../../kit/atelier-storyboard/shotlist.js';
import { checklistDevVersion, listChecklist } from '../../../release-loop/checklist.js';
import { shootRecipe } from '../../../rtcu/recipe-shoot.js';
import { requestStoryboardRecipes, storyboardRecipeCellId } from '../../../rtcu/storyboard-recipe-request.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const baseId = 'GOAL-COEVO-STORYBOARD-RECIPE-REQUEST-PROOF';
const buildShot = (id: string, dur_s: number, capture?: Shot['capture'], action = `Action ${id}`): Shot => ({
  id, dur_s, camera: policy.template[0]![0]!, action, refs: ['prod'], takes: [], ...(capture ? { capture } : {}),
  pick: { provider: Object.keys(policy.dialects)[0]!, source: policy.shot_sources[0]!, capability: 'video.shot', model: null, est_usd: 0 },
});
const buildBoard = (shotsInput: Shot[], goal = 'Record customer onboarding flow') => {
  const parsed = parseShotlist({
    shotlist: 1, brief: { goal, seconds: policy.default_seconds, aspect: policy.aspects[0]!, photo: null, brand: null, locale: 'en' },
    elements: [{ id: 'prod', kind: 'product', refs: [] }], scenes: [{ id: 'scene_main', shots: shotsInput }],
  });
  assert(parsed.ok, `Invalid shotlist: ${parsed.ok ? '' : parsed.errors.join(', ')}`);
  return parsed.value;
};

const scenes: readonly SimWorldScenario[] = [
  {
    id: baseId,
    title: 'One storyboard requesting a missing capture recipe opens one board cell via shootRecipe',
    async run(ctx) {
      const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'sb-proof-'));
      try {
        const configRoot = join(ctx.universeRoot, 'config');
        const version = checklistDevVersion();
        const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), `sim-key-${ctx.seed}`);
        const existingKey = recipeKey('Open home', 'Notes');
        const r = { key: existingKey, goal: 'Open home', target_app: 'Notes', revision: 1,
          steps: [{ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Home' }, expect: { title: 'Home' } }], done: { title: 'Home' } };
        assert(store.save({ ...r, id: recipeId(r) }));
        const durs = splitDurations(policy.default_seconds, [1, 1, 1]);
        const missingKey = recipeKey('Export summary PDF', 'Notes');
        const missingShot = buildShot('shot_missing', durs[0]!, { recipeKey: missingKey, reasons: ['Click Export', 'Confirm PDF'] });
        const board = buildBoard([missingShot, buildShot('shot_existing', durs[1]!, { recipeKey: existingKey, reasons: ['Open Home'] }), buildShot('shot_broll', durs[2]!)]);
        const shootRes = await shootRecipe(missingShot, store, {
          allowedApps: ['Notes'], async observe() { throw new Error('no'); }, async perform() { throw new Error('no'); },
        }, root, `run-${ctx.seed}`, { requestOptions: { boardVersion: version, configRoot, briefGoal: board.brief.goal } });
        assert.equal(shootRes.status, 'needs-recipe');
        assert.equal(shootRes.modelCalls, 0);
        const summary = requestStoryboardRecipes(board, store, { boardVersion: version, configRoot });
        assert.equal(summary.requested.length, 0);
        assert.equal(summary.existing.length, 1);
        assert.equal(summary.skipped, 2);
        const items = listChecklist(version, configRoot).items;
        const expectedId = storyboardRecipeCellId(missingShot, board.brief.goal);
        assert.equal(items.length, 1);
        assert.equal(items[0]!.id, expectedId);
        assert.equal(items[0]!.source, 'storyboard-recipe-request');
        ctx.recorder.event('storyboard.recipe-request', { cellId: expectedId, count: items.length });
        return { ok: true };
      } finally { rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    id: `${baseId}-CONCURRENT-IDEMPOTENT`,
    title: 'Concurrent and repeated requests for the same storyboard produce exactly one board cell',
    async run(ctx) {
      const configRoot = join(ctx.universeRoot, 'config');
      const version = checklistDevVersion();
      const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), `sim-key-${ctx.seed}`);
      const board = buildBoard([buildShot('shot_sync', policy.default_seconds, { recipeKey: recipeKey('Sync workspace', 'Notes'), reasons: ['Sync'] })], 'Workspace sync');
      const [a, b] = await Promise.all([
        Promise.resolve().then(() => requestStoryboardRecipes(board, store, { boardVersion: version, configRoot })),
        Promise.resolve().then(() => requestStoryboardRecipes(board, store, { boardVersion: version, configRoot })),
      ]);
      assert.equal(a.requested.length + b.requested.length, 1);
      assert.equal(a.existing.length + b.existing.length, 1);
      const items = listChecklist(version, configRoot).items;
      assert.equal(items.length, 1);
      ctx.recorder.event('storyboard.recipe-request.concurrent', { cellId: items[0]!.id });
      return { ok: true };
    },
  },
  {
    id: `${baseId}-EMPTY-OVERSIZED`,
    title: 'Non-capture boards open zero cells; oversized actions and reason lists clamp safely',
    async run(ctx) {
      const configRoot = join(ctx.universeRoot, 'config');
      const version = checklistDevVersion();
      const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), `sim-key-${ctx.seed}`);
      const empty = requestStoryboardRecipes(buildBoard([buildShot('plain_1', policy.default_seconds)], 'Plain'), store, { boardVersion: version, configRoot });
      assert.equal(empty.requested.length, 0);
      assert.equal(listChecklist(version, configRoot).items.length, 0);
      const reasons = Array.from({ length: 50 }, (_, i) => `Reason ${i + 1} ${'x'.repeat(300)}`);
      const bigBoard = buildBoard([buildShot('shot_big', policy.default_seconds, { reasons }, 'A'.repeat(400))], 'G'.repeat(500));
      assert.equal(requestStoryboardRecipes(bigBoard, store, { boardVersion: version, configRoot }).requested.length, 1);
      const items = listChecklist(version, configRoot).items;
      assert.equal(items.length, 1);
      assert(items[0]!.title.length <= 120);
      assert(items[0]!.body?.includes('(+18 more reasons truncated)'));
      ctx.recorder.event('storyboard.recipe-request.oversized', { cellId: items[0]!.id, titleLen: items[0]!.title.length });
      return { ok: true };
    },
  },
];

// No child processes are spawned: setsid, double-fork, sync-busy, reaper, windows, inherited-fd are n/a.
export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  ...scene,
  async run(ctx) {
    try { return await scene.run(ctx); }
    catch (error) { return error instanceof assert.AssertionError ? simWorldFailure(error.message, scene.title) : (() => { throw error; })(); }
  },
}));
