// Main already signs and verifies recipes. This scene proves rejection through the
// real store, replay runner and playback entry; only the screen and planner are fake.
import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createRecipeStore, recipeId, recipeKey, runWithRecipe, type RecipeDriver,
} from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { shootRecipe } from '../../../rtcu/recipe-shoot.js';
import type { Shot } from '../../../kit/atelier-storyboard/shotlist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-RECIPE-SIGN-VERIFY',
  title: 'Signed recipes reject tampering before playback',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'recipes');
    const store = createRecipeStore(dir, 'synthetic-scene-signing-key');
    const request = { goal: 'Open the fixture note', target_app: 'FixtureNotes' };
    const key = recipeKey(request.goal, request.target_app);
    const file = join(dir, `${key}.json`);
    let opened = false;
    let observes = 0;
    let plans = 0;
    const performed: string[] = [];
    const driver: RecipeDriver = {
      mode: 'dry-run',
      async observe() {
        observes += 1;
        return { app: 'FixtureNotes', title: opened ? 'Opened' : 'Ready', elements: opened ? [] : [
          { layer: 'ax', role: 'button', name: 'Open', box: { x: 0, y: 0, w: 10, h: 10 } },
        ] };
      },
      async perform(line) { performed.push(line); opened = true; },
    };
    const deps = { store, driver, now: () => 0, scenario: ctx.scenarioId,
      planner: async () => { plans += 1; return { ok: true as const, lines: ['click 5 5'] }; } };
    const first = await runWithRecipe(request, deps);
    deepStrictEqual([first.outcome, first.path, first.recipeSaved, plans], ['done', 'model', true, 1]);
    const signed = JSON.parse(readFileSync(file, 'utf8'));
    match(signed.sig, /^[0-9a-f]{64}$/);
    opened = false;
    const second = await runWithRecipe(request, deps);
    deepStrictEqual([second.outcome, second.path, second.modelCalls, plans], ['done', 'recipe', 0, 1]);
    deepStrictEqual(performed, ['click 5 5', 'click 5 5']);
    ctx.recorder.event('rtcu.signature.valid-replay', { outcome: second.outcome, modelCalls: second.modelCalls, plans });

    const shot: Shot = {
      id: 'signed-playback', dur_s: 1, camera: { move: 'static', lens: 'normal', framing: 'screen' },
      action: 'Open the fixture note', refs: [], takes: [],
      pick: { provider: 'fixture', source: 'subscription', capability: 'video.shot', model: null, est_usd: null },
      capture: { recipeKey: key, reasons: ['Open the note'] },
    };
    // Keep a structurally valid body and recompute its public ID: rejection must
    // still come from signature verification, not an out-of-date content ID.
    const changed = structuredClone(signed);
    changed.done.title = 'Tampered completion';
    changed.id = recipeId(changed);
    const badSignature = { ...signed, sig: (signed.sig[0] === '0' ? '1' : '0') + signed.sig.slice(1) };
    for (const [name, recipe] of [['changed-body', changed], ['damaged-signature', badSignature]] as const) {
      writeFileSync(file, JSON.stringify(recipe));
      equal(store.load(key), null);
      opened = false;
      observes = 0;
      performed.length = 0;
      let fallbackCalls = 0;
      const refused = await runWithRecipe(request, { ...deps, planner: async () => {
        fallbackCalls += 1;
        // The existing dry-run fallback may request a NEW plan. It must never
        // execute any cached step before doing so; no new plan is supplied here.
        deepStrictEqual([observes, performed.length], [0, 0]);
        return { ok: false, reason: 'No new plan supplied' };
      } });
      deepStrictEqual([refused.outcome, refused.path, refused.lines, fallbackCalls], ['failed', 'model', [], 1]);
      deepStrictEqual([observes, performed.length], [0, 0]);
      let deviceCalls = 0;
      const playback = await shootRecipe(shot, store, {
        allowedApps: ['FixtureNotes'],
        async observe() { deviceCalls += 1; throw Error('Invalid recipe reached the playback device'); },
        async perform() { deviceCalls += 1; throw Error('Invalid recipe started playback'); },
      }, ctx.universeRoot, name);
      deepStrictEqual(playback, { status: 'needs-recipe', modelCalls: 0 });
      equal(deviceCalls, 0);
      ctx.recorder.event('rtcu.signature.rejected-before-playback', {
        case: name, status: playback.status, modelCalls: playback.modelCalls, deviceCalls,
        observes, performed: performed.length,
      });
    }
    return { ok: true };
  },
}];
