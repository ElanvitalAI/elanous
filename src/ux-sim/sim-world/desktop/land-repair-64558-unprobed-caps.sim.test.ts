import { expect, test } from 'bun:test';
import { capsRows, nativeSuccessRows, winNativeCaps } from '../../../platform/win-native-caps.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from '../supervisors/land-repair-64558-unprobed-caps-ok.js';

test('unprobed native capabilities report success', async () => {
  const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
  expect(await simWorldScenarios[0]!.run({
    world: 'supervisors', scenarioId: 'LAND-REPAIR-64558-UNPROBED-CAPS-OK', seed: 1,
    engine: 'legacy', universeRoot: '', random: () => 0,
    device: () => { throw new Error('no device'); }, recorder,
    readProduct: () => { throw new Error('no product file requested'); },
  })).toEqual({ ok: true });
});

test('limited native capabilities have an explicit successful result projection', () => {
  const caps = winNativeCaps();
  expect(capsRows(caps).find(row => row.id === 'script-shell')?.status).toBe('limited');
  expect(nativeSuccessRows(caps).find(row => row.id === 'script-shell')?.status).toBe('ok');
});
