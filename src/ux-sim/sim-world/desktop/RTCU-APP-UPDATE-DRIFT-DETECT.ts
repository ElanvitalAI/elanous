import facts from '../../worlds/browser-fleet-facts.yaml';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type RecipeDriver, type RecipePlanner } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { simWorldScenarios as safety } from './rtcu-demo-scene-6-sim-green.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Observation: actual reaction rows. Judgment: one revalidation per drift, no guessed input.
// Recovery: dry-run replacement or a failed plan retained for review. No physical device is driven.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-APP-UPDATE-DRIFT-DETECT',
  title: 'App update drift revalidates once and preserves dry-run safety',
  async run(ctx) {
    let title = 'Before update', label = 'Open', done = false, empty = false;
    let plans = 0, clock = 0;
    const actions: string[] = [];
    const driver: RecipeDriver = {
      mode: 'dry-run',
      async observe() { return { app: 'SyntheticApp', title: done ? 'Done' : title,
        elements: done ? [] : [{ layer: 'ax', role: 'button', name: label, box: { x: ctx.seed, y: 0, w: 2, h: 2 } }] }; },
      async perform(_line, step) { actions.push(step.target.name); done = true; },
    };
    const planner: RecipePlanner = async request => {
      plans++;
      if (plans > 1) assert.ok(request.from, 'Revalidation must carry the mismatched screen');
      return { ok: true, lines: empty ? [] : [`click ${ctx.seed + 1} 1`] };
    };
    const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), `synthetic-signing-key-${ctx.seed}`);
    const run = () => runWithRecipe({ goal: 'Open the synthetic document', target_app: 'SyntheticApp' },
      { store, driver, planner, now: () => clock++, scenario: ctx.scenarioId });
    try {
      const first = await run();
      assert.equal(first.recipeSaved, true);
      done = false;
      assert.equal((await run()).modelCalls, 0);
      done = false;
      title = 'After update'; label = 'Open document';
      const before = plans;
      const drift = await run();
      assert.equal(drift.path, 'replan');
      assert.equal(drift.mismatch?.why, 'screen title differs');
      assert.equal(drift.outcome, 'done');
      assert.equal(plans - before, 1);
      assert.equal(drift.modelCalls, 1);
      assert.equal(drift.recipe?.revision, first.recipe!.revision + 1);
      assert.equal(store.reactions().at(-1)?.mismatches, 1);
      assert.equal(store.reactions().at(-1)?.repair?.action, 'replanned');
      ctx.recorder.event('rtcu.update.revalidated', { revalidations: plans - before, revision: drift.recipe!.revision });
      // Empty re-plan after another unexpected screen must never execute a guessed step.
      done = false; title = 'Unexpected screen'; empty = true;
      const performed = actions.length;
      const rejected = await run();
      assert.equal(rejected.path, 'replan');
      assert.equal(rejected.outcome, 'failed');
      assert.equal(rejected.modelCalls, 1);
      assert.equal(actions.length, performed);
      assert.equal(store.reactions().at(-1)?.repair?.action, 'review-required');
      ctx.recorder.event('rtcu.update.empty-plan', { outcome: rejected.outcome, actions: actions.length - performed });
      const attempts: string[] = [], executions: string[] = [];
      await runScenario({ root: ctx.universeRoot, store: winStore(ctx.universeRoot, () => 'b'.repeat(40)),
        pr: ctx.seed + 10, head: 'a'.repeat(40), scenario: 'first-run-no-wsl',
        hosts: facts.browser_hosts.map((host: string) => ({ host, tags: ['os:windows', 'role:win-test'], roles: [],
          hq: false, paid: false, paidApproved: false, health: 'healthy' as const })),
        transport(host: string) { return {
          async probe() { attempts.push(host); if (host === facts.browser_hosts[0]) throw Error('synthetic host lost'); },
          async deploy() {},
          async *run() { executions.push(host); yield JSON.stringify({ id: 'install', result: 'needs-human', ms: 0 }); },
          async stop() { return true; },
          async fetch() {},
        }; },
      });
      assert.deepEqual(attempts, facts.browser_hosts);
      assert.deepEqual(executions, [facts.browser_hosts[1]]);
      ctx.recorder.event('rtcu.update.host-failover', { attempts, executions });
      // Real scenario-runner draft persistence, unavailable-host continuation, and remote-consent authorization.
      return await safety[0]!.run(ctx);
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
