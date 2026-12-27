import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { causeOf, clashHour, clashHours, HOUR, noteClashHour, type HeadMoveRow } from './clash-hour.js';

const T = 1_798_182_000_000 - (1_798_182_000_000 % HOUR);
const row = (pr: number, event: string, at: number, more: Partial<HeadMoveRow> = {}): HeadMoveRow => ({ pr, head: 'a'.repeat(40), observed: T, at, event, ...more }); // not-policy: length of a commit name

test('one hour counts each head once, by its last answer, and names the three causes most named', () => {
  const lost = 'LLM could not resolve: src/a.ts (door=not-kept a · difficulty=revert-suspect lost 1 added line(s): x · hard=unavailable)';
  const h = clashHour([
    row(9, 'queued', T - 5), row(9, 'queued', T + 1), row(9, 'attempt', T + 2), row(9, 'success', T + 3, { how: 'brain' }),
    row(1, 'queued', T), row(1, 'retry', T + 4, { why: 'merge-conflict', said: lost }), row(1, 'success', T + 9),
    row(2, 'queued', T + 1), row(2, 'retry', T + 5, { why: 'merge-conflict', said: lost }), row(3, 'clash', T + 6, { said: lost }),
    row(4, 'retry', T + 6, { why: 'Error: remote job failed' }), row(5, 'retry', T + 7, { said: '11 new type error(s): src/x.ts' }), row(6, 'skip', T + 8, { why: 'head moved' }), row(7, 'success', T + HOUR),
  ], T);
  expect([h.came, h.alone, h.brain, h.unsolved]).toEqual([6, 1, 1, 5]); // not-policy: the rows above: 1 to 6 came, 9 came before, 7 after
  expect(h.reasons).toEqual([['the answer loses a line or brings an old one back', 2], ['new type errors', 1], ['the machine failed', 1]]);
  expect(h.line).toBe('clashes that came 6 · solved alone 1 · solved by a brain 1 · not solved 5 (the answer loses a line or brings an old one back 2, new type errors 1, the machine failed 1)');
});
test('the last brain that answered names the cause; names of files and numbers do not split it', () => {
  expect(causeOf('LLM could not resolve: src/a.ts (door=not-kept a · difficulty=invalid · hard=not asked again)')).toBe('the answer is not usable text');
  expect(causeOf('stale base of #51234 in src/a.ts')).toBe(causeOf('stale base of #5 in src/b.ts'));
});
test('a full hour is written once', () => {
  const root = mkdtempSync(join(tmpdir(), 'clash-hour-'));
  try {
    let read = 0; const rows = () => { read++; return [row(1, 'queued', T + 1)]; };
    expect(noteClashHour(root, rows, T + HOUR + 5)?.came).toBe(1); expect(noteClashHour(root, rows, T + HOUR + 9)).toBeNull(); expect(read).toBe(1);
    expect(noteClashHour(root, rows, T + 4 * HOUR)?.came).toBe(0); // it stood still for three hours: each has its line
    expect(clashHours(root).map(h => (Date.parse(h.from) - T) / HOUR)).toEqual([0, 1, 2, 3]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
