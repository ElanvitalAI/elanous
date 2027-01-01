import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldDevices, simWorldScenarios } from './nexus-page-store-device.js';

test('nexus device scene writes and reads in its isolated universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'nexus-device-'));
  try {
    const base = { world: 'nexus', scenarioId: 'NEXUS-BUILD-SIM-DEVICE', seed: 1, engine: 'graph' as const, universeRoot, recorder: createSimWorldRecorder({ dir: universeRoot, world: 'nexus', scenario: 'NEXUS-BUILD-SIM-DEVICE', engine: 'graph', seed: 1 }) };
    const store = await simWorldDevices[0]!.create(base);
    const ctx: SimWorldScenarioContext = { ...base, random: () => 0.5, readProduct: () => { throw new Error('unexpected product read'); }, device: <T>(id: string) => { if (id !== 'nexus-page-store') throw new Error(`unexpected device ${id}`); return store as T; } };
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
