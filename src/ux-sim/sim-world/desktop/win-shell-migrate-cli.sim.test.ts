import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-shell-migrate-cli.js';

test('WIN-SHELL-MIGRATE-CLI runs both shell scenarios', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); },
      readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['shell.cli', 'shell.cli.edges']);
});
