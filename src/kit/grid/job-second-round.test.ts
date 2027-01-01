import { expect, test } from 'bun:test';
import type { CarryBook } from './carry.js';
import { envelopeId, type WorkEnvelope } from './envelope.js';
import { hadOf } from './job.js';

const piece = (n: string) => ({ schema: 'grid-envelope@1', kind: 'k', do: n, done: [{ id: 'D1', text: 't' }], write: [`${n}.ts`], inputs: [], skills: [], limits: { minutes: 1, gb: 1, tries: 1 }, result: 'commit', never: [], ask: 'OP' }) as unknown as WorkEnvelope;
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(piece) as [WorkEnvelope, WorkEnvelope, WorkEnvelope, WorkEnvelope], id = envelopeId;

test('the second round gets the commit and the last word of a piece that waits for its reader, and nothing of any other', () => {
  const rows = [
    { envelope: id(a), settled: 'again', why: 'broke' }, { envelope: id(a), settled: 'said', head: 'h1', lines: [{ id: 'D1' }], complete: true, open: [], makers: ['m'], attempt: 2 }, { envelope: id(a), settled: 'said', head: 'h1', open: [], why: 'the readers are busy' }, { envelope: id(a), settled: 'unread', head: 'h1', why: 'cannot tell' },
    { envelope: id(b), settled: 'said', head: 'h2', attempt: 1 }, { envelope: id(b), settled: 'objected', head: 'h2', why: 'no' },
    { envelope: id(c), settled: 'said', head: 'h3' },   // HQ never got this commit
    { envelope: id(d), settled: 'said', head: 'h4' }, { envelope: id(d), settled: 'agreed', head: 'h4' },
  ];
  const book = { rows, kept: { [id(a)]: ['h0', 'h1'], [id(b)]: ['h2'], [id(d)]: ['h4'] } } as unknown as CarryBook;
  expect(hadOf([book], [a, b, c, d])).toEqual({ rows: [{ envelope: id(a), settled: 'said', head: 'h1', lines: [{ id: 'D1' }], complete: true, open: [], makers: ['m'] }, { envelope: id(b), settled: 'said', head: 'h2' }, { envelope: id(b), settled: 'objected', head: 'h2', why: 'no' }], kept: { [id(a)]: ['h1'], [id(b)]: ['h2'] } });
  expect(hadOf([book], [c])).toEqual({ rows: [], kept: {} });
});
