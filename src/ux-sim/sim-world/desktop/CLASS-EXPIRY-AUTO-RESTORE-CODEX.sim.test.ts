import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CLASS-EXPIRY-AUTO-RESTORE-CODEX.js';

test('CLASS-EXPIRY-AUTO-RESTORE-CODEX: an ended class puts Codex back at app start · running/unreachable untouched · own key kept', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['class-expiry.restored', 'class-expiry.restored', 'class-expiry.kept', 'class-expiry.kept', 'class-expiry.owner-scoped']);
}, 60_000); // a Windows-shaped CODEX_HOME set up five times through the real kits — ~10s on a loaded gate host
