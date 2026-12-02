import { describe, expect, test } from 'bun:test';
import { createNextTuiQueue } from './queue.js';
import { agedNoticeOrder, inboxAgingPolicyFrom, noticeAsTask, readInboxAgingPolicy, type InboxAgingPolicy } from './queue-aging.js';
import { compareByPriority, priorityScore } from '../../task-orchestrator/priority.js';

/**
 * INBOX-1C-II — seat-inbox aging over TOX priorityScore. Expectations are literals (OP rule 11); the clock is the queue's
 * own `now` seam. Receipt: seat-state TC/evidence/20261201/inbox-1c-2-s8-baseline-1507z.md (S8 baseline ⊕ TC weights).
 */
const MIN = 60_000; // 출처: #38963 — one minute in ms (S8 waitMs unit · ageMinutes divisor)
const T0 = 1_000_000; // 출처: #38963 — an arbitrary epoch for the queue clock seam
const LOW_OVER_HIGH = 10 * MIN; // 출처: #38963 — S8 receipt §2: 10·1 + 2.0·10 = 30 = 10·3 → tie → older first
const LOW_OVER_MEDIUM_MS = 5 * MIN; // 출처: #38963 — S8 receipt §2: 10 + 2t = 20 → t = 5 min
const P50_WAIT = 5015; // 출처: #38963 — S8 receipt §1 seat-mail p50 waitMs
const AN_HOUR = 60 * MIN; // 출처: #38963 — past the S8 p99 (517619 ms) — a long tail wait

const POLICY: InboxAgingPolicy = readInboxAgingPolicy()!;

function clockQueue(aging?: InboxAgingPolicy | null) {
  let t = T0;
  const queue = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {}, now: () => t, ...(aging === undefined ? {} : { aging }) });
  return { queue, advance: (ms: number) => { t += ms; } };
}

/** The order the idle door hands items out (dequeue one at a time; user items included). */
function order(queue: ReturnType<typeof createNextTuiQueue>): string[] {
  const out: string[] = [];
  for (let next = queue.dequeue(); next.kind === 'submit'; next = queue.dequeue()) out.push(next.text);
  return out;
}

describe('INBOX-1C-II — the shipped policy (graphs/policies/inbox-aging.yaml)', () => {
  test('carries the TC weights: rank 10 · age 2/min · every other TOX term 0 · grades urgent/P0 high, P1 medium, P2 low', () => {
    expect(POLICY as unknown).toEqual({
      weights: { priorityRank: 10, ageMinutes: 2, descendants: 0, goalUrgency: 0, estimateUsd: 0 }, // 출처: #38963 — S8 receipt §2 TC decision
      grade: { urgent: 'high', P0: 'high', P1: 'medium', P2: 'low', default: 'low' },
    });
  });

  test('a malformed policy is aging off (null), never a half policy', () => {
    expect(inboxAgingPolicyFrom(null)).toBeNull();
    expect(inboxAgingPolicyFrom({ weights: { priority_rank: 10 }, grade: POLICY.grade })).toBeNull(); // 출처: #38963 — age weight missing
    expect(inboxAgingPolicyFrom({ weights: { priority_rank: 10, age_minutes: 2 }, grade: { ...POLICY.grade, P1: 'top' } })).toBeNull(); // 출처: #38963 — unknown grade
  });

  test('the adapter scores through priorityScore: a low mail waited 10 min = 30 = a new high mail', () => {
    const low = noticeAsTask({ seq: 1, enqueuedAt: T0 }, POLICY);
    const high = noticeAsTask({ seq: 2, enqueuedAt: T0 + LOW_OVER_HIGH, urgent: true }, POLICY);
    const ctx = { now: T0 + LOW_OVER_HIGH, weights: POLICY.weights };
    expect(priorityScore(low, ctx)).toBe(30); // 출처: #38963 — S8 receipt §2 literal
    expect(priorityScore(high, ctx)).toBe(30); // 출처: #38963 — S8 receipt §2 literal
    expect(Math.sign(agedNoticeOrder({ seq: 1, enqueuedAt: T0 }, { seq: 2, enqueuedAt: T0 + LOW_OVER_HIGH, urgent: true }, POLICY, ctx.now))).toBe(-1);
    expect(Math.sign(compareByPriority(low, high, ctx))).toBe(-1);
  });
});

