import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendKnob, knobPath, loadElanLedgerPolicy } from '../elan-ledger/index.js';
import { loadCard } from '../../loop-agent/card.js';
import { readJournal } from '../../loop-agent/journal.js';
import { agentHome } from '../../loop-agent/memory.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../loop-agent/v3/review-loop-kind.js';
import { readReviewLoopState, runKey, writeReviewLoopState, type ReviewWait } from './index.js';

const now = new Date('2026-12-07T08:40:00Z');
const head = 'abcdef012345abcdef012345abcdef012345abcd';
const firstPr = 43_000; // 출처: #43764 synthetic IDs for the 12-07 replay
const authHeads = 35; // 출처: #43764 12-07 17:4x claude-acp auth failures
const terraHeads = 7; // 출처: #43764 12-07 17:4x remaining exhausted heads
const freeSlots = 20; // 출처: #43764 12-07 17:4x available review slots
const tickCeiling = 10; // 출처: #46188 GUARDIAN review-loop.max_per_tick fixture — below the free slots · inside review_tick_actions 1–16
const exhausted = 2; // 출처: #43764 two failures exhaust the configured single retry
const msPerMinute = 60_000; // 출처: #43764 policy minutes converted to milliseconds
const auth = 'Authentication required: Your Claude session has expired';

