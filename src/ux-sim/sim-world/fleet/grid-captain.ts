import assert from 'node:assert/strict';
import { runCaptain, type ChunkLease, type GridAnswer } from '../../../kit/grid/captain.js';
import { envelopeId, type GridReceipt, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';
import { plainWork } from './grid-work-envelope.js';

const T0 = Date.parse('2026-12-23T13:00:00Z'), MIN = 60_000;
const work = (n: number, over: (i: number) => Partial<WorkEnvelope> = () => ({})): WorkEnvelope[] => Array.from({ length: n }, (_, i) => plainWork({ do: `Repair src/f${i}.ts.`, write: [`src/f${i}.ts`], ...over(i) }));
const good = (e: WorkEnvelope): string => [`GRID_RECEIPT ${envelopeId(e)}`, ...e.done.map(d => `${d.id} proven tsc`), 'GRID_END'].join('\n');
/** HQ as the captain sees it: a lease with an end, and an answer for every result. `dead` = the time is over or another one holds the chunk. */
function hq(envelopes: WorkEnvelope[]) {
  const lease: ChunkLease = { batch: 'fc-1', captain: 'captain-a', until: T0 + 20 * MIN, envelopes }, have = new Set<string>(), bad = new Map<string, number>(), said: string[] = [];
  let dead = false;
  const settle = (r: GridReceipt): 'taken' | 'again' | 'stuck' | 'late' => {
    const x = dead ? 'late' : r.complete ? 'taken' : bad.set(r.envelope, (bad.get(r.envelope) ?? 0) + 1).get(r.envelope)! < 2 ? 'again' : 'stuck';
    if (x === 'taken') have.add(r.envelope); said.push(x); return x;
  };
  return { lease, have, said, settle, renew: () => dead ? null : T0 + 40 * MIN, die: () => { dead = true; } };
}
const scene = (id: string, title: string, body: () => Promise<unknown>): SimWorldScenario => ({ id, title, async run(ctx) {
  try { ctx.recorder.event('grid', { seen: (await body()) ?? null }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the chunk is not kept', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('GRID-CAPTAIN-PLACES-BY-ITSELF', 'A captain places its chunk on its own server: one body for work on the same file, no work twice, and one that dies half way is taken up where it was', async () => {
    const all = [...work(4), plainWork({ do: 'Also src/f0.ts.', write: ['src/f0.ts'] }), plainWork({ do: 'Never works.', write: ['src/never.ts'] })], q = hq(all);
    const ran: string[][] = [], on = new Set<string>(); let now = 0, most = 0;
    const batch = async (group: readonly WorkEnvelope[]): Promise<GridAnswer[]> => {
      most = Math.max(most, ++now);
      for (const f of new Set(group.flatMap(e => e.write))) { assert.ok(!on.has(f), `${f} is written by two bodies`); on.add(f); }
      ran.push(group.map(e => e.do)); await new Promise(r => setTimeout(r, 5));
      for (const f of group.flatMap(e => e.write)) on.delete(f); now--;
      if (group.some(e => e.do.includes('f2')) && ran.flat().filter(x => x.includes('f2')).length === 1) throw new Error('the body could not start');
      return group.map(e => ({ envelope: envelopeId(e), reply: e.do.includes('Never') || e.do.includes('f3') && ran.flat().filter(x => x.includes('f3')).length === 1 ? 'the brain went away' : good(e) }));
    };
    const out = await runCaptain({ lease: q.lease, places: 2, batch, now: () => T0 + MIN, renew: q.renew, settle: q.settle });
    assert.deepEqual([out.done, out.stuck, out.stopped, most], [5, 1, null, 2], JSON.stringify({ out, ran }));
    assert.ok(ran.some(x => x.length === 2 && x.every(y => y.includes('f0'))), 'the two pieces of work on one file went to one body');
    assert.deepEqual(['f0', 'f1', 'f2', 'f3', 'Never'].map(f => ran.filter(x => x.some(y => y.includes(f))).length), [1, 1, 2, 2, 2], JSON.stringify(ran));
    // Another captain goes on with a chunk: what has a result is not done again.
    const next = hq(all), again = ran.length; await runCaptain({ lease: next.lease, places: 2, batch, now: () => T0 + MIN, renew: next.renew, settle: next.settle, have: q.have });
    assert.deepEqual(ran.slice(again).flat().filter(x => !x.includes('Never')), []);
    // The lease ends while it works: what runs is brought in once, nothing more is started, and nothing is counted as done.
    const lost = hq(work(6, i => ({ do: `Repair src/g${i}.ts.`, write: [`src/g${i}.ts`] }))), before = ran.length;
    const end = await runCaptain({ lease: lost.lease, places: 1, batch: async g => { lost.die(); return batch(g); }, now: () => T0 + 30 * MIN, renew: lost.renew, settle: lost.settle });
    assert.deepEqual([end.stopped, end.done, ran.length - before <= 1], ['lease-lost', 0, true], JSON.stringify(end));
    return out;
  }),
];
