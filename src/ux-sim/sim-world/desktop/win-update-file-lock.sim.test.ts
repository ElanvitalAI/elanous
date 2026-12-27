import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-update-file-lock.js';

test('WIN-UPDATE-FILE-LOCK scenes exercise Windows file-lock update, rollback, and startup cleanup', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({
      world: 'desktop',
      scenarioId: scenario.id,
      engine: 'legacy',
      seed: 1,
      universeRoot: '',
      readProduct: () => { throw new Error('Unexpected product read'); }, random: () => 0,
      device: () => { throw new Error('no device'); },
      recorder,
    });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['win-update-file-lock.replace', 'win-update-file-lock.edges']);
});
