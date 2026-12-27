import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneToolInventory } from '../../../kit/host-readiness/index.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, discoverSimWorldIds } from '../world-registry.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './READINESS-READS-SCENES-ONCE.js';

const ID = 'READINESS-READS-SCENES-ONCE';
const SEED = 1; // not-policy: fixed simulation seed
const RANDOM_SAMPLE = 0.5; // not-policy: deterministic unused random source

test('real pack inventory equals the full loader', () => {
  const root = DEFAULT_SIM_WORLD_PACK_ROOT;
  const full = [...new Set(discoverSimWorldIds(root).flatMap(world =>
    loadSimWorldPack(world, root).scenarios.flatMap(scene => scene.tools ?? [])))].sort();
  expect(sceneToolInventory(root)).toEqual({ tools: full, unreadable: [] });
}, 60_000); // not-policy: the real pack folder and seven child processes on a busy server

test('guardian pulse reads packs once and keeps policy fresh despite a broken scene', async () => {
  const repo = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(repo, `src/ux-sim/worlds/packs/supervisors/${ID}.yaml`), 'utf8')).toContain(`id: ${ID}`);
  const expected = JSON.parse(readFileSync(join(repo, `src/ux-sim/worlds/expect/supervisors/${ID}.json`), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(expected.entries[`supervisors/${ID}`]?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'readiness-scenes-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: ID, seed: SEED, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => RANDOM_SAMPLE, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000); // not-policy: the real pack folder and seven child processes on a busy server
