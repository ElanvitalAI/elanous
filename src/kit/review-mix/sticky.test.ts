import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadReviewMixPolicy, REVIEWERS, type Reviewer } from './index.js';
import { liveReviewDecision, liveStickyReassignmentState, liveStickyReview, recordStickyReassignment } from './live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../stage-ledger/review.js';
import { pinFixedReviewColumn } from './fixed-column.fixture.js';
// REVIEW-SUPPLY-ADAPTIVE: these scenes test the decision logic over the fixed 12-13 column (kit/review-mix/fixed-column.fixture).
const restoreFixedReviewColumn = pinFixedReviewColumn();
afterAll(restoreFixedReviewColumn);

const PR = 45885; // Source: 12-13/14 stage-ledger observations.
const HEAD = 'a'.repeat(40);
const NOW = new Date('2026-12-14T00:00:00Z');

function fixture(stateRoot: string) {
  const store = fileReviewLedgerStore(stateRoot);
  const io = { store, policy: loadReviewStagePolicy().policy! };
  const request = (pr: number) => expect(requestReview(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' }, NOW))
    .toMatchObject({ ok: true });
  const result = (pr: number, reviewer: Reviewer, failureReason: string | null, runId?: string) =>
    expect(recordReviewResult(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop',
      reviewer, reviewed: failureReason === null, verdict: failureReason === null ? 'pass' : null, failureReason, runId }, NOW))
      .toMatchObject({ ok: true });
  const policy = loadReviewMixPolicy();
  return { store, request, result, policy };
}

test('#45885: a removed Claude reviewer is visible in the decision and the replacement persists across retry', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sticky-review-'));
  try {
    const { store, request, result, policy: base } = fixture(stateRoot);
    request(PR);
    result(PR, 'claude-acp', 'waiver-needed');
    const policy = { ...base, mix: { terra: 0, 'claude-acp': 0, 'gemini-acp': 1 }, whenBlocked: [] };
    const decide = () => liveReviewDecision(PR, { stateRoot, policy, loggedIn: () => false, now: NOW.getTime(),
      codexLevel: () => 'L0', grokUsable: () => true, geminiBlocked: () => null });
    const decision = decide();
    expect(decision.reviewer).toBe('gemini-acp');
    expect(decision.line).toContain('reviewer-reassigned: claude-acp→gemini-acp · weight 0');
    const write = (state: 'pending' | 'started') =>
      recordStickyReassignment(stateRoot, PR, policy, 'claude-acp', 'gemini-acp', 'weight 0', NOW, 'slot-fixture', state);
    expect(write('pending')).toBe(true);
    expect(write('pending')).toBe(false);
    expect(liveStickyReassignmentState(stateRoot, PR, 'slot-fixture')).toBe('pending');
    expect(liveStickyReview(stateRoot, PR, policy, NOW.getTime())?.reviewer).toBe('claude-acp');
    expect(write('started')).toBe(true);
    expect(write('started')).toBe(true);
    expect(liveStickyReassignmentState(stateRoot, PR, 'slot-fixture')).toBe('started');
    expect(store.read().rows.filter(row => row.meta?.kind === 'reviewer-reassigned').map(row => row.reason))
      .toEqual(['reviewer-reassigned: claude-acp→gemini-acp · weight 0']);
    expect(decide().primary).toBe('gemini-acp');
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('Grok streak counts distinct reviewer failures on the same PR and resets on a successful review', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sticky-review-'));
  try {
    const { request, result, policy } = fixture(stateRoot);
    const limit = policy.stickyReassign!.prFailureRuns;
    request(PR);
    request(PR + 1);
    for (let n = 0; n < limit - 1; n++) {
      result(PR, 'grok', 'model-mismatch', `run-${n}`);
      result(PR, 'grok', 'model-mismatch', `run-${n}`);
    }
    result(PR, 'grok', 'delta-assessment-invalid');
    result(PR + 1, 'grok', 'model-mismatch');
    expect(liveStickyReview(stateRoot, PR, policy, NOW.getTime())?.failing).toEqual({});
    result(PR, 'grok', 'model-mismatch', 'threshold-run');
    expect(liveStickyReview(stateRoot, PR, policy, NOW.getTime())?.failing.grok).toContain('consecutive reviewer failures');
    expect(liveStickyReview(stateRoot, PR + 1, policy, NOW.getTime())?.failing).toEqual({});
    result(PR, 'grok', null, 'success');
    expect(liveStickyReview(stateRoot, PR, policy, NOW.getTime())?.failing).toEqual({});
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});


test('all failed reviewers cool down and the recovered reviewer is eligible again', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sticky-review-'));
  try {
    const { result, policy: base } = fixture(stateRoot);
    const policy = { ...base, mix: { terra: 1, 'claude-acp': 0, 'gemini-acp': 0, grok: 0 }, whenBlocked: [] };
    for (const reviewer of REVIEWERS) {
      for (let n = 0; n < policy.stickyReassign!.prFailureRuns; n++) result(PR, reviewer, 'model-mismatch', `run-${n}`);
    }
    const decide = (now: number) => liveReviewDecision(PR, { stateRoot, policy, loggedIn: () => false, now,
      codexLevel: () => 'L0', grokUsable: () => true, geminiBlocked: () => null, failing: () => ({}) });
    const cooledAt = NOW.getTime() + policy.stickyReassign!.prFailureCooldownMin * 60_000;
    expect(decide(cooledAt - 1).reviewer).toBeNull();
    expect(decide(cooledAt).reviewer).toBe('terra');
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
