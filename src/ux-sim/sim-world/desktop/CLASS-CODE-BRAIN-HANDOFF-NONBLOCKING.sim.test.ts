import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CLASS-CODE-BRAIN-HANDOFF-NONBLOCKING.js';

test('CLASS-CODE-BRAIN-HANDOFF-NONBLOCKING: failed Elanous AI handoff is a step left · today\'s behaviour elsewhere', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['class-code.brain-later', 'class-code.brain-later', 'class-code.brain-ok', 'class-code.brain-blocking-without-practice', 'class-code.brain-blocking-non-practice', 'class-code.credits-only']);
});
