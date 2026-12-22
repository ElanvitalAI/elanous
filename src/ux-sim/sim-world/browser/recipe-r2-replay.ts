import assert from 'node:assert/strict';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { browserBridgeAction } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import { BrowserActionError } from '../../../browser-shared/browser-agent-actions.js';
import { createRecipeStore, recipeId, recipeKey, type Recipe, type RecipeStep } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { recipeToWeave, weaveToRecipe } from '../../../rtcu/recipe-weave.js';
import { browserFactsFromOutput, browserWidget } from '../../../../apps/pwa/src/lib/browser-activity.js';
import type { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-RECIPE-R2-MODEL-ZERO-REPLAY',
  title: 'A demonstrated portal recipe replays row four as r2 with LLM 0',
  async run(ctx) {
    const runId = `portal-${ctx.seed}`;
    const origin = new URL(`https://${ctx.world}.invalid`).origin;
    const key = randomBytes(32).toString('hex');
    const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), key);
    const goal = 'Submit the prepared expense row';
    const clicks: string[] = [];
    let title = 'Expense', changed = false, plans = 0;
    const oldSubmit = 'submit', newSubmit = `submit-${ctx.seed}`;
    const step = (name: string): RecipeStep => ({ verb: 'click', target: { layer: 'dom', role: 'button', name }, expect: { title: 'Expense' } });
    const pane: Pick<BrowserPane, 'agentAction'> = {
      async agentAction(action, args) {
        if (action === 'state') return { url: origin, title };
        assert.equal(action, 'click');
        const name = String(args.selector).slice(10, -2);
        if (name === oldSubmit && changed) throw new BrowserActionError('not-found', 'Missing target');
        assert.ok(['prepare', changed ? newSubmit : oldSubmit].includes(name));
        clicks.push(name);
        if (name !== 'prepare') title = 'Receipt';
        return { clicked: args.selector };
      },
    };
    const save = (steps: readonly RecipeStep[], revision: number): Recipe => {
      const body = { key: recipeKey(goal, origin), goal, target_app: origin, steps, revision, done: { title: 'Receipt' } };
      assert.ok(store.save({ ...body, id: recipeId(body) }));
      // Wire recipes carry the recipe@1 screen header (BROWSER-RECIPE-KIND-UNIFY); load() returns the bare body.
      return { schema: 'recipe@1', kind: 'screen', ...store.load(body.key)! } as Recipe;
    };
    // Synthetic human demonstration, through the same pane actions used by replay.
    for (const name of ['prepare', oldSubmit]) await pane.agentAction('click', { selector: `[data-el="${name}"]` });
    const r1 = save(clicks.map(step), 1);
    ctx.recorder.event('person.demonstrated', { runId, recipeId: r1.id });
    const reset = () => { clicks.length = 0; title = 'Expense'; };
    const run = (recipe: unknown, repair?: (r: Recipe, at: number) => Promise<unknown>) =>
      browserBridgeAction(pane, 'recipe', { recipe: JSON.stringify(recipe), runId }, {
        ledgerRoot: ctx.universeRoot, signedReplay: { signingKey: async () => key, repair },
      });
    for (let row = 1; row <= 3; row++) {
      reset();
      assert.equal((await run(r1)).outcome, 'done');
      assert.deepEqual(clicks, ['prepare', oldSubmit]);
    }
    changed = true;
    reset();
    let r2: Recipe | undefined;
    const repaired = await run(r1, async (r, at) => {
      plans++;
      assert.equal(at, 1);
      assert.deepEqual(clicks, ['prepare']);
      r2 = save([r.steps[0]!, step(newSubmit)], 2);
      ctx.recorder.event('person.corrected', { runId, step: at, recipeId: r2.id });
      return r2;
    });
    assert.equal(repaired.outcome, 'done');
    assert.deepEqual(clicks, ['prepare', newSubmit]);
    assert.deepEqual(repaired.replay, { runId, revision: 2, modelCalls: 1 });
    assert.equal(plans, 1);
    assert.ok(r2);
    assert.equal(weaveToRecipe(recipeToWeave(r2), key).sig, r2.sig);
    assert.throws(() => weaveToRecipe(recipeToWeave(r2!).replace(newSubmit, 'edited'), key));
    reset();
    const fourth = await run(r2, async () => { plans++; throw Error('Replay must not plan'); });
    assert.equal(fourth.outcome, 'done');
    assert.deepEqual(fourth.replay, { runId, revision: 2, modelCalls: 0 });
    assert.equal(plans, 1);
    assert.deepEqual(clicks, ['prepare', newSubmit]);
    const facts = browserFactsFromOutput(fourth, 0)!;
    assert.equal(facts.recipeBadge, 'r2 · LLM 0');
    const widget = browserWidget([{ kind: 'tool_use', id: runId, name: 'desktop_browser_recipe', args: {}, status: 'done', browser: facts }], false, 0);
    assert.deepEqual(widget?.chips, ['r2 · LLM 0']);
    ctx.recorder.event('recipe.replayed', { runId, ...fourth.replay as object, badge: facts.recipeBadge });
    reset();
    const tampered = await run({ ...r2, sig: '0'.repeat(64) });
    assert.equal(tampered.outcome, 'rejected');
    assert.deepEqual(clicks, []);
    assert.equal(browserFactsFromOutput(tampered, 0), null);
    reset();
    const secret = await run(r1, async r => save([r.steps[0]!, step('password')], 2));
    assert.equal(secret.outcome, 'rejected');
    assert.deepEqual(clicks, ['prepare']);
    assert.equal(browserFactsFromOutput(secret, 0), null);
    reset();
    const unrelated = await run(r1, async () => save([step('other'), step(newSubmit)], 2));
    assert.equal(unrelated.outcome, 'rejected');
    assert.deepEqual(clicks, ['prepare']);
    reset();
    const handoff = await run(r1);
    assert.equal(handoff.outcome, 'needs-human');
    assert.deepEqual(clicks, ['prepare']);
    assert.equal(browserFactsFromOutput(handoff, 0), null);
    return { ok: true };
  },
}];
