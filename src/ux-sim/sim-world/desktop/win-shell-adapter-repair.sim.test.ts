import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-shell-adapter-repair.js';

test('desktop/WIN-SHELL-ADAPTER-REPAIR exercises the webterm entry', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const result = await simWorldScenarios[0]!.run({
    world: 'desktop', scenarioId: 'WIN-SHELL-ADAPTER-REPAIR', engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('no device'); }, recorder,
  });
  expect(result).toEqual({ ok: true });
  expect(events).toEqual(['shell.adapter.repair']);
});
