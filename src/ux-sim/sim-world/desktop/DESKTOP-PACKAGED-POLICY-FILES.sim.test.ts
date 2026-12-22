import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './DESKTOP-PACKAGED-POLICY-FILES.js';

// 출처: 내부 문서 `DESKTOP-APP` — two small bundles and three loopback drives; a ceiling for slow gate hosts
const TIMEOUT_MS = 120_000;

test('DESKTOP-PACKAGED-POLICY-FILES: a moved bundle reads its policy · without locations RED · a broken agent browser fails the gate', async () => {
  const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder })).toEqual({ ok: true });
  }
}, TIMEOUT_MS);
