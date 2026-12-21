import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WIN-NODE-MCP-ENV-SUBTABLE.js';

test('WIN-NODE-MCP-ENV-SUBTABLE scene drives the real doctor --fix entry and its mutation stays red', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '',
      random: () => 0, device: () => { throw new Error('no device'); }, recorder,
    });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['win.node.mcp-env-subtable.fixed', 'win.node.mcp-env-subtable.mutation']);
});
