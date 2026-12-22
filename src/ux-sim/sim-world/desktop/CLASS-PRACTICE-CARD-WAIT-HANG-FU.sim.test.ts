import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CLASS-PRACTICE-CARD-WAIT-HANG-FU.js';

test('CLASS-PRACTICE-CARD-WAIT-HANG-FU: a no-window start never hangs the 3D step; a late window still gets the retry card and the success line', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['class-card.3d-released', 'class-card.late-window', 'class-card.no-window-info']);
}, 60_000); // three Windows-shaped CODEX_HOME setups through the real kits
