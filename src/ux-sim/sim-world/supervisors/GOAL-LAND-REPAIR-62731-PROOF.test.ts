import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62731-PROOF.js';

const id = 'GOAL-LAND-REPAIR-62731-PROOF';
test('registered repair proof exercises both real paths', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-62731-PROOF.ts');
  expect(readSimWorldExpectTable(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-62731-'));
  try {
    const events = new Map<string, unknown>();
    const recorder = { event(name: string, data: unknown) { events.set(name, data); } } as unknown as SimWorldScenarioContext['recorder'];
    const result = await simWorldScenarios[0]!.run({ world: 'supervisors', scenarioId: id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('unexpected product read'); }, recorder });
    expect(result).toEqual({ ok: true });
    expect(events.get('repair-62731.paths')).toEqual({ preview: 'ok', cleaning: 'ok' });
    expect(events.get('guardian.cleanup-pass')).toMatchObject({ gcHosts: ['cloud-a', 'cloud-b'], concurrent: true, result: { outcome: 'ok' } });
    expect(events.has('room.cut')).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
