import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WIN-FIRSTRUN-BUN-ADD-HANG.js';

// 출처: 내부 문서 `DESKTOP-APP` — fake children and a 20 ms install timeout; 30 s is a ceiling for slow gate hosts
const TIMEOUT_MS = 30_000;

test('WIN-FIRSTRUN-BUN-ADD-HANG: bundled cache road before the registry · offline-proven cache pack · stalled install ends whole (mutation RED)', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['desktop.win-firstrun.bundled-cache-road', 'desktop.win-firstrun.cache-packed', 'desktop.win-firstrun.timeout-tree', 'desktop.win-firstrun.timeout-mutation']);
}, TIMEOUT_MS);
