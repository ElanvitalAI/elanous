import assert from 'node:assert/strict';
import { runGrid } from './world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-PART-LIST-TEXT-CHANGED', title: 'A changed contract is measured against its current locked list', async run(ctx) {
  try {
    const seen = await runGrid(ctx.universeRoot, ctx.seed, 'five', { plan: [], oldLists: true });
    ctx.recorder.event('grid', { seen });
    assert.ok(seen.bodies > 0, 'no body received a list');
    assert.ok(seen.accepted > 0, 'no cell was measured and checked');
    assert.deepEqual(seen.broken.filter(b => b.startsWith('6:')), [], 'the old contract was sent to measurement');
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the current contract was not measured', diff: String(error instanceof Error ? error.message : error).slice(0, 1800) }; }
} }];
