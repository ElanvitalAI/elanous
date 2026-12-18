import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './doctor-remedy-catalog.js';

test('ops rollback has its own registration and rejects an older signed kit', async () => {
  const id = 'DOCTOR-REMEDY-CATALOG-ROLLBACK';
  expect(loadSimWorldPack('ops', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(s => s.id === id)?.module)
    .toBe('src/ux-sim/sim-world/ops/doctor-remedy-catalog.ts');
  const root = mkdtempSync(join(tmpdir(), 'remedy-ops-test-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const recorder = { event(name: string, data: unknown) { events.push({ name, data }); } } as unknown as SimWorldScenarioContext['recorder'];
    const result = await simWorldScenarios[0]!.run({ world: 'ops', scenarioId: id, engine: 'legacy', seed: 1,
      universeRoot: root, random: () => 0, device: () => { throw new Error('no device'); }, recorder });
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'ops.doctor-remedy.rollback', data: { accepted: true, rejected: true } });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
