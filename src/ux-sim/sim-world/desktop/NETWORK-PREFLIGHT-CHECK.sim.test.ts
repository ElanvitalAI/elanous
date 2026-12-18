import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './NETWORK-PREFLIGHT-CHECK.js';

// 출처: 내부 문서 `DESKTOP-APP` — a fake fetch, no network; 10 s is a ceiling for slow gate hosts
const TIMEOUT_MS = 10_000;

test('NETWORK-PREFLIGHT-CHECK: registry + our domain blocked → named · alternatives · one IT request (mutation RED)', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['desktop.network-preflight.blocked-two', 'desktop.network-preflight.mutation']);
}, TIMEOUT_MS);
