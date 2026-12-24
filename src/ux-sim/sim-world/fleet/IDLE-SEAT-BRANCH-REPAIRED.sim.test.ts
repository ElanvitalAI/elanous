import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './IDLE-SEAT-BRANCH-REPAIRED.js';

test('fleet/IDLE-SEAT-BRANCH-REPAIRED passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/IDLE-SEAT-BRANCH-REPAIRED.yaml'), 'utf8')).toContain('id: IDLE-SEAT-BRANCH-REPAIRED');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/IDLE-SEAT-BRANCH-REPAIRED.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/IDLE-SEAT-BRANCH-REPAIRED']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-idle-seat-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'IDLE-SEAT-BRANCH-REPAIRED', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
