// JUD-KINGDOM-LOOP-TAKEOVER — the review mix's independence rule (review-mix.yaml `independence`) ⊕ the judge butler's security-only
// request (judge-standards.yaml security4.review_request) ⊕ the review loop's ledger waits. Literal expectations (rule 11).
import { afterAll, expect, test } from 'bun:test';
import { decideStanding, loadJudgeStandards } from '../judge-standards/index.js';
import { judgeRequestWaits, mergeWaits } from '../review-loop/index.js';
import { memoryReviewLedgerStore, parseReviewStagePolicy, projectReviewLedger, recordReviewResult, requestReview, type ReviewIo } from '../stage-ledger/review.js';
import { authorFamilies, decideReviewer, loadReviewMixPolicy, parseReviewMixPolicy, type ReviewSignals } from './index.js';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { llmPackView } from '../resource-facts/llm-pack.js';
import { pinFixedReviewColumn } from './fixed-column.fixture.js';
// REVIEW-SUPPLY-ADAPTIVE: these scenes test the decision logic over the fixed 12-13 column (kit/review-mix/fixed-column.fixture).
const restoreFixedReviewColumn = pinFixedReviewColumn();
afterAll(restoreFixedReviewColumn);

// CLAUDE-OFF-PAID-CREDITS (대표 12-13 14:0x): the shipped no-subscription column is agy alone now (claude-acp 0) — this file tests the
// decision logic over the two-ACP pair, so it pins that pair here instead of reading it from the shipped pack.
const policy = { ...loadReviewMixPolicy(), mix: { terra: 0, 'claude-acp': 50, 'gemini-acp': 50 } };
const ok: ReviewSignals = { codexLevel: 'L0', grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null, claude: { account: 'a', home: '/h/a', looked: [], unmeasured: false } };

test('author families: branch patterns read the head branch only · trailers read the commits only (several = all) · nothing = unknown', () => {
  expect(authorFamilies({ branch: 'hand-agy-1/jud-loop-e4', commits: 'feat: x' }, policy)).toEqual(['gemini']);
  expect(authorFamilies({ branch: 'hand-3/fix', commits: 'fix: a\n\nCo-Authored-By: Codex <noreply@openai.com>' }, policy)).toEqual(['codex']);
  expect(authorFamilies({ branch: 'hand-agy-2/codex-fix', commits: 'fix: a' }, policy)).toEqual(['codex', 'gemini']);
  // a reviewer named in a commit message or a branch word inside a commit is not the author
  expect(authorFamilies({ branch: 'hand-06/jud-loop-standards', commits: 'fix: route to gemini-acp · see hand-agy-1/x' }, policy)).toEqual([]);
});

test('REVIEW-INDEP-NO-CLAUDE (12-03 20:2x): no claude author signal — a Claude-authored PR reads as unknown and claude-acp reviews it', () => {
  // the Claude Code trailers and a claude-op/ · cc/ branch are not author signals any more
  const fams = authorFamilies({ branch: 'claude-op/review-indep-no-claude-2', commits: 'fix: a\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)' }, policy);
  expect(fams).toEqual([]);
  expect(authorFamilies({ branch: 'cc/fix', commits: 'fix: a' }, policy)).toEqual([]);
  // 46006 even → primary claude-acp → claude-acp reviews it (not blocked)
  const d = decideReviewer({ pr: 46006, policy, signals: ok, authorFamilies: fams });
  expect([d.primary, d.reviewer, d.blocked['claude-acp']]).toEqual(['claude-acp', 'claude-acp', undefined]);
  expect(d.fingerprint.endsWith(' · author=unknown')).toBe(true);
  // the codex · gemini · grok signals stay
  expect(policy.independence?.authorSignals.map(s => s.family).sort()).toEqual(['codex', 'codex', 'gemini', 'gemini', 'grok']);
});

test('the parser stays family-agnostic: an inline policy with a claude signal still matches and blocks claude-acp', () => {
  const doc = llmPackView('review-mix');
  const inline = parseReviewMixPolicy({ ...doc, independence: { ...(doc.independence as object), author_signals: [
    { family: 'claude', in: 'commits', re: '^co-authored-by:\\s*claude\\b' },
    { family: 'claude', in: 'branch', re: '(^|[/_-])cc([/_-]|$)' },
  ] } });
  expect(authorFamilies({ branch: 'hand-7/fix', commits: 'fix: a\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>' }, inline)).toEqual(['claude']);
  expect(authorFamilies({ branch: 'cc/fix', commits: 'fix: a' }, inline)).toEqual(['claude']);
  const a = decideReviewer({ pr: 46006, policy: inline, signals: ok, authorFamilies: ['claude'] });
  expect([a.reviewer, a.blocked['claude-acp']]).toEqual(['gemini-acp', 'independence: author claude']);
});