describe('INBOX-1C-II — a long-waiting low mail passes newer higher mail at a fixed age', () => {
  test('low vs a NEW high (urgent): before 10 min the high leads; at exactly 10 min the low leads (tie → older)', () => {
    for (const [waited, expected] of [
      [LOW_OVER_HIGH - 1, ['high', 'low']],
      [LOW_OVER_HIGH, ['low', 'high']],
      [LOW_OVER_HIGH + MIN, ['low', 'high']],
    ] as const) {
      const { queue, advance } = clockQueue();
      queue.enqueueNotice('low', 'seat-mail', { mailClass: 'P2' });
      advance(waited);
      queue.enqueueNotice('high', 'seat-mail', { urgent: true, mailClass: 'P0' });
      expect(order(queue) as unknown).toEqual([...expected]);
    }
  });

  test('low vs a NEW medium (P1 request): before 5 min the medium leads; at 5 min the low leads', () => {
    for (const [waited, expected] of [
      [LOW_OVER_MEDIUM_MS - 1, ['medium', 'low']],
      [LOW_OVER_MEDIUM_MS, ['low', 'medium']],
    ] as const) {
      const { queue, advance } = clockQueue();
      queue.enqueueNotice('low', 'seat-mail', { mailClass: 'P2' });
      advance(waited);
      queue.enqueueNotice('medium', 'seat-mail', { mailClass: 'P1', mailIntent: 'request' });
      expect(order(queue) as unknown).toEqual([...expected]);
    }
  });

  test('the median is untouched: at the S8 p50 wait a new urgent mail still leads, and same-grade mail stays FIFO', () => {
    const { queue, advance } = clockQueue();
    queue.enqueueNotice('low a', 'seat-mail', { mailClass: 'P2' });
    advance(P50_WAIT);
    queue.enqueueNotice('low b', 'seat-mail', { mailClass: 'P2' });
    queue.enqueueNotice('urgent', 'seat-mail', { urgent: true, mailClass: 'P0' });
    expect(order(queue) as unknown).toEqual(['urgent', 'low a', 'low b']);
  });

  test('same grade, same millisecond: arrival order holds past seq 9 → 10 (no string-order slip)', () => {
    const { queue } = clockQueue();
    const names = Array.from({ length: 12 }, (_, i) => `m${i + 1}`); // 출처: #38963 — crosses the 9→10 seq digit boundary
    for (const name of names) queue.enqueueNotice(name, 'scheduled-wake');
    expect(order(queue) as unknown).toEqual(names);
  });
});

describe('INBOX-1C-II — fixed lanes stay ahead (rules first)', () => {
  test('a person\'s line (queue or steer) leads mail that waited an hour', () => {
    const { queue, advance } = clockQueue();
    queue.enqueueNotice('old low', 'seat-mail', { mailClass: 'P2' });
    advance(AN_HOUR);
    queue.enqueue('person queued');
    queue.enqueue('person steer', 'steer-1');
    expect(order(queue) as unknown).toEqual(['person steer', 'person queued', 'old low']);
  });

  test('crown (mailRank 0) and proxy (mailRank 1) mail lead an hour-old low mail and an urgent one', () => {
    const { queue, advance } = clockQueue();
    queue.enqueueNotice('old low', 'seat-mail', { mailClass: 'P2' });
    queue.enqueueNotice('old urgent', 'seat-mail', { urgent: true, mailClass: 'P0' });
    advance(AN_HOUR);
    queue.enqueueNotice('proxy', 'seat-mail', { mailRank: 1, mailClass: 'P0' });
    queue.enqueueNotice('crown', 'seat-mail', { mailRank: 0, mailClass: 'P0' });
    expect(order(queue) as unknown).toEqual(['crown', 'proxy', 'old urgent', 'old low']);
  });

  test('aging off (no policy) keeps the old order: urgent first however long the low mail waited', () => {
    const { queue, advance } = clockQueue(null);
    queue.enqueueNotice('old low', 'seat-mail', { mailClass: 'P2' });
    advance(AN_HOUR);
    queue.enqueueNotice('high', 'seat-mail', { urgent: true, mailClass: 'P0' });
    expect(order(queue) as unknown).toEqual(['high', 'old low']);
  });

  test('the queue order is the policy weights through priorityScore (age weight 0 → no overtaking)', () => {
    const { queue, advance } = clockQueue({ ...POLICY, weights: { ...POLICY.weights, ageMinutes: 0 } });
    queue.enqueueNotice('old low', 'seat-mail', { mailClass: 'P2' });
    advance(AN_HOUR);
    queue.enqueueNotice('medium', 'seat-mail', { mailClass: 'P1' });
    expect(order(queue) as unknown).toEqual(['medium', 'old low']);
  });
});
