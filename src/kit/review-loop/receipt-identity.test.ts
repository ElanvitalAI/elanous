import { expect, test } from 'bun:test';
import { emptyReviewLoopState, planReviewTick, type ReviewLoopPolicy } from './index.js';

const policy: ReviewLoopPolicy = { overloadStreakMax: 2, overloadCoolMin: 30, noResultMin: 15, retryMax: 1, retryExpireMin: 60, sameHeadRunMax: 3, reviewWaitingMax: 0, trainRequestMaxAgeMin: 720 };
const now = new Date('2026-12-07T10:00:00Z');
const old = 'a'.repeat(40), next = 'b'.repeat(40);

test('a settled PASS or FAIL carries only for the same measured identity and PR', () => {
  for (const verdict of ['PASS', 'FAIL']) {
    const state = emptyReviewLoopState();
    state.settled[`43711@${old.slice(0, 12)}`] = { at: '', pr: 43711, head: old, reviewer: 'terra', verdict, disposition: 'author-card', must: [], edge: [], rejected: [] };
    const plan = (sameIdentity: (pr: number, a: string, b: string, verdict?: string) => boolean, pr = 43711) => planReviewTick({
      waits: [{ pr, head: next, since: '' }], state, runStates: new Map(), hasResult: () => false, free: 1, now,
      decide: () => ({ reviewer: 'terra', line: '' }), policy, sameIdentity,
    });
    expect(plan((_pr, a, b, v) => a === old && b === next && v === verdict).steps).toEqual([]);
    expect(plan(() => false).steps[0]?.action).toBe('review');
    expect(plan(() => true, 43712).steps[0]?.action).toBe('review');
  }
});

test('same-identity waits launch only one review per tick; unmeasured heads remain separate', () => {
  const plan = (measured: boolean) => planReviewTick({
    waits: [{ pr: 43711, head: old, since: '' }, { pr: 43711, head: next, since: '' }],
    state: emptyReviewLoopState(), runStates: new Map(), hasResult: () => false, free: 2, now,
    decide: () => ({ reviewer: 'terra', line: '' }), policy,
    identityKey: () => measured ? 'own-diff' : null,
    sameIdentity: () => measured,
  });
  expect(plan(true).steps.filter(s => s.action === 'review')).toHaveLength(1);
  expect(plan(false).steps.filter(s => s.action === 'review')).toHaveLength(2);
});

test('retry and action keys follow identity, falling back to head when unmeasured', () => {
  const state = emptyReviewLoopState();
  state.retries['43711@id:own-diff'] = 2;
  // the retry exhaustion is fresh (main's retry expiry · a counter without a failure time is a legacy reset)
  state.retryFailedAt = { ...(state.retryFailedAt ?? {}), '43711@id:own-diff': new Date(now.getTime() - 60_000).toISOString() };
  const plan = (identityKey: () => string | null) => planReviewTick({
    waits: [{ pr: 43711, head: next, since: '' }], state, runStates: new Map(), hasResult: () => false, free: 1, now,
    decide: () => ({ reviewer: 'terra', line: '' }), policy, identityKey,
  });
  expect(plan(() => 'own-diff').steps).toEqual([]);
  expect(plan(() => 'own-diff').held[0]?.target).toBe('43711@id:own-diff');
  expect(plan(() => null).steps[0]?.target).toBe(`43711@${next.slice(0, 12)}`);
});

test('a run recorded before identity keys (no runKey) settles under its head key — the key the loop body compares (#43802 r4)', () => {
  const state = emptyReviewLoopState();
  state.runs.push({ pr: 43711, head: next, reviewer: 'terra', token: 't', pid: null, startedAt: '', attempt: 1, log: 'l' } as never);
  const plan = planReviewTick({
    waits: [], state, runStates: new Map([[`43711@${next.slice(0, 12)}`, 'done']]), hasResult: () => false, free: 0, now,
    decide: () => ({ reviewer: 'terra', line: '' }), policy, identityKey: () => 'own-diff',
  });
  expect(plan.steps.map(s => [s.action, s.target])).toEqual([['settle', `43711@${next.slice(0, 12)}`]]);
});

test('unknown reread is once per PR-own diff and never overlaps an equal-identity run', () => {
  const state = emptyReviewLoopState();
  const plan = (head: string, pr = 43711) => planReviewTick({
    waits: [{ pr, head, since: '', trainAskedAt: now.toISOString(), unknownReread: true }], state,
    runStates: new Map(), hasResult: () => true, free: 1, now,
    decide: () => ({ reviewer: 'terra', line: '' }), policy,
    identityKey: (_pr, h) => h === 'c'.repeat(40) ? 'other-diff' : 'own-diff',
    sameIdentity: (_pr, a, b) => a !== 'c'.repeat(40) && b !== 'c'.repeat(40),
  });
  expect(plan(old).steps[0]?.action).toBe('review');
  state.runs.push({ pr: 43711, head: old, reviewer: 'terra', token: 't', pid: 1, startedAt: now.toISOString(), attempt: 1, log: 'l' });
  expect(plan(next).steps).toEqual([]);
  state.runs = [];
  state.unknownRereads = { '43711@id:own-diff': 1 };
  state.settled['43711@id:own-diff'] = { at: '', pr: 43711, head: next, reviewer: 'terra', verdict: 'FAIL', disposition: 'author-card', must: [], edge: [], rejected: [] };
  expect(plan(next).steps).toEqual([]);
  expect(plan('c'.repeat(40)).steps[0]?.action).toBe('review');
  expect(plan(next, 43712).steps[0]?.action).toBe('review');
});
