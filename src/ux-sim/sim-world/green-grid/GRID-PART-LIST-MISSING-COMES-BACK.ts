import assert from 'node:assert/strict';
import { partWorld } from './part-list-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-PART-LIST-MISSING-COMES-BACK', title: 'A missing row and a missing promise both go back', async run(ctx) {
  try {
    const seen = await partWorld(ctx.universeRoot, 'missing');
    ctx.recorder.event('grid', { seen });
    assert.equal(seen.writes, 3, 'both omissions must return to the writer');
    assert.deepEqual(seen.before, [0, 0, 0], 'nothing is locked before agreement');
    assert.equal(seen.locked.length, 1, 'exactly one list is locked');
    assert.equal(seen.locked[0]?.parts.length, 3, 'every promised part remains');
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the omissions did not come back', diff: String(error instanceof Error ? error.stack : error).slice(0, 1800) }; }
} }];
