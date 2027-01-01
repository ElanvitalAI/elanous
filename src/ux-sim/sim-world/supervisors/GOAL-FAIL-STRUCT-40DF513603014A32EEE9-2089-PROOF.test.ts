import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { browserDeviceLane, simWorldScenarios } from './GOAL-FAIL-STRUCT-40DF513603014A32EEE9-2089-PROOF.js';

test('supervisors/GOAL-FAIL-STRUCT-40DF513603014A32EEE9-2089-PROOF counts an open device shortage once', async () => {
  expect(browserDeviceLane.map((s) => s.id)).toEqual(['GOAL-BROWSER-REAL-DEVICE-LANE-NEXT-PROOF']);
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-FAIL-STRUCT-40DF513603014A32EEE9-2089-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fail-struct-40df-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-FAIL-STRUCT-40DF513603014A32EEE9-2089-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    expect(events).toContainEqual({ kind: 'device-browser-once', data: {
      topics: ['BROWSER-REAL-DEVICE-2026-01-03-A', 'BROWSER-REAL-DEVICE-2026-01-03-B', 'BROWSER-REAL-DEVICE-2026-01-03-C', 'BROWSER-REAL-DEVICE-2026-01-03-D'],
      opened: [1], again: [1],
    } });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
