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
