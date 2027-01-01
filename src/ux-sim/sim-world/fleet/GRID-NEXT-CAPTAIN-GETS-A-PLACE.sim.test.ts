import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GRID-NEXT-CAPTAIN-GETS-A-PLACE.js';

test('the replacement captain scene is green and registered', async () => {
  const root = resolve(import.meta.dir, '../../../..'), id = 'GRID-NEXT-CAPTAIN-GETS-A-PLACE';
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/fleet/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/fleet/${id}.json`), 'utf8'));
  expect(doc.entries[`fleet/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'next-captain-')), rows: number[] = [];
  try {
    const ctx = { world: 'fleet', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: (_: string, row: { point: number }) => rows.push(row.point) }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(rows.sort()).toEqual([1, 2, 3, 4, 5, 6]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
