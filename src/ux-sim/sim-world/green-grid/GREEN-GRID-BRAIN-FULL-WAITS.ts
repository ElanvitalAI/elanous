import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { runGrid } from './world.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-GRID-BRAIN-FULL-WAITS', title: 'A full brain: the next one is asked; when all are full the captain waits, and at the end of the chunk the cells go back to their place', async run(ctx) {
  const run = async (what: 'first-brain-out' | 'brain-out', minutes: number) => { const seen = await runGrid(ctx.universeRoot, ctx.seed, 'five', { plan: [{ what, minute: 1, minutes }] }); ctx.recorder.event('green-grid', { ...seen }); assert.deepEqual(seen.broken, [], `${what} for ${minutes} min`); return seen; };
  try {
    assert.ok((await run('first-brain-out', 300)).accepted > 0, 'the next brain does the work');
    const some = await run('brain-out', 40); assert.ok(some.accepted > 0, 'the work goes on when a brain has room again');
    const all = await run('brain-out', 300); assert.equal(all.accepted, 0); assert.ok(Object.keys(all.ends).every(end => end === 'open' || end === 'again'), `no piece is given up as impossible: ${JSON.stringify(all.ends)}`); assert.ok(all.minutes < 125, 'the wait has an end');
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'a full brain is not waited out', diff: String(error).slice(0, 1200) }; }
} }];
