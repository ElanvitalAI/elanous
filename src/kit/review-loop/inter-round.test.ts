// REVIEW-INTER-ROUND-TRIAGE — the 12-08~12-09 round-cap replay (fixtures/round-cap-1209.json · 18 PRs the land train skipped with
// `round-cap`) and the synthetic edges of the verdict table. Source of the hand replay: seat-state OP ROUND-CAP-TRIAGE-1209.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fixture from './fixtures/round-cap-1209.json';
import { loadInterRoundPolicy, readSavedRounds, ROUND_VERDICTS, triageRound, type InterRoundInput, type RoundVerdict } from './inter-round.js';

const policy = loadInterRoundPolicy();
const now = new Date('2026-12-09T04:00:00Z');
const prs = (fixture as { prs: InterRoundInput[] }).prs;

test('the 18 round-cap PRs each end in exactly one verdict with a prescription row', () => {
  const counts: Partial<Record<RoundVerdict, number>> = {};
  for (const pr of prs) {
    const t = triageRound(pr, policy, now)!;
    expect(ROUND_VERDICTS).toContain(t.verdict);
    expect(t.prescription.actor).toBe(policy.prescriptions[t.verdict].actor);
    expect(t.prescription.verify).toBe(policy.prescriptions[t.verdict].verify);
    expect(Date.parse(t.prescription.due)).toBeGreaterThan(now.getTime());
    counts[t.verdict] = (counts[t.verdict] ?? 0) + 1;
  }
  expect(prs.length).toBe(18);
  expect(counts).toEqual({ 'security-only': 1, continue: 6, split: 5, prove: 1, 'brain-swap': 2, delegate: 3 });
});

test('the open PRs get the hand-replay verdicts', () => {
  const verdict = (n: number) => triageRound(prs.find(p => p.pr === n)!, policy, now)!.verdict;
  expect(verdict(44387)).toBe('security-only'); // r5 snapshot renderer reaches loopback/metadata
  expect(verdict(44400)).toBe('split');         // release/undo/sync edges → child cell
  expect(verdict(44233)).toBe('split');         // the one finding is a narrow-screen edge
  expect(verdict(44214)).toBe('prove');         // stub instead of the real ChatLayout
  expect(verdict(44153)).toBe('continue');      // the step-grid core finding came back in 2 rounds — under brain_swap_same_core_rounds 3
  expect(verdict(43890)).toBe('brain-swap');    // the same core finding in 4 rounds
  expect(verdict(43013)).toBe('delegate');      // the triage already rejected all five as over-strict
  expect(verdict(44174)).toBe('delegate');      // old-main wire compatibility = stale
  expect(verdict(43813)).toBe('continue');      // the last round passed
  expect(verdict(44140)).toBe('continue');
});

const round = (mustFix: string[], reviewer = 'terra', head = 'a'.repeat(40)) => ({ head, reviewer, verdict: mustFix.length ? 'fail' : 'pass', mustFix });

test('round 1 classifies core and edge without inventing a previous review', () => {
  const t = triageRound({ pr: 1, rounds: [round(['parser returns the wrong value', 'retry after timeout opens two panes'])] }, policy, now)!;
  expect(t.findings.map(f => f.class)).toEqual(['core', 'edge']);
  expect(t.facts.new).toBe(2);
  expect(t.facts.resolved).toBe(0);
  expect(t.facts.repeated).toBe(0);
  expect(t.facts.diffGrowth).toBeNull();
  expect(t.facts.reviewerDrift).toBe(false);
});

test('E1: scope and edge findings split off and the PR lands core-only', () => {
  const t = triageRound({ pr: 2, rounds: [
    round(['`a.ts` drops the cursor when the first reply arrives late']),
    round(['`a.ts` loses the draft on a narrow window under 480px 이하', 'a retry after a timeout opens two panes']),
  ] }, policy, now)!;
  expect(t.verdict).toBe('split');
  expect(t.prescription.actor).toBe(policy.prescriptions.split.actor);
});

