import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './desktop-ai-connect-hub.js';

test('DESKTOP-AI-CONNECT-HUB scenes pass on the real first-run state machine', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['desktop.ai-connect.list', 'desktop.ai-connect.none']);
});
