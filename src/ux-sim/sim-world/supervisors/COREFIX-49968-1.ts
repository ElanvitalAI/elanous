import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRecipeStore } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { feedPolicy, runOfficeQaFarm, type OfficeClone, type OfficeRecipe, type WalkRow } from '../../../office-qa/installer-walk.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type StallTarget = 'guard' | 'emit';

async function runTimeoutStallCase(ctx: SimWorldScenarioContext, stallTarget: StallTarget) {
  const realSetTimeout = globalThis.setTimeout;
  const events: string[] = [];
  const emitted: WalkRow[] = [];
  let inAutoUpdate = false;
  let terminalEmitted = false;
  let lateActivityAfterResult = false;
  let lateWaitAfterResult = false;

  const delay = (ms: number) => new Promise<void>(resolve => { realSetTimeout(resolve, ms); });

  (globalThis as { setTimeout: typeof setTimeout }).setTimeout = ((
    fn: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => realSetTimeout(fn, ms === feedPolicy.timeoutMs ? 5 : ms, ...args)) as typeof setTimeout;

  try {
    const store = createRecipeStore(join(ctx.universeRoot, `stall-${stallTarget}`), 'synthetic-signing-key');
    let position = 0;
    const clone: OfficeClone = {
      handle: `stall-${stallTarget}`,
      targetApp: 'Fixture',
      stopped: () => false,
      secureDesktop: async () => {
        if (inAutoUpdate) {
          events.push('guard:start');
          if (terminalEmitted) lateActivityAfterResult = true;
          if (stallTarget === 'guard') await delay(25);
          events.push('guard:end');
          if (terminalEmitted) lateActivityAfterResult = true;
        }
        return false;
      },
      verdict: async () => 'allow',
      capture: async (recipe, step) => `${stallTarget}/${recipe}/${step}`,
      feedReady: async () => {
        events.push('feedReady');
        if (terminalEmitted) lateActivityAfterResult = true;
        return false;
      },
      wait: async () => {
        events.push('wait');
        if (terminalEmitted) lateActivityAfterResult = true;
      },
      emit: async row => {
        if (row.recipe === 'onboarding' && row.event === 'result') {
          inAutoUpdate = true;
        }
        if (row.recipe === 'auto-update' && row.event === 'wait') {
          events.push('emit:wait:start');
          if (stallTarget === 'emit') await delay(25);
          events.push('emit:wait:end');
          if (terminalEmitted) lateWaitAfterResult = true;
        }
        if (row.recipe === 'auto-update' && row.event === 'result') {
          events.push(`emit:result:${row.reason}`);
          terminalEmitted = true;
        }
        emitted.push(row);
      },
      deps(recipe: OfficeRecipe) {
        position = 0;
        inAutoUpdate = recipe === 'auto-update';
        return {
          store,
          now: () => 0,
          scenario: `${stallTarget}/${recipe}`,
          planner: async () => ({ ok: true, lines: ['click 5 5'] }),
          driver: {
            mode: 'dry-run',
            async observe() {
              const name = `${recipe}-${position}`;
              return {
                app: 'Fixture',
                title: position === 1 ? 'Complete' : 'Setup',
                elements: position === 1
                  ? []
                  : [{ layer: 'api' as const, role: 'button', name, box: { x: 0, y: 0, w: 10, h: 10 } }],
              };
            },
            async perform() { position++; },
          },
        };
      },
    };

    const [results] = await runOfficeQaFarm([clone]);
    // Give any leaked background poll work time to settle so we catch post-return activity.
    await delay(40);

    assert.ok(results);
    const last = results.at(-1);
    assert.equal(last?.recipe, 'auto-update');
    assert.equal(last?.reason, 'update-feed-timeout');
    assert.equal(lateActivityAfterResult, false, `poll work ran after terminal result (${stallTarget}): ${events.join(', ')}`);
    assert.equal(lateWaitAfterResult, false, `wait receipt completed after terminal result (${stallTarget}): ${events.join(', ')}`);
    assert.equal(
      emitted.findIndex(r => r.recipe === 'auto-update' && r.event === 'result'),
      emitted.length - 1,
      `terminal result must be the final receipt (${stallTarget})`,
    );
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49968-1',
  title: 'Feed timeout cancels and joins in-flight guard and emit before terminal result',
  async run(ctx) {
    try {
      await runTimeoutStallCase(ctx, 'guard');
      await runTimeoutStallCase(ctx, 'emit');
      ctx.recorder.event('office-qa.timeout-join', { verified: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
