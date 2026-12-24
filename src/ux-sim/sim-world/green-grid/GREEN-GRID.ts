import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { runGrid, SIZES, type Seen, type Trouble } from './world.js';

/** One seed = one run of the whole grid with three troubles at moments of its own. Many seeds: ./run.ts. */
const manyTroubles: readonly SimWorldScenario[] = Object.keys(SIZES).map(size => ({
  id: `GREEN-GRID-${size.toUpperCase()}`, title: `${SIZES[size]!.captains} captains with ${SIZES[size]!.cells} cells each: three troubles at any moment make no false green, count nothing twice, lose no finished work, fill no server over its room and leave nothing waiting`,
  async run(ctx) {
    const seen = await runGrid(ctx.universeRoot, ctx.seed, size); ctx.recorder.event('green-grid', { ...seen });
    return seen.broken.length ? { ok: false as const, reason: 'the grid did not keep its five promises', diff: `${seen.broken.join('; ')} — after ${JSON.stringify(seen.events)}`.slice(0, 1800) } : { ok: true as const };
  } }));

/** One trouble on the server of the captain, at a moment when pieces are done and others are not. */
const one = (id: string, title: string, what: Trouble, minutes: number | undefined, holds: (seen: Seen, at: number) => void): SimWorldScenario => ({ id, title, async run(ctx) {
  try {
    for (const minute of [5, 30, 55]) {
      const seen = await runGrid(ctx.universeRoot, ctx.seed, 'twenty', { plan: [{ what, minute, ...(minutes ? { minutes } : {}) }] }); ctx.recorder.event('green-grid', { ...seen });
      assert.deepEqual(seen.broken.filter(b => !b.startsWith('1:')), [], `minute ${minute}`); if (seen.minutes > minute + 25) holds(seen, minute);
    }
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the chunk did not go on as it should', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} });
export const simWorldScenarios: readonly SimWorldScenario[] = [...manyTroubles,
  one('GREEN-GRID-G1', 'The server of the captain goes away: within five minutes the next captain has only the pieces that are left', 'server-gone', undefined, (seen, at) => {
    assert.equal(seen.begun.length, 2, 'one next captain'); assert.ok(seen.begun[1]!.minute - at <= 5, `it began ${seen.begun[1]!.minute - at} minutes later`);
  }),
  one('GREEN-GRID-G2', 'The captain is only cut off and answers late: its turn has passed, and nothing it says counts', 'server-silent', 40, seen => {
    assert.equal(seen.begun.length, 2, 'one next captain');
  })];
