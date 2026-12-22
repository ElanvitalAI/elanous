import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './DESKTOP-MAIN-BUNDLE-BUN-IMPORT.js';

// 출처: 내부 문서 `DESKTOP-APP` — two desktop main builds (~1 s each with Bun); two minutes is a ceiling for slow gate hosts
const TIMEOUT_MS = 120_000;

test('DESKTOP-MAIN-BUNDLE-BUN-IMPORT: no Bun builtin in desktop main · bun:* let through is RED · no first window, no installer', async () => {
  const events: Array<[string, unknown]> = [];
  const recorder = { event(name: string, data: unknown) { events.push([name, data]); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual([
    ['desktop.bundle.load', { ok: true, left: null, code: null }],
    ['desktop.bundle.bun-scheme', { ok: false, code: 'ERR_UNSUPPORTED_ESM_URL_SCHEME' }],
    ['desktop.first-window.gate', { ok: false, kept: false }],
    ['desktop.first-window.gate', { ok: true, kept: true }],
    ['desktop.first-window.low-privilege', { together: '1 open, 2 ended', routed: true, afterCrash: '1 open, 2 ended', reason: 'app exited (0)', logged: true, moved: false, installerLeft: false }],
  ]);
}, TIMEOUT_MS);
