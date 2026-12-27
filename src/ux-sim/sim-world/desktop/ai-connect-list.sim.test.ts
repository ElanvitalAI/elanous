import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ai-connect-list.js';

test('AI-CONNECT-CODE distinguishes relay, key delivery, and expired codes', async () => {
  const scenario = simWorldScenarios.find((item) => item.id === 'AI-CONNECT-CODE');
  expect(scenario).toBeDefined();
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const result = await scenario!.run({ world: 'desktop', scenarioId: scenario!.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
    device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
  expect(result).toEqual({ ok: true });
  expect(events).toEqual(['ai-connect.code']);
});

test('AI-CONNECT list scenes pass through the real `eln ai` entry', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['ai-connect.one', 'ai-connect.key-only', 'ai-connect.several', 'ai-connect.none', 'ai-connect.login', 'ai-connect.code']);
});
