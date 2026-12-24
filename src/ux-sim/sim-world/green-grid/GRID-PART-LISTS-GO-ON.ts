import assert from 'node:assert/strict';
import { partWorld } from './part-list-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-PART-LISTS-GO-ON', title: 'A new captain finishes only the remaining lists after a server goes away', async run(ctx) {
  try {
    const seen = await partWorld(ctx.universeRoot, 'go'); ctx.recorder.event('grid', { seen });
    assert.equal(seen.atDeath, 20, 'half the cells were locked before the server went away');
    assert.equal(seen.locked.length, 40, 'the next captain finishes all cells');
    assert.equal(new Set(seen.locked.map(c => JSON.stringify([c.cell, c.rows]))).size, 40, 'no cell has two seals for the same rows');
    assert.deepEqual(seen.repeated, [], 'the next captain did not write a finished piece again');
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the lists did not go on', diff: String(error instanceof Error ? error.stack : error).slice(0, 1800) }; }
} }];