async function scene(count: number, run: (sim: ReturnType<typeof world>) => Promise<void>) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-retry-scope-'));
  try {
    await run(world(stateRoot, count));
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

function world(stateRoot: string, count: number) {
  const card = loadCard('review-loop');
  const home = agentHome(stateRoot, card.id);
  const waits = Array.from({ length: count }, (_, i) => ({ pr: firstPr + i, head }));
  const state = () => readReviewLoopState(home);
  const save = (s: ReturnType<typeof state>) => expect(writeReviewLoopState(home, s)).toBe(true);
  const active = new Set<number>();
  const occupied = new Set<string>();
  const completed = new Set<number>();
  const logs = new Map<string, string>();
  const train: ReviewWait[] = [];
  const overCap = new Set<number>();
  const reviewerOf = (pr: number) => pr < firstPr + authHeads ? 'claude-acp' as const : 'terra' as const;
  const deps: ReviewLoopDeps = {
    landRows: () => waits.map(w => ({ ...w, at: now.toISOString(), event: 'decision', cls: 'review-required' })),
    landQueueP0: () => new Set(),
    trainRequests: () => train,
    overCap: pr => overCap.has(pr) ? 'waiver-needed' : null,
    decide: pr => ({ pr, primary: reviewerOf(pr), reviewer: null, order: [reviewerOf(pr)], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }), // 출처: #43764 one eligible reviewer per fixture PR
    freeSlots: () => freeSlots - occupied.size,
    result: pr => completed.has(pr) ? { verdict: 'PASS', reviewer: reviewerOf(pr), security: [], mustFix: [], shouldFix: [] } : null,
    alive: pid => active.has(pid),
    logTail: log => logs.get(log) ?? '',
    start: pr => {
      const token = String(pr);
      active.add(pr);
      occupied.add(token);
      return { ok: true, token, pid: pr };
    },
    release: token => { if (token) occupied.delete(token); },
    heartbeat: () => {},
    stop: () => false,
    writeTriage: () => false,
    post: () => null,
  };
  const body = createReviewLoopBody({ stateRoot, card }, deps);
  const tick = (at: Date, act = true) => withPolicies(card.policies, async () => {
    const ctx = { now: at, card } as BodyCtx;
    const obs = await body.observe(ctx);
    const plan = body.plan(obs, ctx);
    if (act) {
      for (const step of plan) await body.actions[step.action]!.run(step.target, { ...ctx, obs, by: card.address });
    }
    return plan;
  });
  const fail = (pr: number, failureReason: string, refusal?: string) => {
    const row = state().runs.find(r => r.pr === pr)!;
    active.delete(pr);
    logs.set(row.log, JSON.stringify({ reviewed: false, failureReason, refusal }));
  };
  const complete = (prs: readonly { pr: number }[]) => {
    for (const { pr } of prs) { active.delete(pr); completed.add(pr); }
  };
  return { waits, state, save, tick, fail, complete, train, overCap, home, card, stateRoot };
}

const key = (pr: number) => runKey(pr, head);
const targets = (plan: readonly { action: string; target: string }[], action = 'review') => plan.filter(step => step.action === action).map(step => step.target);

// #51302 REVIEW-LOOP-STARTS-NOT-EATEN-BY-SETTLE: review starts and settlements have separate tick allowances;
// starts also stay under free review slots. Old counters reset on the first tick and remaining heads start in wait order.
// #51302: review starts and settlements have separate per-tick allowances; starts also stay under the free review slots.
// Old counters reset on the first tick; later ticks settle the completed batch and start the next batch in wait order.
test('12-07 17:4x: old auth and waiver counters recover within the live slot cap and the tick ceiling', async () => {
  await scene(authHeads + terraHeads, async sim => {
    appendKnob(knobPath(sim.stateRoot, 'GUARDIAN', loadElanLedgerPolicy()), [{
      kind: 'knob', id: 'review-retry-scope-fixture', elan: 'GUARDIAN', knob: 'review-loop.max_per_tick',
      from: tickCeiling, to: tickCeiling, clamp: [1, 16], reason: 'fixture',
      verify_at: now.toISOString(), revert_if: 'review_waiting > 0', status: 'kept', at: now.toISOString(),
    }]);
    const old = sim.state();
    for (const { pr } of sim.waits) {
      old.retries[key(pr)] = exhausted;
      old.incidents.push(key(pr));
      old.picks.push({ pr, at: now.toISOString(), reviewer: pr < firstPr + authHeads ? 'claude-acp' : 'terra' });
    }
    sim.save(old);
    const all = sim.waits.map(w => key(w.pr));
    const first = await sim.tick(now);
    expect(targets(first)).toEqual(all.slice(0, Math.min(freeSlots, tickCeiling)));
    expect(sim.state().retries).toEqual({});
    expect(sim.state().incidents).toEqual([]);
    const started = [...targets(first)];
    let completedBatch = [...started];
    sim.complete(sim.waits.filter(w => completedBatch.includes(key(w.pr))));
    let at = now;
    for (let ticks = 1; started.length < all.length && ticks <= all.length; ticks += 1) {
      at = new Date(at.getTime() + msPerMinute);
      const plan = await sim.tick(at);
// #51302 REVIEW-LOOP-STARTS-NOT-EATEN-BY-SETTLE: review starts and settlements have separate tick allowances;
// starts also stay under free review slots. Old counters reset on the first tick and remaining heads start in wait order.
      expect(targets(plan, 'settle')).toHaveLength(10); // The previous ten completed reviews settle without consuming start allowance.
      expect(plan.filter(step => step.action !== 'settle').length).toBeLessThanOrEqual(10); // 출처: #51302 independent start allowance with #46188 fixture
      const fresh = targets(plan);
      const settled = targets(plan, 'settle');
      expect(fresh.length).toBeLessThanOrEqual(10); // 출처: #51302 independent start allowance · fixture knob 10
      expect(settled.length).toBeLessThanOrEqual(10); // 출처: #51302 independent settle allowance · fixture knob 10
      expect(settled).toEqual(completedBatch);
      expect(fresh).toEqual(all.slice(started.length, started.length + 10));
      expect(fresh).not.toEqual([]);
      started.push(...fresh);
      completedBatch = fresh;
      sim.complete(sim.waits.filter(w => completedBatch.includes(key(w.pr))));
    }
    expect(started).toEqual(all);
    expect(readJournal(sim.home, now.getTime(), at.getTime()).filter(row => row.action === 'retry-reset').map(row => row.target)).toEqual(all);
  });
});

test('auth, placement, slot, overload and waiver failures leave the retry budget untouched', async () => {
  const failures = [auth, 'ACP handshake timeout', 'placement failed', 'slot unavailable', 'provider overload', 'waiver-needed'];
  await scene(failures.length, async sim => {
    await sim.tick(now);
    for (const [index, reason] of failures.entries()) sim.fail(firstPr + index, reason, reason === 'waiver-needed' ? reason : undefined);
    const capped = firstPr + failures.indexOf('waiver-needed');
    sim.overCap.add(capped);
    await sim.tick(now);
    expect(sim.state().retries).toEqual({});
    expect(sim.state().overload['claude-acp']?.streak).toBe(1);
    expect(targets(await sim.tick(now, false), 'over-cap-note')).toEqual([key(capped)]);
  });
});

test.each([
  ['expired', 'unreadable-output'],
  ['train-reask', 'reviewer-refused-diff'],
] as const)('content failures exhaust the head until %s (%s)', async (reason, secondFailure) => {
  await scene(1, async sim => { // 출처: #43764 one head fails on its own diff
    await sim.tick(now);
    let at = now;
    for (const failure of ['no-verdict-line', secondFailure]) {
      sim.fail(firstPr, failure);
      at = new Date(at.getTime() + msPerMinute);
      await sim.tick(at);
      at = new Date(at.getTime() + msPerMinute);
      await sim.tick(at);
    }
    expect(sim.state().retries[key(firstPr)]).toBe(exhausted);
    const failedAt = new Date(sim.state().retryFailedAt![key(firstPr)]!);
    sim.train.push({ pr: firstPr, head, since: now.toISOString(), trainAskedAt: failedAt.toISOString() });
    expect(targets(await sim.tick(at, false))).toEqual([]);
    const windowMs = sim.card.policies!.retry_expire_min! * msPerMinute;
    if (reason === 'expired') expect(targets(await sim.tick(new Date(failedAt.getTime() + windowMs - 1), false))).toEqual([]); // 출처: #43764 just before expiry
    const retryAt = reason === 'expired' ? new Date(failedAt.getTime() + windowMs) : at;
    if (reason === 'train-reask') sim.train[0] = { ...sim.train[0]!, trainAskedAt: at.toISOString() }; // 출처: #43764 refresh the sole train ask
    expect(targets(await sim.tick(retryAt))).toEqual([key(firstPr)]);
    expect(sim.state().retries).toEqual({});
    expect(sim.state().incidents).toEqual([]);
    expect(targets(await sim.tick(retryAt, false))).toEqual([]);
    const resets = readJournal(sim.home, now.getTime(), retryAt.getTime()).filter(row => row.action === 'retry-reset');
    expect(resets.map(row => [row.target, row.why])).toEqual([[key(firstPr), reason]]);
  });
});
