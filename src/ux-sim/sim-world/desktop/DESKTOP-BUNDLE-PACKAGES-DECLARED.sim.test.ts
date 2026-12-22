import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './DESKTOP-BUNDLE-PACKAGES-DECLARED.js';

// 출처: 내부 문서 `DESKTOP-APP` — one desktop main bundle; a ceiling for slow gate hosts
const TIMEOUT_MS = 120_000;

test('DESKTOP-BUNDLE-PACKAGES-DECLARED: every package the desktop bundle takes is installed on a clean host', async () => {
  const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder })).toEqual({ ok: true });
  }
}, TIMEOUT_MS);
