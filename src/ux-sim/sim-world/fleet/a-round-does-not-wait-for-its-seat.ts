// A-ROUND-DOES-NOT-WAIT-FOR-ITS-SEAT — 12-29 04:45: a body answered in 56 seconds and HQ fetched the answer two minutes later. Each round renewed the seat of its captain first, and that
// waits for the ledger of the conductor, which a placement of the fleet holds for 25 to 120 seconds. Real carrying, captain and ledger (the world of CAPTAIN-SPREADS-GRIDS); servers are folders.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ownSeat, seatsBack } from '../../../kit/grid/carry-live.js';
import { runJob } from '../../../kit/grid/job.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { jobOf, piece, world } from './captain-spreads-grids.js';

const nap = (ms: number): Promise<void> => new Promise(ok => { setTimeout(ok, ms); });
async function fetches(root: string): Promise<unknown> {
  // C1: the ledger stays with somebody else for good. The answer comes all the same, and one renewal stands in line, not one for each round.
  let asked = 0, back = 0; const held = new Promise<never>(() => {});
  const w = world(join(root, 'held'), { desk: 'local', spot: 'spot' }, { ports: (live, book) => ({ ...live, holdOwn: ownSeat(() => { asked++; return held; }, 15 * 60_000, live.now), back: seatsBack(() => { back++; return held; }, () => !!book.over || !!book.end) }) });
  const job = runJob(jobOf('held', w.w.base, [piece('src/a.txt', 'make src/a.txt')], 1), w.p), got = await Promise.race([job, nap(60_000).then(() => null)]);
  assert.ok(got, 'the round stood behind the renewal of its seat'); assert.equal(got.ok, true, JSON.stringify(got).slice(0, 400)); assert.equal(asked, 1); assert.ok(back >= 1, 'the seat was not given back'); await w.over();
  // C2: a seat is renewed at a third of its life, long before it is over, and not in between.
  let now = 0, n = 0, fail = false; const hold = ownSeat(async () => { n++; if (fail) throw new Error('the ledger stayed with a placement'); }, 900, () => now);
  const at = async (t: number) => { now = t; await hold(); await nap(0); return n; };
  assert.deepEqual([await at(0), await at(299), await at(300), await at(599)], [1, 1, 2, 2]);
  // E1: a renewal that fails ends nothing and is asked again in the next round.
  fail = true; assert.deepEqual([await at(600), await at(615)], [3, 4]); fail = false; assert.deepEqual([await at(630), await at(645)], [5, 5]);
  // E2: seats that cannot be given back end nothing either, and only their name and number go to the ledger.
  const given: unknown[] = []; await seatsBack(async s => { given.push(s); throw new Error('the ledger stayed with a placement'); }, () => true)([{ seat: 's1', epoch: 1, host: 'desk' } as never]); await nap(0); assert.deepEqual(given, [[{ seat: 's1', epoch: 1 }]]);
  // E3: while the chunk goes on, the round waits until a seat is back, so that nobody works on it meanwhile.
  let there = false; await seatsBack(async () => { await nap(20); there = true; }, () => false)([{ seat: 's2', epoch: 2 } as never]); assert.ok(there);
  return { waiting: asked, renewed: n };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-ROUND-DOES-NOT-WAIT-FOR-ITS-SEAT', title: 'An answer is fetched while the renewal of the seat stands in line', async run(ctx) {
  try { ctx.recorder.event('fetch', { seen: await fetches(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'a round waits for its seat'); }
} }];
