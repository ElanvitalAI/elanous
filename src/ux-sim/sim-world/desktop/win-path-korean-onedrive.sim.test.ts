import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-path-korean-onedrive.js';

for (const scenario of simWorldScenarios) test(scenario.id, async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
    device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
  expect(res).toEqual({ ok: true });
  expect(events).toEqual(scenario.id.endsWith('-EDGES')
    ? ['windows.config', 'windows.config', 'windows.config', 'windows.long']
    : ['windows.paths', 'windows.paths', 'windows.paths']);
});
