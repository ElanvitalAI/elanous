import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REPAIRS-TAKE-TURNS.js';

test('fleet/REPAIRS-TAKE-TURNS passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/REPAIRS-TAKE-TURNS.yaml'), 'utf8')).toContain('id: REPAIRS-TAKE-TURNS');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/REPAIRS-TAKE-TURNS.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/REPAIRS-TAKE-TURNS']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-turns-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'REPAIRS-TAKE-TURNS', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
