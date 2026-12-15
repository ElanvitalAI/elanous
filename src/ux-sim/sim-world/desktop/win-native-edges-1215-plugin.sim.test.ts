import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-edges-1215-plugin.js';

test('WIN-NATIVE-EDGES-1215-PLUGIN Plugin activation menu and Turn dispatch respect installed hook trust', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['windows.plugin']);
}, 30000);
