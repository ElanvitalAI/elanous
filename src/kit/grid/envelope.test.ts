// Situation: envelopes and captains must preserve evidence across bodies.
// Complication: nested ordering, repeated receipts, and parent paths are easy to miss.
// Question: are these edge cases kept deterministic and isolated?
// Answer: exercise each boundary with a small independent test.
import { expect, test } from 'bun:test';
import { envelope } from '../../ux-sim/sim-world/fleet/grid-work-envelope.js';
import { envelopeId, readReceipt } from './envelope.js';
import { runCaptain } from './captain.js';

test('hash sorts keys at every depth', () => {
  const a = envelope();
  const b = envelope({ limits: Object.fromEntries(Object.entries(a.limits).reverse()) as typeof a.limits, done: [{ text: a.done[0]!.text, id: 'D1' }, ...a.done.slice(1)] });
  expect(envelopeId(a)).toBe(envelopeId(b));
});
test('last matching receipt block overrides an earlier quoted block', () => {
  const e = envelope(), id = envelopeId(e);
  const r = readReceipt(e, `GRID_RECEIPT ${id}\nD1 proven old\nGRID_END\nGRID_RECEIPT ${id}\nD1 not-done new\nGRID_END`);
  expect(r.lines[0]).toEqual({ id: 'D1', state: 'not-done', by: 'new' });
  expect(r.complete).toBe(false);
});
test('a folder and its descendant are placed in one group', async () => {
  const a = envelope({ do: 'folder', write: ['src/dir'] }), b = envelope({ do: 'file', write: ['src/dir/file.ts'] });
  const groups: string[][] = [];
  const out = await runCaptain({ lease: { batch: 'b', captain: 'c', until: 100, envelopes: [a, b] }, places: 2, now: () => 0, renew: () => 100,
    batch: group => { groups.push(group.map(e => e.do)); return group.map(e => ({ envelope: envelopeId(e), reply: `GRID_RECEIPT ${envelopeId(e)}\n${e.done.map(d => `${d.id} proven yes`).join('\n')}\nGRID_END` })); },
    settle: r => r.complete ? 'taken' : 'stuck' });
  expect(groups).toEqual([['folder', 'file']]); expect(out.done).toBe(2);
});
