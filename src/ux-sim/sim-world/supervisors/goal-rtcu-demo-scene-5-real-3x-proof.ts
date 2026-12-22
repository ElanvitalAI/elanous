import { join } from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { rehearseRecipe } from '../../../rtcu/recipe-rehearsal.js';
import { createRecipeStore, runWithRecipe, type RecipeRunDeps } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { type SimWorldScenario } from '../types.js';
import { supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { screenLedger } from '../desktop/rtcu-native-execute-through-gate.js';
import { permissions, winHelper } from '../desktop/GOAL-RTCU-WIN-PRODUCT-CALLER-WIRE-PROOF.js';

const id = 'GOAL-RTCU-DEMO-SCENE-5-REAL-3X-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Three native recipe receipts in sequence; failure ends the series',
  async run(ctx) {
    const root = ctx.universeRoot;
    const runId = [id, ctx.engine, ctx.seed].join('-');
    const store = createRecipeStore(join(root, 'recipes'), 'scene-key');
    const ledger = screenLedger(join(root, 'screen.jsonl'));
    const { host, session } = supervisedBrain(root);
    const app = session.targetApp;
    const request = { goal: 'Open settings', target_app: app };
    const signer = 'A'.repeat(40);
    let title = 'Home', pin = signer, ignored = false, loads = 0, clock = 0, approved = '';
    const windows: NonNullable<RecipeRunDeps['windows']> = {
      runId, allowedApps: [app], signal: new AbortController().signal,
      async approve(card) { return card.recipeId === approved; },
      host: { ...host, brain: host.bind, ledger: ledger.writer, windows: {
        spawnWin: () => winHelper({ secure: false, elevated: false }), winPermissions: permissions,
        executionParts: () => ({ ledger: { canWrite: () => true }, supervisor: host.supervisor, inputEngine: session }),
      } },
      runtime: { signer, modulePath: 'C:\\Runtime\\UIAutomationClient.dll', probe: {
        env: { ProgramFiles: 'C:\\Programs' },
        run(_file, args, env) {
          const script = args.at(-1)!;
          if (script.includes('$PSVersionTable')) return { code: 0, stdout: '7.5.0' };
          if (!script.includes('Add-Type')) return { code: 0, stdout: pin };
          loads++;
          if (!script.includes('InvokePattern]::Pattern).Invoke()') || !script.includes('$window.Current.Name |')
            || JSON.parse(env!.ELN_UIA_TARGET!).button !== 'Settings') throw Error('Unexpected API');
          clock += 4;
          if (!ignored) title = 'Settings page';
          return { code: 0, stdout: JSON.stringify(title) };
        },
      } },
    };
    const deps: RecipeRunDeps = { store, scenario: id, windows, now: () => clock,
      planner: async () => ({ ok: true, lines: ['click 5 5'] }),
      driver: { mode: 'dry-run', async observe() { return { app, title, elements: [
        { layer: 'ax', role: 'button', name: 'Settings', box: { x: 0, y: 0, w: 10, h: 10 } }] }; },
        async perform() { clock += 35; title = 'Settings page'; } },
    };
    const first = await runWithRecipe(request, deps);
    assert(first.promotion);
    approved = first.promotion.recipeId;
    const native = { ...deps, driver: { ...deps.driver, mode: 'drive' } };
    const input = { request, deps: native, root: join(root, 'rehearsals'), head: 'a'.repeat(40), universe: 'test' as const,
      async prepare() { title = 'Home'; } };
    const good = await rehearseRecipe(input);
    assert.equal(good.status, 'pass');
    assert.equal(good.universe, 'test'); // A synthetic replay is never a hardware receipt.
    assert.equal(good.attempts.length, 3);
    assert.equal(loads, 3);
    assert.equal(new Set(good.attempts.map(r => r.runId)).size, 3);
    assert.deepEqual(ledger.rows.map(r => r.phase), ['begin', 'applied', 'begin', 'applied', 'begin', 'applied']);
    assert(good.attempts.every(r => r.reaction?.method && r.reaction.modelCalls === 0));
    const persisted = JSON.parse(readFileSync(join(input.root, good.seriesId, 'summary.json'), 'utf8'));
    assert.deepEqual(persisted, good);
    assert.deepEqual(readdirSync(join(input.root, good.seriesId)).sort(),
      ['attempt-1.json', 'attempt-2.json', 'attempt-3.json', 'started.json', 'summary.json']);

    // Ignored input at the real UIA boundary breaks the streak on attempt two.
    const before = loads;
    const broken = await rehearseRecipe({ ...input, async prepare(attempt) { title = 'Home'; ignored = attempt === 2; } });
    assert.equal(broken.status, 'fail');
    assert.deepEqual(broken.attempts.map(r => r.status), ['pass', 'fail']);
    assert.equal(loads - before, 2);
    assert.equal(ledger.rows.at(-1)?.phase, 'unknown');
    ignored = false;
    const repaired = await rehearseRecipe(input);
    assert.equal(repaired.status, 'pass');
    assert.equal(repaired.attempts.length, 3); // No credit from the failed series.
    assert.notEqual(repaired.seriesId, good.seriesId);

    approved = '';
    const deniedLoads = loads;
    const denied = await rehearseRecipe(input);
    assert.equal(denied.status, 'fail');
    assert.equal(denied.attempts.length, 1);
    assert.equal(loads, deniedLoads);
    await assert.rejects(() => rehearseRecipe({ ...input, deps }), /Native replay/);
    const missingReceipt = { ...native, store: { ...store, appendReaction() {} } };
    approved = first.promotion.recipeId;
    assert.equal((await rehearseRecipe({ ...input, deps: missingReceipt })).status, 'fail');
    const preparation = await rehearseRecipe({ ...input, async prepare() { throw Error('Synthetic device unavailable'); } });
    assert.equal(preparation.status, 'fail');
    assert.equal(preparation.attempts.length, 1);
    ctx.recorder.event('rtcu.rehearsal', { universe: 'test', good, broken, repaired, denied, preparation,
      processLifecycle: 'n/a: no process lifecycle changes; existing native host owns its processes' });
    return { ok: true };
  },
}];
