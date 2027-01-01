import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectSavedReviewForDelta } from './self-review-cli.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

/** Two saved rounds of one PR: `first` (r1) and `second` (r2), with the given file times in seconds. */
function saved(firstTime: number, secondTime: number): string {
  const root = mkdtempSync(join(tmpdir(), 'saved-review-order-')); roots.push(root);
  const dir = join(root, 'review-results'); mkdirSync(dir);
  for (const [head, at, time, must] of [['a'.repeat(40), '2026-12-18T06:00:00Z', firstTime, 'first'], ['b'.repeat(40), '2026-12-18T07:00:00Z', secondTime, 'second']] as const) {
    const file = join(dir, `pr-7-${head.slice(0, 12)}.json`);
    writeFileSync(file, JSON.stringify({ pr: '7', headCommit: head, at, reviewed: true, verdict: 'fail', mustFix: [must], reviewInputChars: 10, reviewDurationMs: 10 }));
    utimesSync(file, time, time);
  }
  return root;
}
const base = (root: string) => {
  const chosen = selectSavedReviewForDelta('7', undefined, root);
  return 'review' in chosen ? chosen.review.headCommit[0] : chosen.error;
};

test('two rounds saved in the same tick of the clock: the later review is the base', () => {
  expect(base(saved(1_000, 1_000))).toBe('b');
});
test('otherwise the file written last is the base', () => {
  expect(base(saved(1_000, 2_000))).toBe('b');
  expect(base(saved(2_000, 1_000))).toBe('a');
});