test('the author family never reviews its own PR — the other half, then when_blocked, then none', () => {
  // 46007 odd → primary gemini-acp · an agy-authored PR goes to claude-acp
  const g = decideReviewer({ pr: 46007, policy, signals: ok, authorFamilies: ['gemini'] });
  expect([g.primary, g.reviewer, g.blocked['gemini-acp']]).toEqual(['gemini-acp', 'claude-acp', 'independence: author gemini']);
  expect(g.fingerprint.endsWith(' · author=gemini')).toBe(true);
  // the mechanism blocks any family it is handed: both halves are the author's → when_blocked (grok)
  expect(decideReviewer({ pr: 46007, policy, signals: ok, authorFamilies: ['claude', 'gemini'] }).reviewer).toBe('grok');
  // unknown author → the mix as is (and the line says so) · not asked → no author mark
  const u = decideReviewer({ pr: 46006, policy, signals: ok, authorFamilies: [] });
  expect([u.reviewer, u.fingerprint.endsWith(' · author=unknown')]).toEqual(['claude-acp', true]);
  expect(decideReviewer({ pr: 46006, policy, signals: ok }).fingerprint.includes('author=')).toBe(false);
});

test('independence block: a bad row is refused · no block = no rule', () => {
  const doc = llmPackView('review-mix');
  const { independence: _drop, ...without } = doc;
  expect(parseReviewMixPolicy(without).independence).toBeUndefined();
  expect(() => parseReviewMixPolicy({ ...doc, independence: { ...(doc.independence as object), rule: 'anything' } })).toThrow('independence.rule');
  expect(() => parseReviewMixPolicy({ ...doc, independence: { ...(doc.independence as object), author_signals: [{ family: 'claude', in: 'branch', re: '(' }] } })).toThrow('not a regex');
});

test('an unreviewed security-4 cell → a security-only request to the review loop (the author mail is the fallback only)', () => {
  const std = loadJudgeStandards();
  const d = decideStanding({ kind: 'security', cell: 'C-1', pr: 46006, owner: 'TC', findings: [], terraVerdict: null }, std);
  expect(d).toMatchObject({ act: 'review', to: 'TC', command: 'elanous self review 46006', loop: { to: 'REVIEW-LOOP', scope: 'security-4' } });
  expect(std.security4.reviewRequest?.context.startsWith('보안 전용 판정')).toBe(true);
});

test('the review ledger carries the judge request (scope · cell · who asked) and the loop waits on it until a result reviews it', () => {
  const pol = parseReviewStagePolicy(parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/stage-ledger/review.yaml'), 'utf8')));
  if (!pol.policy) throw new Error(pol.errors.join(' · '));
  const store = memoryReviewLedgerStore();
  const io: ReviewIo = { store, policy: pol.policy };
  const H = 'ab'.repeat(20); const T = new Date('2026-12-01T00:00:00Z');
  // the land graph asked first (unscoped) and then the PR landed — the judge's scoped request still records the scope
  expect(requestReview(io, { pr: 46006, head: H, actor: 'REVIEW-LOOP', via: 'review-loop' }, T).ok).toBe(true);
  expect(judgeRequestWaits(projectReviewLedger(store.rows)).length).toBe(0);
  expect(requestReview(io, { pr: 46006, head: H, actor: 'JUDGE-BUTLER', via: 'judge', scope: 'security-4', cell: 'C-1' }, T).ok).toBe(true);
  // asked again next tick: idempotent (no new row)
  const n = store.rows.length;
  expect([requestReview(io, { pr: 46006, head: H, actor: 'JUDGE-BUTLER', via: 'judge', scope: 'security-4', cell: 'C-1' }, T).ok, store.rows.length]).toEqual([true, n]);
  // 215dfae33986: standalone judge waits identify the landed head explicitly.
  const waits = judgeRequestWaits(projectReviewLedger(store.rows));
  expect(waits).toEqual([{ pr: 46006, head: H, since: '2026-12-01T00:00:00.000Z', scope: 'security-4', cell: 'C-1', postLand: true }]);
  // a land-graph row for the same PR×head comes first (one review serves both)
  expect(mergeWaits([{ pr: 46006, head: H, since: 'x' }], waits)).toEqual([{ pr: 46006, head: H, since: 'x', scope: 'security-4', cell: 'C-1' }]);
  // a failed result keeps it waiting · a reviewed result ends the wait
  recordReviewResult(io, { pr: 46006, head: H, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'gemini-acp', reviewed: false, verdict: null, failed: true, failureReason: 'failed' }, T);
  expect(judgeRequestWaits(projectReviewLedger(store.rows)).length).toBe(1);
  recordReviewResult(io, { pr: 46006, head: H, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'gemini-acp', reviewed: true, verdict: 'PASS', disposition: 'clear', must: [], edge: [], rejected: [], securityFindings: [] }, T);
  const e = projectReviewLedger(store.rows).list[0]!;
  expect([judgeRequestWaits(projectReviewLedger(store.rows)).length, e.scope, e.cell, e.requestedBy]).toEqual([0, 'security-4', 'C-1', 'JUDGE-BUTLER']);
});
