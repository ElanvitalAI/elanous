// GOAL-MAIN-TYPES-EFA99F940AA8-PROOF — All desktop SimWorld contexts provide the required product reader.
import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { createDesktopScenarioContext } from '../desktop/sim-scenario-context.js';
import { simWorldScenarios as rustUserPath } from '../desktop/win-rust-user-path-expand-sz.js';
import { simWorldScenarios as previousCleanup } from '../desktop/win-self-update-prev-cleanup.js';
import { simWorldScenarios as powershellUpdate } from '../desktop/win-self-update-ps1.js';
import { simWorldScenarios as win32Update } from '../desktop/win-self-update-tests-win32.js';
import { simWorldScenarios as shellAdapter } from '../desktop/win-shell-adapter-repair.js';

const scenarios: readonly SimWorldScenario[] = [
  ...rustUserPath,
  ...previousCleanup,
  powershellUpdate[0]!,
  ...win32Update,
  ...shellAdapter,
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-EFA99F940AA8-PROOF',
  title: 'All desktop SimWorld contexts provide the required product reader',
  async run(ctx) {
    const productSource = ctx.readProduct('src/cli/self-update.ts');
    assert.equal(productSource.includes('relinkInstallCurrent'), true);
    for (const scenario of scenarios) {
      const scenarioContext = createDesktopScenarioContext(scenario.id, ctx.recorder, ctx.readProduct);
      assert.equal(typeof scenarioContext.readProduct, 'function', scenario.id);
      const result = await scenario.run({ ...scenarioContext, universeRoot: ctx.universeRoot });
      assert.equal(result.ok, true, scenario.id);
      ctx.recorder.event('main-types.context.complete', { scenario: scenario.id });
    }
    return { ok: true };
  },
}];
