import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CONDUCTOR-LENDS-A-CHUNK.js';

test('fleet/CONDUCTOR-LENDS-A-CHUNK passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/CONDUCTOR-LENDS-A-CHUNK.yaml'), 'utf8')).toContain('id: CONDUCTOR-LENDS-A-CHUNK');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/CONDUCTOR-LENDS-A-CHUNK.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/CONDUCTOR-LENDS-A-CHUNK']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-lend-chunk-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CONDUCTOR-LENDS-A-CHUNK', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
