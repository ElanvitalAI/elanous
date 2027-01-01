import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey } from '../graph-runner/capability-providers/computer-use-recipe.js';
import { parseShotlist, policy, splitDurations, type Shot } from '../kit/atelier-storyboard/shotlist.js';
import { checklistDevVersion, listChecklist } from '../release-loop/checklist.js';
import { shootRecipe } from './recipe-shoot.js';
import { requestRecipeCellForShot, requestStoryboardRecipes, storyboardRecipeCellId } from './storyboard-recipe-request.js';
import { runSimKit } from '../ux-sim/simkit/run.js';

const baseShot = (id: string, dur_s: number, capture?: Shot['capture']): Shot => ({
  id, dur_s, camera: policy.template[0]![0]!, action: `Action for ${id}`, refs: ['prod'], takes: [],
  ...(capture ? { capture } : {}),
  pick: { provider: Object.keys(policy.dialects)[0]!, source: policy.shot_sources[0]!, capability: 'video.shot', model: null, est_usd: 0 },
});

test('missing recipe request is claimable and landing checks same-head evidence', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-54669-'));
  try {
    const { receipt } = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-54669-PROOF', seeds: [1], engine: 'both',
      isolate: 'inline', parent, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(receipt.why).toEqual([]);
    expect(receipt.verdict).toBe('green');
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-54669-PROOF']);
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);

const makeBoard = (shotsInput: Shot[], goal = 'Show the export flow') => {
  const parsed = parseShotlist({
    shotlist: 1, brief: { goal, seconds: policy.default_seconds, aspect: policy.aspects[0]!, photo: null, brand: null, locale: 'en' },
    elements: [{ id: 'prod', kind: 'product', refs: [] }], scenes: [{ id: 'scene1', shots: shotsInput }],
  });
  if (!parsed.ok) throw new Error(`Invalid shotlist: ${parsed.errors.join(', ')}`);
  return parsed.value;
};

describe('COEVO-STORYBOARD-RECIPE-REQUEST', () => {
  test('one storyboard capture shot without a recipe opens one board cell idempotently', () => {
    const root = mkdtempSync(join(tmpdir(), 'sb-req-'));
    try {
      const store = createRecipeStore(join(root, 'recipes'), 'test-signing-key');
      const configRoot = join(root, 'config');
      const version = checklistDevVersion();
      const missingKey = recipeKey('Export report', 'Notes');
      const durs = splitDurations(policy.default_seconds, [1, 1]);
      const board = makeBoard([baseShot('capture_missing', durs[0]!, { recipeKey: missingKey, reasons: ['Click Export'] }), baseShot('broll', durs[1]!)]);
      const first = requestStoryboardRecipes(board, store, { boardVersion: version, configRoot });
      expect(first.requested).toHaveLength(1);
      expect(first.skipped).toBe(1);
      const cellId = first.requested[0]!.cellId;
      expect(cellId).toBe(storyboardRecipeCellId(board.scenes[0]!.shots[0]!, board.brief.goal));
      const items = listChecklist(version, configRoot).items;
      expect(items).toHaveLength(1);
      expect(items[0]!.source).toBe('storyboard-recipe-request');
      expect(items[0]!.disposition).toBeUndefined();
      expect(items[0]!.contract?.core[0]?.proof.status).toBe('new');
      expect(items[0]!.contract?.live_proof).toEqual([{ kind: 'server', what: 'Verify the signed recipe for shot capture_missing in its actual store' }]);
      expect(items[0]!.body).toContain(missingKey);
      const second = requestStoryboardRecipes(board, store, { boardVersion: version, configRoot });
      expect(second.requested).toHaveLength(0);
      expect(second.existing[0]!.cellId).toBe(cellId);
      expect(listChecklist(version, configRoot).items).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('shootRecipe opens a board cell when the recipe is missing and skips when present', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sb-shoot-req-'));
    try {
      const store = createRecipeStore(join(root, 'recipes'), 'test-signing-key');
      const configRoot = join(root, 'config');
      const version = checklistDevVersion();
      const missingShot = baseShot('shot_missing', policy.default_seconds, { reasons: ['Open settings'] });
      const host = { allowedApps: ['Notes'], async observe() { throw new Error('no'); }, async perform() { throw new Error('no'); } };
      const res = await shootRecipe(missingShot, store, host, root, 'run-1', { requestOptions: { boardVersion: version, configRoot, briefGoal: 'Open settings' } });
      expect(res.status).toBe('needs-recipe');
      expect(res.modelCalls).toBe(0);
      expect('cell' in res && res.cell?.created).toBe(true);
      expect(listChecklist(version, configRoot).items).toHaveLength(1);
      const savedKey = recipeKey('Saved goal', 'Notes');
      const recipe = { key: savedKey, goal: 'Saved goal', target_app: 'Notes', revision: 1,
        steps: [{ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Go' }, expect: { title: 'Home' } }], done: { title: 'Done' } };
      expect(store.save({ ...recipe, id: recipeId(recipe) })).toBe(true);
      expect(requestRecipeCellForShot(baseShot('shot_present', policy.default_seconds, { recipeKey: savedKey, reasons: ['Go'] }), store, { boardVersion: version, configRoot })).toEqual({ status: 'has-recipe', recipeKey: savedKey });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
