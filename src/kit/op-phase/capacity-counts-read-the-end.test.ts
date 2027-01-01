// The counts of a phase row («done in the last hour») read the end of an event file, once for all of them. Each test compares them with
// the count over the whole file, which is what every pass read before (12-29: 1.1 GB three times, 6.9 GB at the peak).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PhaseSubscription } from './index.js';
import { countRecent, readCapacityFields } from './live.js';

const NOW = Date.parse('2026-12-29T00:00:00Z'), MINUTE = 60_000; // 출처: 내부 문서 `OP-PHASE` §5 (one minute in ms · unit)
let root = '', file = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'phase-counts-')); file = join(root, 'events.jsonl'); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const row = (ago: number, ev: string, why = '') => JSON.stringify({ at: new Date(NOW - ago * MINUTE).toISOString(), ev, why });
const count = (ev: string, windowMin: number) => ({ file: '{stateRoot}/events.jsonl', path: [], jsonl: true, count: { where: { ev }, windowMin } });
const subOf = (capacity: PhaseSubscription['capacity']): PhaseSubscription => ({ actor: 'GATE-DESK', agentId: 'gate-desk', knobs: {}, capacity });
const sub = subOf({ rate_per_h: count('done', 60), executed: count('launched', 60), failed: count('failed', 15) });
const whole = () => {
  const text = readFileSync(file, 'utf8');
  return { rate_per_h: countRecent(text, { ev: 'done' }, NOW - 60 * MINUTE, NOW), executed: countRecent(text, { ev: 'launched' }, NOW - 60 * MINUTE, NOW), failed: countRecent(text, { ev: 'failed' }, NOW - 15 * MINUTE, NOW) };
};
const EV = ['done', 'launched', 'failed', 'placement'];

test('a long file whose cut falls inside a row, or inside a letter, counts as the whole file does', () => {
  // Rows of four minutes ago to three days ago; the length moves by one byte, so the cut passes through every place of a row.
  const old = Array.from({ length: 9000 }, (_, i) => row(4320 - i * 0.48, EV[i % 4]!, '막힘 '.repeat(40)));
  for (let shift = 0; shift < 9; shift++) {
    writeFileSync(file, `${old.join('\n')}\n${row(3, 'done', 'x'.repeat(shift))}\n`);
    expect(readCapacityFields(sub, root, NOW)).toEqual(whole());
  }
  expect(readFileSync(file).length).toBeGreaterThan(2 << 20); // the first cut is 1 MB
  expect(whole().rate_per_h).toBeGreaterThan(20);
});

test('one row longer than the cut, torn rows and rows of a slow pass change nothing', () => {
  const rows = Array.from({ length: 3000 }, (_, i) => row(3000 - i, EV[i % 4]!, 'y'.repeat(300)));
  rows.splice(2990, 0, row(9, 'done', 'z'.repeat(3 << 20)), '{"at":"2026-12-28T23', '{"ev":"done"}');
  rows.splice(2970, 0, row(58, 'launched'), row(70, 'failed'), row(-5, 'done')); // stamped long before they were written, and after now
  for (const end of ['\n', '', '\n{"at":"2026-12-28T23:59:00.000Z","ev":"do']) {
    writeFileSync(file, rows.join('\n') + end);
    expect(readCapacityFields(sub, root, NOW)).toEqual(whole());
  }
});

test('a file that was rotated is counted from its own rows, an empty one is nothing, a missing one is unknown', () => {
  writeFileSync(file, Array.from({ length: 200 }, (_, i) => row(200 - i, 'done')).join('\n') + '\n');
  expect(readCapacityFields(sub, root, NOW).rate_per_h).toBe(60);
  renameSync(file, `${file}.1`);
  expect(readCapacityFields(sub, root, NOW)).toEqual({ rate_per_h: null, executed: null, failed: null });
  writeFileSync(file, '');
  expect(readCapacityFields(sub, root, NOW)).toEqual({ rate_per_h: 0, executed: 0, failed: 0 });
  appendFileSync(file, `${row(2, 'done')}\n${row(1, 'failed')}\n`);
  expect(readCapacityFields(sub, root, NOW)).toEqual({ rate_per_h: 1, executed: 0, failed: 1 });
  expect(readCapacityFields(sub, root, NOW)).toEqual(whole());
});

test('all counts of a file come from one read, as far back as the widest window', () => {
  writeFileSync(file, `${row(200, 'done')}\n${row(100, 'done')}\n${row(5, 'done')}\n`);
  const first = count('done', 10), wide = count('done', 150);
  // A row that arrives while the first count is taken belongs to the next pass for every count of this one.
  Object.defineProperty(first.count, 'where', { get: () => { appendFileSync(file, `${row(1, 'done')}\n`); return { ev: 'done' }; } });
  expect(readCapacityFields(subOf({ rate_per_h: first, executed: wide }), root, NOW)).toEqual({ rate_per_h: 1, executed: 2 });
});
