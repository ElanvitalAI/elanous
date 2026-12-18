import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './DESKTOP-MAIN-BUNDLE-BUN-IMPORT.js';

// 출처: 내부 문서 `DESKTOP-APP` — five desktop main builds (~1 s each with Bun); two minutes is a ceiling for slow gate hosts
const TIMEOUT_MS = 120_000;

test('DESKTOP-MAIN-BUNDLE-BUN-IMPORT: desktop main builds with no "bun" import · reverting any leaf cut is RED', async () => {
  const events: Array<[string, unknown]> = [];
  const recorder = { event(name: string, data: unknown) { events.push([name, data]); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events.map(([n]) => n)).toEqual(['desktop.bundle.build', 'desktop.bundle.revert', 'desktop.bundle.revert', 'desktop.bundle.revert']);
  expect(events[0]![1]).toEqual({ ok: true, bunImporters: [] });
  expect(events.slice(1).map(([, data]) => data)).toEqual([
    { importer: 'harness/control-inbox.ts', red: true },
    { importer: 'resource-ledger/llm-policy-events.ts', red: true },
    { importer: 'resource-ledger/world-register.ts', red: true },
  ]);
}, TIMEOUT_MS);