test('E2: the same core finding over brain_swap_same_core_rounds rounds is a repair mission on a different brain', () => {
  const core = '`ledger.ts` writes the row before the lock is held, so two writers both append the same id';
  const again = (n: number) => Array.from({ length: n }, () => round([`앞 지적(직전 head must #1): ${core}`]));
  const short = triageRound({ pr: 3, rounds: [round(['`x.ts` other defect']), round([core]), ...again(policy.brainSwapSameCoreRounds - 2)] }, policy, now)!;
  expect(short.verdict).not.toBe('brain-swap');
  const t = triageRound({ pr: 3, rounds: [round(['`x.ts` other defect']), round([core]), ...again(policy.brainSwapSameCoreRounds - 1)] }, policy, now)!;
  expect(t.facts.repeated).toBe(1);
  expect(t.verdict).toBe('brain-swap');
});

test('readSavedRounds reads one round per head oldest first and the triage rejections', () => {
  const dir = mkdtempSync(join(tmpdir(), 'inter-round-'));
  try {
    mkdirSync(join(dir, 'review-results'));
    const w = (name: string, row: object) => writeFileSync(join(dir, 'review-results', name), JSON.stringify(row));
    const h1 = '1'.repeat(40); const h2 = '2'.repeat(40);
    w(`pr-7-${h2.slice(0, 12)}.json`, { pr: '7', reviewed: true, headCommit: h2, at: '2026-12-09T02:00:00Z', verdict: 'fail', mustFix: ['`pane.ts` keeps the old label after reload'], respondedModel: 'r2' });
    w(`pr-7-${h1.slice(0, 12)}.json`, { pr: '7', reviewed: true, headCommit: h1, at: '2026-12-09T01:00:00Z', verdict: 'fail', mustFix: ['`cell.ts` drops the cursor'], reviewInputChars: 10 });
    w(`triage-7-${h2.slice(0, 12)}.json`, { verdict: 'clear', headCommit: h2, rejected: [{ text: '`pane.ts` keeps the old label after reload', why: 'over-strict' }] });
    w(`pr-8-${h1.slice(0, 12)}.json`, { pr: '8', reviewed: true, headCommit: h1, at: '2026-12-09T03:00:00Z', verdict: 'fail', mustFix: ['x'] });
    const r = readSavedRounds(7, dir);
    expect(r.rounds.map(x => x.head)).toEqual([h1, h2]);
    expect(r.rounds[0]!.diffChars).toBe(10);
    expect(r.rejected).toEqual(['`pane.ts` keeps the old label after reload']);
    expect(triageRound({ pr: 7, ...r }, policy, now)!.verdict).toBe('delegate');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('reroll when main moved a lot on the PR files and the PR did not merge it', () => {
  const rounds = [round(['`a.ts` one defect']), round(['`b.ts` another defect'])];
  expect(triageRound({ pr: 4, rounds, prFiles: 4, mainTouches: 20 }, policy, now)!.verdict).toBe('reroll');
  expect(triageRound({ pr: 4, rounds, prFiles: 4, mainTouches: 20, mainMergedSinceReview: true }, policy, now)!.verdict).not.toBe('reroll');
});

test('security-4 findings come first and name their class', () => {
  const t = triageRound({ pr: 5, rounds: [round(['`a.ts` x']), round(['the renderer can reach loopback and the cloud metadata address'])] }, policy, now)!;
  expect(t.verdict).toBe('security-only');
  expect(t.findings[0]!.security4).toBe('auth');
});

test('facts: reviewer drift and diff growth', () => {
  const t = triageRound({ pr: 6, rounds: [{ ...round(['`a.ts` x']), diffChars: 100 }, { ...round([], 'grok'), diffChars: 200 }] }, policy, now)!;
  expect(t.facts.reviewerDrift).toBe(true);
  expect(t.facts.diffGrown).toBe(true);
  expect(t.facts.resolved).toBe(1);
  expect(t.verdict).toBe('continue');
});
