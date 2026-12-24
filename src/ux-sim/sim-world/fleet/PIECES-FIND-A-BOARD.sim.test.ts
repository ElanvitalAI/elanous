import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PIECES-FIND-A-BOARD.js';

test('fleet/PIECES-FIND-A-BOARD passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/PIECES-FIND-A-BOARD.yaml'), 'utf8')).toContain('id: PIECES-FIND-A-BOARD');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/PIECES-FIND-A-BOARD.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/PIECES-FIND-A-BOARD']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-pieces-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'PIECES-FIND-A-BOARD', seed: 1, engine: 'fleet', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
