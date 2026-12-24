import assert from 'node:assert/strict';
import { makePieces } from '../../../kit/grid/green-measure.js';
import { partWorld } from './part-list-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-PART-LISTS-LET-CELLS-START', title: 'Locked lists let measurement start without turning a cell green', async run(ctx) {
  try {
    const seen = await partWorld(ctx.universeRoot, 'start'); ctx.recorder.event('grid', { seen });
    assert.equal(seen.locked.length, 3, 'every cell gets its list');
    const made = makePieces(seen.locked.map(c => c.cell), seen.locked, Object.fromEntries(seen.locked.map(c => [c.cell, ['src/product.ts']])));
    assert.deepEqual(made.omitted, []); assert.equal(made.pieces.flat().length, 3, 'the ordinary measuring chunk takes every list');
    assert.deepEqual(seen.records, [], 'a list alone creates no measurement or green cell');
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the lists do not let measurement start', diff: String(error instanceof Error ? error.stack : error).slice(0, 1800) }; }
} }];
