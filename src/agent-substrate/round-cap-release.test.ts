// REVIEW-INTER-ROUND-TRIAGE — the three round-cap defects found in the 12-09 replay (seat-state OP ROUND-CAP-TRIAGE-1209):
// ① the review loop's triage file counted as a round (#43013 · #42944) · ② a pass on the current head, or a main merge on top of a
// passing head, still capped (#44140 · #43813 · #43013) · ③ a DELEGATION review-waiver row did not release the cap (#44174).
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { greenIntakeReviewOverCap, greenIntakeRoundCapRelease } from './self-review-cli.js';
import { REVIEW_CAP_R5_LIMIT } from './review-cap-policy.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function root(): string {
  const r = mkdtempSync(join(tmpdir(), 'round-cap-'));
  mkdirSync(join(r, 'review-results'));
  roots.push(r);
  return r;
}
const sha = (n: number) => n.toString(16).padStart(12, '0') + 'b'.repeat(28);
function round(r: string, pr: number, head: string, verdict: string, at: number) {
  writeFileSync(join(r, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
    pr: String(pr), reviewed: true, verdict, headCommit: head, reviewedAt: at, mustFix: verdict === 'fail' ? ['`a.ts` defect'] : [],
  }));
}
function triage(r: string, pr: number, head: string) {
  writeFileSync(join(r, 'review-results', `triage-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ verdict: 'clear', headCommit: head, by: 'loop:review-loop' }));
}

test('① the triage file is not a round: four rounds and a triage do not reach the cap', () => {
  const r = root();
  for (let i = 1; i < REVIEW_CAP_R5_LIMIT; i += 1) round(r, 43013, sha(i), 'fail', i);
  triage(r, 43013, sha(REVIEW_CAP_R5_LIMIT - 1));
  expect(greenIntakeReviewOverCap(43013, sha(99), r)).toBe(false);
});

test('② a pass on the current head releases the cap · a new unreviewed head stays capped', () => {
  const r = root();
  for (let i = 1; i <= REVIEW_CAP_R5_LIMIT + 2; i += 1) round(r, 44140, sha(i), i === REVIEW_CAP_R5_LIMIT + 2 ? 'pass' : 'fail', i);
  expect(greenIntakeRoundCapRelease(44140, sha(REVIEW_CAP_R5_LIMIT + 2), r)).toBe('pass-on-head');
  expect(greenIntakeReviewOverCap(44140, sha(REVIEW_CAP_R5_LIMIT + 2), r)).toBe(false);
  expect(greenIntakeReviewOverCap(44140, sha(99), r)).toBe(true);
});

test('② a triage `clear` on the head counts as cleared', () => {
  const r = root();
  for (let i = 1; i <= REVIEW_CAP_R5_LIMIT; i += 1) round(r, 42944, sha(i), 'fail', i);
  triage(r, 42944, sha(REVIEW_CAP_R5_LIMIT));
  expect(greenIntakeRoundCapRelease(42944, sha(REVIEW_CAP_R5_LIMIT), r)).toBe('pass-on-head');
});

test('③ a DELEGATION waiver row on the head releases the cap', () => {
  const r = root();
  for (let i = 1; i <= REVIEW_CAP_R5_LIMIT + 1; i += 1) round(r, 44174, sha(i), 'fail', i);
  const head = sha(REVIEW_CAP_R5_LIMIT + 1);
  expect(greenIntakeReviewOverCap(44174, head, r)).toBe(true);
  expect(greenIntakeReviewOverCap(44174, head, r, { delegatedHeads: new Set([head]) })).toBe(false);
  expect(greenIntakeRoundCapRelease(44174, head, r, { delegatedHeads: new Set([sha(1)]) })).toBeNull();
});

test('② a main merge on top of a passing head releases the cap (real git)', () => {
  const r = root();
  const repo = join(r, 'repo');
  mkdirSync(repo);
  const g = (...args: string[]) => {
    const out = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
    return { status: out.status, stdout: out.stdout ?? '', stderr: out.stderr ?? '' };
  };
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'base.txt'), 'base\n'); g('add', '.'); g('commit', '-qm', 'base');
  g('checkout', '-qb', 'pr');
  writeFileSync(join(repo, 'pr.txt'), 'pr\n'); g('add', '.'); g('commit', '-qm', 'pr');
  const reviewed = g('rev-parse', 'HEAD').stdout.trim();
  g('checkout', '-q', 'main');
  writeFileSync(join(repo, 'main.txt'), 'main\n'); g('add', '.'); g('commit', '-qm', 'main moves');
  const main = g('rev-parse', 'HEAD').stdout.trim();
  g('checkout', '-q', 'pr'); g('merge', '-q', '--no-edit', 'main');
  const merged = g('rev-parse', 'HEAD').stdout.trim();
  for (let i = 1; i < REVIEW_CAP_R5_LIMIT; i += 1) round(r, 43813, sha(i), 'fail', i);
  round(r, 43813, reviewed, 'pass', REVIEW_CAP_R5_LIMIT);
  const facts = { git: (args: string[]) => g(...args), baseRefOid: main };
  expect(greenIntakeRoundCapRelease(43813, merged, r, facts)).toBe('main-merge-over-pass');
  expect(greenIntakeReviewOverCap(43813, merged, r, facts)).toBe(false);
  expect(greenIntakeReviewOverCap(43813, merged, r)).toBe(true); // no git → the merge cannot be recognised → the cap binds
});

// REVIEW-DISPOSITION-CARRY-FORWARD 1차 · REVIEW-ROUND-BY-DIFF (audit 12-11 §3 ⑦): the identity door counts the rounds.
// `same` stands in for kit/receipt-identity: heads with the same tag are one PR-own change.
const sameBy = (tag: (h: string) => string) => (a: string, b: string) =>
  tag(a) === tag(b) ? { same: true as const, via: 'patch-id' as const, patchId: 'p'.repeat(40) } : { same: false as const, unmeasured: false, reason: 'PR-own diff changed' };

test('⑦ five saved rounds on two PR-own changes ⊕ a main-merge head: capped by head count · not capped by the identity door', () => {
  const r = root();
  for (let i = 1; i <= REVIEW_CAP_R5_LIMIT; i += 1) round(r, 45970, sha(i), 'fail', i);
  const tag = (h: string) => (parseInt(h.slice(0, 12), 16) <= 2 ? 'A' : 'B'); // heads 1–2 = change A · 3–5 and 99 = change B
  expect(greenIntakeReviewOverCap(45970, sha(99), r)).toBe(true);
  expect(greenIntakeReviewOverCap(45970, sha(99), r, { same: sameBy(tag) })).toBe(false);
});

test('⑦ five distinct changes still cap a sixth change through the door · its main merge does not (same change as round 5)', () => {
  const r = root();
  for (let i = 1; i <= REVIEW_CAP_R5_LIMIT; i += 1) round(r, 45971, sha(i), 'fail', i);
  const tag = (h: string) => { const n = parseInt(h.slice(0, 12), 16); return n === 98 ? String(REVIEW_CAP_R5_LIMIT) : String(n); };
  expect(greenIntakeReviewOverCap(45971, sha(99), r, { same: sameBy(tag) })).toBe(true);
  expect(greenIntakeReviewOverCap(45971, sha(98), r, { same: sameBy(tag) })).toBe(false);
});

test('⑦ the door replaces the main-merge-only classifier: a delegation / pass on a head of the same change releases the cap', () => {
  const r = root();
  for (let i = 1; i <= REVIEW_CAP_R5_LIMIT + 1; i += 1) round(r, 45972, sha(i), 'fail', i);
  const tag = (h: string) => { const n = parseInt(h.slice(0, 12), 16); return String(n === 99 ? REVIEW_CAP_R5_LIMIT + 1 : n); };
  const same = sameBy(tag);
  expect(greenIntakeRoundCapRelease(45972, sha(99), r, { same })).toBeNull();
  expect(greenIntakeRoundCapRelease(45972, sha(99), r, { same, delegatedHeads: new Set([sha(REVIEW_CAP_R5_LIMIT + 1)]) })).toBe('main-merge-over-delegated');
  // An unmeasured identity never merges (fail closed): no release.
  const unmeasured = () => ({ same: false as const, unmeasured: true, reason: 'new: head unreadable' });
  expect(greenIntakeRoundCapRelease(45972, sha(99), r, { same: unmeasured, delegatedHeads: new Set([sha(REVIEW_CAP_R5_LIMIT + 1)]) })).toBeNull();
});
