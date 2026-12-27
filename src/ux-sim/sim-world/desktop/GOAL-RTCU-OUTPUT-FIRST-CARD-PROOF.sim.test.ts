import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF.js';

test('GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF: five instructions → five cards · focus unchanged · crash and focus steal are failed cards', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['rtcu.output-cards', 'rtcu.output-card.crash', 'rtcu.output-card.focus-steal']);
});
