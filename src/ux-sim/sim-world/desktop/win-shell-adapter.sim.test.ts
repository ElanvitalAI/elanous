import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-shell-adapter.js';

for (const [index, scenario] of simWorldScenarios.entries()) {
  test(`desktop/${scenario.id} exercises the real adapter`, async () => {
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    const result = await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder,
    });
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([['shell.adapter.selection', 'shell.adapter.edges'][index]]);
  });
}
