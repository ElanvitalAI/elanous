import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './DESKTOP-MAIN-BOOT-NODE-SAFE.js';

// 출처: 내부 문서 `DESKTOP-APP` — one desktop main build (~0.1 s with Bun) plus two Node loads; two minutes is a ceiling for slow gate hosts
const TIMEOUT_MS = 120_000;
// r1 core: no skip — a host with neither node nor the desktop electron package is RED («boot-smoke runtime missing: node/electron»)

test('DESKTOP-MAIN-BOOT-NODE-SAFE: desktop main bundle loads under Node · Bun-only top-level path is RED · Bun reads the YAML', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['desktop.boot-smoke.main', 'desktop.boot-smoke.bun-only', 'desktop.boot-smoke.bun-policy']);
}, TIMEOUT_MS);
