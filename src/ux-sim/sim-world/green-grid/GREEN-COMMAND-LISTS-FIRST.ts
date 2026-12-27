// A cell whose contract text has no part list: a captain writes the list first, and the next plan measures the cell. A list of an older text does not count.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CarryBook } from '../../../kit/grid/carry.js';
import { listCells, lockPartLists } from '../../../kit/grid/part-lists.js';
import type { SimWorldScenario } from '../types.js';
import { contractOf, liveHq } from './live-round.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-COMMAND-LISTS-FIRST', title: 'A cell without a part list gets one before it is measured', async run(ctx) {
  try {
    const x = liveHq(ctx.universeRoot, 'lists', { a: 'red', b: 'red', c: 'red' }, ['c']), { q } = x;
    const text = 'a is fixed for everybody'; Object.assign(x.board[0]!, { contract: contractOf('a', text) });
    const first = await x.round(); assert.deepEqual(first.chunks, [{ branch: 'write-list', organ: 'src/product', cells: 2 }], `why: ${String(first.why)}`);
    const row = await x.lent(), book = JSON.parse(readFileSync(join(x.home, `loop-agents/grid/${row.batch}.json`), 'utf8')) as CarryBook;
    assert.deepEqual(book.chunk.envelopes.map(e => [e.kind, listCells(e.do)]), [['part-lists', ['a', 'b']]]); assert.ok(book.chunk.envelopes[0]!.do.includes(text), 'the body reads the text of now');
    // The writer answered for a, a second brain said yes, and HQ locked it (carry-live.ts savePartLists). b came to nothing.
    lockPartLists(x.locked, [{ cell: 'a', rows: [['C1', text], ['U1', 'Somebody looks at a']], parts: [{ row: 'C1', part: 'it is fixed', kind: 'promise', event: 'a look', expect: 'fixed' }, { row: 'U1', part: 'it is fixed when somebody looks', kind: 'not-product', event: '', expect: '' }] }], { writtenBy: 'writer', secondReader: 'reader', now: new Date(q.w.now) });
    q.w.now += 60_000; const turns = await x.round(); assert.deepEqual(turns.chunks, [{ branch: 'find-lines', organ: 'src/product', cells: 1 }], 'measuring has its turn after a chunk of lists'); assert.match(String(turns.why), /^0 of/u, 'lists do not move the canary');
    q.w.now += 60_000; const second = await x.round(); assert.deepEqual(second.chunks, [{ branch: 'find-lines', organ: 'src/product', cells: 2 }], `a is measured with c; why: ${String(second.why)}`);
    x.put(x.busy, 'c\n');   // somebody else measures c
    // The text changes after the lock: the old list does not count any more.
    Object.assign(x.board[0]!, { contract: contractOf('a', 'a is fixed for nobody') }); q.w.now += 60_000; assert.equal(((await x.round()).chunks as { branch: string }[])[0]?.branch, 'write-list');
    // A branch nobody can build stands in front of one that can be built: only that branch is passed over.
    const y = liveHq(ctx.universeRoot, 'front', { a: 'red' }, ['a']); await y.round(); const file = join(y.home, 'loop-agents/grid/green-command-plan.json'), plan = JSON.parse(readFileSync(file, 'utf8')) as { chunks: unknown[] };
    y.put(file, JSON.stringify({ ...plan, chunks: [{ branch: 'new-scene', organ: 'src/product', cells: ['b'] }, ...plan.chunks] })); assert.deepEqual(Object.keys((await y.lent()).goals), ['a'], 'the branch behind it starts');
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the list does not come before the measuring', diff: saw(error) }; }
} }];
