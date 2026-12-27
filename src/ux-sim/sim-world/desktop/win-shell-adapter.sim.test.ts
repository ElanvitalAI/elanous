import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-shell-adapter.js';

const expectedEvents: Record<string, string[]> = {
  'WIN-SHELL-ADAPTER': ['shell.adapter.policy', 'shell.adapter.selection'],
  'WIN-SHELL-ADAPTER-EDGES': ['shell.adapter.edges'],
};

for (const scenario of simWorldScenarios) {
  test(`desktop/${scenario.id} exercises the real adapter`, async () => {
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    const result = await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); },
      readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder,
    });
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(expectedEvents[scenario.id]);
  });
}
