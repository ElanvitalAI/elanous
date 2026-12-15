import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { classifyLane, loadLanePolicy, LaneWakeLedger } from './index.js';

const policy = loadLanePolicy()!;
test('missing policy disables lanes', () => {
  expect(loadLanePolicy(join(tmpdir(), 'no-such-lane-policy.yaml'))).toBeNull();
});
test('blocked and security paths win over express selectors', () => {
  const docs = { kind: 'cell' as const, paths: ['docs/guide.md'] };
  expect(classifyLane(docs, policy).lane).toBe('express');
  expect(classifyLane({ ...docs, paths: ['docs/auth/guide.md'] }, policy).lane).toBe('heavy');
  expect(classifyLane({ ...docs, paths: ['docs/auth/guide.md'], draft: true }, policy).lane).toBe('blocked');
  expect(classifyLane({ ...docs, paths: [] }, policy).lane).toBe('standard');
  expect(classifyLane({ ...docs, paths: ['package.json'] }, policy).lane).toBe('heavy');
  expect(classifyLane({ ...docs, paths: ['src/ordinary.ts'], ownDeltaChars: 100,
    receipt: { sameDiff: true, green: true, proofExit0: true } }, policy).lane).toBe('express');
});
test('a heavy item at the split border stays heavy without a decision model', () => {
  const hub = { kind: 'pr' as const, paths: ['package.json'], carries: 5 };
  expect(classifyLane(hub, policy)).toMatchObject({ lane: 'heavy', by: 'fallback' });
  expect(classifyLane({ ...hub, paths: ['docs/auth/guide.md'] }, policy).lane).toBe('heavy');
});

test('new receipt wakes a blocked door exactly once without clock-only wakes', () => {
  const ledger = new LaneWakeLedger(policy);
  const door = { kind: 'cell' as const, paths: [], door: { reason: 'receipt', fp: 'door-a', since: '2026-01-01' } };
  ledger.block('a', door, 0);
  ledger.block('b', door, 0);
  ledger.event({ id: 'receipt-a', item: 'a', kind: 'receipt' }, 0);
  ledger.event({ id: 'receipt-a', item: 'a', kind: 'receipt' }, 0);
  expect(ledger.tick(0).map(row => row.id)).toEqual(['a']);
  expect(ledger.event({ id: 'receipt-a', item: 'a', kind: 'receipt' }, 0)).toBe(false);
  // 출처: #45234 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(ledger.tick(policy.jitterMs * 2).length).toBeGreaterThan(0);
});

test('eventful blocked items respect jitter and per-tick cap and re-block', () => {
  const ledger = new LaneWakeLedger(policy, () => 0.5);
  const item = { kind: 'cell' as const, paths: [], waitingOn: { kind: 'review' as const, ref: 'review-a' } };
  for (let i = 0; i < 45; i++) {
    ledger.block(String(i), item, 0);
    expect(ledger.event({ id: `event-${i}`, item: String(i), kind: 'review', ref: 'review-a' }, 0)).toBe(true);
  }
  expect(ledger.tick(0)).toEqual([]);
  const first = ledger.tick(policy.jitterMs);
  expect(first).toHaveLength(policy.releaseMax);
  expect(first.every(row => row.verdict.lane === 'blocked')).toBe(true);
  let total = first.length;
  for (let i = 0; i < 45; i++) total += ledger.tick(policy.jitterMs).length;
  expect(total).toBe(45);
});

test('unrelated wake does not release a blocked item', () => {
  const ledger = new LaneWakeLedger(policy, () => 0);
  const input = { kind: 'cell' as const, paths: [], waitingOn: { kind: 'hold' as const, ref: 'hold-a' } };
  const verdict = ledger.block('hold', input, 0);
  expect(verdict).toEqual(classifyLane(input, policy));
  expect(ledger.event({ id: 'wrong', item: 'hold', kind: 'review' })).toBe(false);
  expect(ledger.tick(0)).toEqual([]);
});

test('late review events require matching ref and jitter from arrival', () => {
  const ledger = new LaneWakeLedger(policy, () => 0.5);
  const input = { kind: 'cell' as const, paths: [], waitingOn: { kind: 'review' as const, ref: 'review-a' } };
  ledger.block('late', input, 0);
  const now = policy.jitterMs * 2;
  expect(ledger.event({ id: 'missing', item: 'late', kind: 'review' }, now)).toBe(false);
  expect(ledger.event({ id: 'wrong-ref', item: 'late', kind: 'review', ref: 'review-b' }, now)).toBe(false);
  expect(ledger.event({ id: 'match', item: 'late', kind: 'review', ref: 'review-a' }, now)).toBe(true);
  expect(ledger.event({ id: 'match', item: 'late', kind: 'review', ref: 'review-a' }, now)).toBe(false);
  expect(ledger.tick(now)).toEqual([]);
  expect(ledger.tick(now + policy.jitterMs).map(row => row.id)).toEqual(['late']);
});
