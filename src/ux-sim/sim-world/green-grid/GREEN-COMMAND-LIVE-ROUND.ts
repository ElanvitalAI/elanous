// Round, chunk, doors, stamps: the whole way on one small HQ, with a server that goes silent between two rounds.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lentRows, seatHost } from '../../../kit/fleet-conductor/seat-lease.js';
import { readPrepareBook } from '../../../kit/grid/green-prepare.js';
import type { SimWorldScenario } from '../types.js';
import { liveHq } from './live-round.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-COMMAND-LIVE-ROUND', title: 'A round plans a chunk, the lending loop runs it, and later rounds judge it', async run(ctx) {
  try {
    const x = liveHq(ctx.universeRoot, 'live', { a: 'red', b: 'red' }, ['a', 'b']), { q, h } = x;
    const [one, two] = await Promise.all([x.round(), x.round()]); assert.deepEqual(one.chunks, [{ branch: 'find-lines', organ: 'src/product', cells: 2 }], `why: ${String(one.why)}`); assert.equal(two.waits, 'another round runs');
    const row = await x.lent(); assert.deepEqual(Object.keys(row.goals).sort(), ['a', 'b'], 'the loop lent the cells of the plan'); assert.equal(q.rows().length, 1);
    // What the captain's bodies left at HQ (carry-live.ts saveProposals).
    x.put(join(x.home, `loop-agents/grid/${row.batch}-measured/piece.json`), JSON.stringify({ rows: h.chunk('x', ['a', 'b']).proposals }));
    const captain = q.w.begun[0]!.at, asked = await x.round(); assert.deepEqual(asked.judging, [row.batch]); assert.deepEqual(asked.chunks, [], 'cells that wait for their door are not lent again');
    assert.equal(h.w.opened.length, 1); const door = h.w.opened[0]!.host; assert.notEqual(door, captain, 'the door is a server that said nothing yet');
    // That server is gone. A door says nothing for an hour, and another server is asked.
    h.w.silent.add(door); q.w.gone.add(door); for (let i = 0; i < 40 && !h.stamps().some(s => s.startsWith('a ')); i++) { q.w.now += 5 * 60_000; await x.round(); }
    assert.deepEqual(h.stamps().filter(s => !s.startsWith('first')).map(s => s.split(' ').slice(0, 2).join(' ')), ['a red', 'b red'], 'each cell has one stamp'); assert.ok(h.w.opened.length >= 2 && h.w.opened.at(-1)!.host !== door);
    const end = await x.round(); assert.deepEqual([end.chunks, end.judging], [[], []], 'nothing is left to measure'); assert.equal(lentRows(readLedger(q.d())).filter(s => s.captain === 'green-door' && seatHost(q.d(), s.seat, s.epoch) !== door).length, 0, 'the seats of the doors are given back');
    // Both cells share their rows, so the round says «write them again» and does not measure them; as soon as a body does that step it gets them.
    assert.deepEqual([readPrepareBook(x.home).idle, readPrepareBook(x.home).stock], [{ rewrite: 2 }, 0]); const sent: string[][] = [];
    await x.round({ prepare: () => ({ does: ['rewrite'], start: (_id, _need, cells) => { sent.push(cells.map(c => c.cell)); }, said: () => 'runs' }) }); assert.deepEqual([sent, readPrepareBook(x.home).idle], [[['a', 'b']], {}]);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the way from a round to a stamp is broken', diff: saw(error) }; }
} }];
