import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveReviewerKeys, loadReviewMixPolicy, type Reviewer } from './index.js';
import { liveReviewDecision, liveReviewFailureBlocks, liveStickyReassignmentState, liveStickyReview, recordStickyReassignment } from './live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../stage-ledger/review.js';
import { pinFixedReviewColumn } from './fixed-column.fixture.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/review-sticky-reviewer-stranded.js';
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


test('two time limits in a row move this PR on · one, or a review in between, does not · the reviewer stays free for other PRs', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sticky-review-'));
  try {
    const { request, result, policy } = fixture(stateRoot);
    const failing = () => liveStickyReview(stateRoot, PR, policy, NOW.getTime())?.failing;
    const timeLimit = 'failed: time limit 770s · ssh 255';
    request(PR);
    result(PR, 'terra', timeLimit, 'run-1');
    expect(failing()).toEqual({});
    result(PR, 'terra', null, 'run-2');
    result(PR, 'terra', timeLimit, 'run-3');
    expect(failing()).toEqual({});
    result(PR, 'terra', timeLimit, 'run-4');
    expect(failing()?.terra).toContain('ran out of time 2× in a row');
    const decide = (pr: number) => liveReviewDecision(pr, { stateRoot, policy: { ...policy, mix: { terra: 1, 'claude-acp': 0, 'gemini-acp': 0 }, whenBlocked: ['grok'] },
      loggedIn: () => false, now: NOW.getTime(), codexLevel: () => 'L0', grokUsable: () => true, geminiBlocked: () => null, failing: () => ({}) });
    expect([decide(PR).reviewer, decide(PR + 1).reviewer]).toEqual(['grok', 'terra']);
    for (const pr of [PR + 1, PR + 2, PR + 3]) { request(pr); result(pr, 'terra', timeLimit, `run-${pr}`); }
    expect(liveReviewFailureBlocks(stateRoot, policy, NOW.getTime())).toEqual({});
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('placeSelfReview dispatches the replacement, not the pinned reviewer, after two time limits', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sticky-review-'));
  try {
    const dispatched: unknown[] = [];
    const scene = simWorldScenarios.find(s => s.id === 'REVIEW-STICKY-REVIEWER-STRANDED')!;
    const result = await scene.run({ universeRoot, seed: 1, recorder: { event: (_name: string, row: unknown) => dispatched.push(row) } } as never);
    expect(result).toEqual({ ok: true });
    expect(JSON.stringify(dispatched)).toContain('grok→terra · PR #45888: ran out of time 2× in a row (limit 2)');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('all failed reviewers cool down and the recovered reviewer is eligible again', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sticky-review-'));
  try {
    const { result, policy: base } = fixture(stateRoot);
    const policy = { ...base, mix: { terra: 1, 'claude-acp': 0, 'gemini-acp': 0, grok: 0 }, whenBlocked: [] };
    for (const reviewer of liveReviewerKeys()) {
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
