import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SimWorldRecorder, SimWorldScenario } from '../types.js';
import { simWorldScenarios as adapterScenarios } from '../desktop/win-shell-adapter.js';
import { simWorldScenarios as cliScenarios } from '../desktop/win-shell-migrate-cli.js';
import { simWorldScenarios as runnerScenarios } from '../desktop/win-shell-migrate-runners.js';
import { simWorldScenarios as signinScenarios } from '../desktop/win-signin-wait-no-cancel.js';
import { simWorldScenarios as tgzScenarios } from '../desktop/win-tgz-gnu-pax.js';

const proofCases: readonly [SimWorldScenario, readonly string[]][] = [
  [adapterScenarios[0]!, ['shell.adapter.policy', 'shell.adapter.selection']],
  [adapterScenarios[1]!, ['shell.adapter.edges']],
  [cliScenarios[0]!, ['shell.cli']],
  [cliScenarios[1]!, ['shell.cli.edges']],
  [runnerScenarios[0]!, ['shell.graph.stop']],
  [runnerScenarios[1]!, ['shell.graph.posix', 'shell.graph.posix']],
  [signinScenarios[0]!, ['signin.cancel']],
  [signinScenarios[1]!, ['signin.edges']],
  [tgzScenarios[0]!, ['tgz.installed']],
  [tgzScenarios[1]!, ['tgz.rejected']],
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-0C3407F24C5F-PROOF',
  title: 'Desktop scenario contexts satisfy the product reader contract',
  async run(ctx) {
    const product = ctx.readProduct('package.json');
    assert.equal(product.includes('"name"'), true);
    let failedRead = false;
    try { ctx.readProduct('missing-main-types-proof.txt'); }
    catch (error) {
      failedRead = true;
      assert.equal(String(error).includes('existing file'), true);
      assert.equal(/(?:0|passed|done)/i.test(String(error)), false);
    }
    assert.equal(failedRead, true);
    for (const file of [
      'win-shell-adapter.sim.test.ts',
      'win-shell-migrate-cli.sim.test.ts',
      'win-shell-migrate-runners.sim.test.ts',
      'win-signin-wait-no-cancel.sim.test.ts',
      'win-tgz-gnu-pax.sim.test.ts',
    ]) {
      const source = readFileSync(resolve(import.meta.dir, '../desktop', file), 'utf8');
      assert.equal(source.includes('readProduct: productReader('), true);
    }
    const events: string[] = [];
    const recorder: SimWorldRecorder = {
      ...ctx.recorder,
      event(kind, data) { events.push(kind); ctx.recorder.event(kind, data); },
      step(node, round) { ctx.recorder.step(node, round); },
    };
    for (const [scenario, expectedEvents] of proofCases) {
      const result = await scenario.run({
        ...ctx,
        world: 'desktop',
        scenarioId: scenario.id,
        engine: 'legacy',
        recorder,
      });
      assert.deepEqual(result, { ok: true });
      assert.deepEqual(events.splice(0), expectedEvents);
    }
    ctx.recorder.event('main-types.proof', { scenarios: proofCases.length, productRead: true });
    return { ok: true };
  },
}];
