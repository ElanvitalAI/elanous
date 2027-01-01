// CAPTAIN-ELANS-SIDE-BY-SIDE — the elans of a captain work at the same time, under its one lease and in its one book, and join into one result.
// The world is the one of CAPTAIN-SPREADS-GRIDS: real job, captain, places, HQ round and handover; servers in folders and made-up bodies.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { elansFor, runJob } from '../../../kit/grid/job.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { jobOf, piece, world } from './captain-spreads-grids.js';

const MIN = 60_000, nap = () => new Promise<void>(ok => { setTimeout(ok, 5); });
const until = async (ok: () => boolean, what: string) => { for (let n = 0; !ok(); n++) { assert.ok(n < 4000, what); await nap(); } };
async function sideBySide(root: string, seed: number): Promise<unknown> {
  const names = ['x', 'y', 'z'].map((_, i, all) => `src/${all[(i + seed) % 3]!}.txt`), work = names.map(f => piece(f, `make ${f}`)), text = (w: ReturnType<typeof world>['w'], head: string | null) => names.map(f => execFileSync('git', ['show', `${head}:${f}`], { cwd: w.repo('hq'), encoding: 'utf8' }).trim());
  // C1: three elans begin before one of them ends, and they work longer than one lease lasts: HQ renews the one lease of the captain.
  const one = world(join(root, 'three'), { desk: 'local' }, { act: async (_, w) => { const began = w.now; await until(() => w.bodies.length === 3, 'the elans work one after the other'); await until(() => w.now > began + 20 * MIN, 'time stands still'); return true; } });
  const row = await runJob({ ...jobOf('three', one.w.base, work, 1), elans: 4 }, one.p), book = one.w.books[0]!;
  assert.deepEqual([row.ok, row.ended, row.doubled, one.w.bodies.length, text(one.w, row.head)], [true, 3, 0, 3, names.map(f => `make ${f}`)], JSON.stringify(row.pieces));
  // C2: each has a role and a name of its own, and HQ has the rows of every one of them.
  assert.equal(new Set(book.chunk.elans!.map(e => e.role)).size, 3); assert.equal(new Set((book.rows ?? []).filter(r => r.settled === 'taken').map(r => r.envelope)).size, 3);
  // C3: its server goes while two still work. What the first finished stays, and only the other two are done again.
  const cut = world(join(root, 'cut'), { desk: 'local', spot: 'spot' }, { act: async (b, w) => { const mine = w.books[0]!; if (b.file !== names[0] && b.host === 'desk') await until(() => !!mine.cut, 'the server is never cut'); return true; } });
  const two = await runJob({ ...jobOf('cut', cut.w.base, work, 1), elans: 4, cutAfterMin: 60 }, cut.p);
  assert.deepEqual([two.ok, two.ended, two.doubled, two.replaced, two.cut?.finishedBefore, text(cut.w, two.head)], [true, 3, 0, 1, 1, text(one.w, row.head)], JSON.stringify(two.pieces)); assert.equal(cut.w.bodies.filter(b => b.file === names[0]).length, 1);
  // E1: pieces on one file belong to one elan; there are never more elans than places.
  assert.deepEqual([elansFor([piece('src/s.txt', 'first'), piece('src/s.txt', 'second'), work[0]!], 4).map(e => e.envelopes), elansFor(work, 2).length], [[[0, 1], [2]], 2]);
  await one.over(); await cut.over();
  return { minutes: row.minutes, cut: two.cut };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CAPTAIN-ELANS-SIDE-BY-SIDE', title: 'The elans of a captain work at the same time under one lease and join into one result', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await sideBySide(ctx.universeRoot, ctx.seed) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'the elans do not work side by side'); }
} }];
