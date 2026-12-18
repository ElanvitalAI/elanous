import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './DESKTOP-SHARP-LAZY.js';

// 출처: 내부 문서 `DESKTOP-APP` — two small Bun builds plus two Node loads; two minutes is a ceiling for slow gate hosts
const TIMEOUT_MS = 120_000;

test('DESKTOP-SHARP-LAZY: design module loads without sharp · export = SVG+HTML (PNG unavailable) · old lone PNG stem is taken · static sharp import is RED', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['desktop.sharp-lazy.export', 'desktop.sharp-lazy.lone-png', 'desktop.sharp-lazy.lone-png-mutation', 'desktop.sharp-lazy.static-import']);
}, TIMEOUT_MS);
