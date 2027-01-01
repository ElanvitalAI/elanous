// Situation: envelopes and captains must preserve evidence across bodies.
// Complication: nested ordering, repeated receipts, and parent paths are easy to miss.
// Question: are these edge cases kept deterministic and isolated?
// Answer: exercise each boundary with a small independent test.
import { expect, test } from 'bun:test';
import { envelope } from '../../ux-sim/sim-world/fleet/grid-work-envelope.js';
import { envelopeId, parseEnvelope, readReceipt, toBody } from './envelope.js';
import { lockedHash, type LockedCell } from './green-measure.js';
import { runCaptain } from './captain.js';

test('hash sorts keys at every depth', () => {
  const a = envelope();
  const b = envelope({ limits: Object.fromEntries(Object.entries(a.limits).reverse()) as typeof a.limits, done: [{ text: a.done[0]!.text, id: 'D1' }, ...a.done.slice(1)] });
  expect(envelopeId(a)).toBe(envelopeId(b));
});
test('measurement payload is checked and absent payload preserves the envelope id', () => {
  const base = envelope({ verb: 'make', gives: 'code' });
  const cell: LockedCell = { cell: 'A', rows: [['R', 'A row']], parts: [{ row: 'R', part: 'P', kind: 'promise', event: 'event', expect: 'expect' }], written_by: 'writer', second_reader: 'reader', at: 'now', sha256: '' };
  cell.sha256 = lockedHash(cell);
  const measured = { ...base, measurement: { locked: [cell], patches: {}, stored: [] } };
  expect(envelopeId({ ...base, measurement: undefined })).toBe(envelopeId(base));
  expect(parseEnvelope(measured).ok).toBe(true);
  expect(parseEnvelope({ ...measured, measurement: { ...measured.measurement, locked: [{ ...cell, sha256: '0'.repeat(64) }] } }).ok).toBe(false);
  expect(toBody(measured, 'subagent').text).toContain('Do not change, join or omit locked parts');
});
test('last matching receipt block overrides an earlier quoted block', () => {
  const e = envelope(), id = envelopeId(e);
  const r = readReceipt(e, `GRID_RECEIPT ${id}\nD1 proven old\nGRID_END\nGRID_RECEIPT ${id}\nD1 not-done new\nGRID_END`);
  expect(r.lines[0]).toEqual({ id: 'D1', state: 'not-done', by: 'new' });
  expect(r.complete).toBe(false);
});
test('an oversized data answer is not silently shortened into a result', () => {
  const e = envelope({ gives: 'data', write: [], done: [{ id: 'D1', text: 'Result is complete' }] });
  const r = readReceipt(e, `GRID_RECEIPT ${envelopeId(e)}\nD1 proven answer is ready\nanswer ${'x'.repeat(8001)}\nlesson {"text":"Check first","evidence":"proof"}\nGRID_END`);
  expect(r.lessons).toEqual([{ text: 'Check first', evidence: 'proof' }]);
  expect(r.answer).toBeUndefined();
  expect(r.complete).toBe(false);
  expect(r.lines[0]).toEqual({ id: 'D1', state: 'not-measured', by: 'data answer exceeds the allowed length: 8001 of 8000 characters' });
  const atCap = readReceipt(e, `GRID_RECEIPT ${envelopeId(e)}\nD1 proven ready\nanswer ${'x'.repeat(8000)}\nGRID_END`);
  expect(atCap.answer?.length).toBe(8000);
  expect(atCap.complete).toBe(true);
});
test('an answer goes on over its lines, up to the next condition or lesson', () => {
  const e = envelope({ gives: 'data', write: [], done: [{ id: 'D1', text: 'Result is complete' }] }), id = envelopeId(e);
  const r = readReceipt(e, `GRID_RECEIPT ${id}\nD1 proven ready\nanswer the first line\n\n- old: a\n- new: b\nlesson {"text":"Check first","evidence":"proof"}\nGRID_END`);
  expect(r.answer).toBe('the first line\n\n- old: a\n- new: b'); expect(r.lessons?.length).toBe(1);
  expect(readReceipt(e, `GRID_RECEIPT ${id}\nanswer first\nsecond\nD1 proven ready\nGRID_END`).answer).toBe('first\nsecond');
  expect(readReceipt(e, `GRID_RECEIPT ${id}\nD1 proven ready\nanswer <short free text>\nGRID_END`).answer).toBeUndefined();
  const under = readReceipt(e, `GRID_RECEIPT ${id}\nD1 proven ready\nanswer\nfirst\n- second\nGRID_END`);
  expect([under.answer, under.lines[0]!.by]).toEqual(['first\n- second', 'ready']);
  expect(readReceipt(e, `GRID_RECEIPT ${id}\nD1 proven ready\nanswer\nGRID_END`).answer).toBeUndefined();
  expect(readReceipt(e, `GRID_RECEIPT ${id}\nD1 proven ready\nanswer first\nanswer\nGRID_END`).answer).toBe('first\nanswer');
});
test('different verbs and result kinds never share a body', async () => {
  const base = envelope({ write: ['src/dir'] });
  const work = [base, { ...base, do: 'other verb', verb: 'verify' as const }, { ...base, do: 'other kind', gives: 'data' as const }];
  const groups: number[] = [];
  await runCaptain({ lease: { batch: 'b', captain: 'c', until: 100, envelopes: work }, places: 3, now: () => 0, renew: () => 100,
    batch: group => { groups.push(group.length); return []; }, settle: () => 'stuck' });
  expect(groups.sort()).toEqual([1, 1, 1]);
});
test('a folder and its descendant are placed in one group', async () => {
  const a = envelope({ do: 'folder', write: ['src/dir'] }), b = envelope({ do: 'file', write: ['src/dir/file.ts'] });
  const groups: string[][] = [];
  const out = await runCaptain({ lease: { batch: 'b', captain: 'c', until: 100, envelopes: [a, b] }, places: 2, now: () => 0, renew: () => 100,
    batch: group => { groups.push(group.map(e => e.do)); return group.map(e => ({ envelope: envelopeId(e), reply: `GRID_RECEIPT ${envelopeId(e)}\n${e.done.map(d => `${d.id} proven yes`).join('\n')}\nGRID_END` })); },
    settle: r => r.complete ? 'taken' : 'stuck' });
  expect(groups).toEqual([['folder', 'file']]); expect(out.done).toBe(2);
});
