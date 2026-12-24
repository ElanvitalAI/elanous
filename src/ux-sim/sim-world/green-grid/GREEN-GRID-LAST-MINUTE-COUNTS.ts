import assert from 'node:assert/strict';
import { chunkEnd } from '../../../kit/fleet-conductor/lend-chunk.js';
import { carryingIsOver, checksEnd } from '../../../kit/grid/carry.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { chunkOf } from '../fleet/grid-borrows.js';
import type { SimWorldScenario } from '../types.js';
import { runGrid } from './world.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-GRID-LAST-MINUTE-COUNTS', title: 'What was measured when the time of a chunk ends is still checked, for a bounded while, and counts only after the check', async run(ctx) {
  try {
    const seen = await runGrid(ctx.universeRoot, 20, 'twenty'); ctx.recorder.event('green-grid', { ...seen });
    assert.deepEqual(seen.broken.filter(x => x.startsWith('3:')), [], 'seed 20 loses no result');
    const { book } = await chunkOf(ctx.universeRoot, 'last-minute', { pieces: 1, hosts: 1, want: 0 }), id = envelopeId(book.chunk.envelopes[0]!), head = 'a'.repeat(40), data = { envelope: id, head, results: [], whole: [], left: [], proposals: [] };
    const over = (now: number): boolean => carryingIsOver(book, { now: () => now }), result = (): string | undefined => chunkEnd(book, 0, book.until, 'time').pieces.get(id)?.result;
    book.rows = [{ envelope: id, head, settled: 'measured' }]; book.kept = { [id]: [head] }; book.checks = { [id]: { head, data, sampled: [], tries: 1, past: [], yes: true } };
    assert.equal(over(book.until + 1), false, 'its check is not saved yet'); assert.notEqual(result(), 'taken', 'an unsaved yes does not count'); assert.equal(over(checksEnd(book) + 1), true, 'bounded');
    book.checks[id]!.saved = true; assert.equal(over(book.until + 1), true); assert.equal(result(), 'taken');
    book.kept = { [id]: ['b'.repeat(40)] }; assert.notEqual(result(), 'taken', 'another commit does not count');
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the last result is lost', diff: String(error).slice(0, 1200) }; }
} }];
