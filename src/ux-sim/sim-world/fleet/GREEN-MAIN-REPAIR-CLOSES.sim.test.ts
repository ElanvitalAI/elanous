import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-MAIN-REPAIR-CLOSES.js';

test('fleet/GREEN-MAIN-REPAIR-CLOSES passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/GREEN-MAIN-REPAIR-CLOSES.yaml'), 'utf8')).toContain('id: GREEN-MAIN-REPAIR-CLOSES');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/GREEN-MAIN-REPAIR-CLOSES.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/GREEN-MAIN-REPAIR-CLOSES']?.expect).toBe('green');
  for (const seed of [1, 2]) {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-mission-first-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'GREEN-MAIN-REPAIR-CLOSES', seed, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }
}, 120_000);
