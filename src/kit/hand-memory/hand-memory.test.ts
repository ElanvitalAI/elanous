// HAND-ANSWER-MEMORY — the pure half (kit/hand-memory/index.ts) against the shipped policy. Expectations are independent literals (rule 11).
import { describe, expect, test } from 'bun:test';
import {
  autoRecordInput, autoRowOfRecord, cardOfRecord, cardRecordInput, fingerprintOf, fingerprintOfRefs, inPolicy, isReraise, normalizeAnswer,
  parseHandMemoryPolicy, promotionCandidates, readHandMemoryPolicy, recallAnswer, scopeOf, seedCards, type HandCard,
} from './index.js';

const policy = readHandMemoryPolicy();
const NOW = Date.parse('2026-11-30T09:00:00.000Z');
const never = (): boolean => false;
const card = (id: string, answer: string, over: Partial<HandCard> = {}): HandCard => ({
  id, answer, answeredBy: 'TC', answeredAt: '2026-11-30T08:00:00.000Z', source: `msg:${id}`,
  fingerprint: { seatShape: 'TC-H-CX', cell: 'RELEASE-DEV-BUMP', rootShape: 'DEPENDENCY_WAIT' }, ...over,
});

describe('policy file', () => {
  test('the shipped numbers', () => {
    expect(policy.actor).toBe('COS');
    expect(policy.reasons).toEqual(['DEPENDENCY_WAIT', 'OWNER_UNKNOWN']);
    expect(policy.promoteMin).toBe(3);
    expect(policy.sameAnswerShareMin).toBe(0.8);
    expect(policy.ttlMs).toBe(14 * 86_400_000);
  });
  test('a missing number is refused', () => {
    expect(() => parseHandMemoryPolicy({ version: 1, actor: 'COS', ledger_seat: 'OP' })).toThrow('fingerprint is required');
  });
});

describe('fingerprint', () => {
  test('seat shape drops the number · cell upper-case · reason/cause', () => {
    expect(fingerprintOf({ seat: 'SIM-H-CX-4', reason: 'DEPENDENCY_WAIT', cause: 'writer-handover', cell: 'hand-answer-memory' }, policy))
      .toEqual({ seatShape: 'SIM-H-CX', cell: 'HAND-ANSWER-MEMORY', rootShape: 'DEPENDENCY_WAIT/writer-handover' });
    expect(fingerprintOf({ seat: 'MVP-B', reason: 'OWNER_UNKNOWN' }, policy)).toEqual({ seatShape: 'MVP-B', cell: '*', rootShape: 'OWNER_UNKNOWN' });
  });
  test('from ✋ refs: seat: · reason: · cause: · hand-ask cell', () => {
    const refs = ['block:b1', 'seat:SIM-H-POOL-3', 'reason:DEPENDENCY_WAIT', 'cause:cell-scope', 'hand-ask:cell-owner:LAND-QUEUE-1'];
    expect(scopeOf(fingerprintOfRefs('X', refs, policy))).toBe('hand:SIM-H-POOL|LAND-QUEUE-1|DEPENDENCY_WAIT/cell-scope');
    expect(isReraise(refs)).toBe(false);
    expect(isReraise(['hand-ask:cell-owner:LAND-QUEUE-1:after-412'])).toBe(true);
  });
});

describe('policy verdict', () => {
  const fp = { seatShape: 'TC-H-CX', cell: 'LAND-QUEUE-1', rootShape: 'DEPENDENCY_WAIT' };
  test('in policy', () => { expect(inPolicy({ fingerprint: fp, refs: [], ceoOnly: false }, policy)).toEqual({ ok: true }); });
  test('out: person-only · unlisted reason · never cause · unknown cell · urgency · re-raise', () => {
    expect(inPolicy({ fingerprint: { ...fp, cell: '*' }, refs: [], ceoOnly: false }, policy).ok).toBe(false);
    expect(inPolicy({ fingerprint: fp, refs: [], ceoOnly: true }, policy).ok).toBe(false);
    expect(inPolicy({ fingerprint: { ...fp, rootShape: 'APPROVAL_PENDING' }, refs: [], ceoOnly: false }, policy).ok).toBe(false);
    expect(inPolicy({ fingerprint: { ...fp, rootShape: 'DEPENDENCY_WAIT/hold' }, refs: [], ceoOnly: false }, policy).ok).toBe(false);
    expect(inPolicy({ fingerprint: fp, refs: ['urgency:security'], ceoOnly: false }, policy).ok).toBe(false);
    expect(inPolicy({ fingerprint: fp, refs: ['hand-ask:tc:*:after-9'], ceoOnly: false }, policy).ok).toBe(false);
  });
});

describe('recall', () => {
  const fp = card('a', 'x').fingerprint;
  test('one answer → answer with the latest source', () => {
    const r = recallAnswer(fp, [card('1', '기존 가지 위에서 이어서 하라'), card('2', '기존 가지 위에서  이어서 하라', { answeredAt: '2026-11-30T08:30:00.000Z', answeredBy: 'OP' })], { nowMs: NOW, keepsWaiting: never }, policy);
    expect(r.kind).toBe('answer');
    if (r.kind === 'answer') { expect(r.card.id).toBe('2'); expect(r.sources.length).toBe(2); expect(r.answer).toBe('기존 가지 위에서 이어서 하라'); }
  });
  test('two answers under the share → conflict · other fingerprint → miss · expired → miss', () => {
    expect(recallAnswer(fp, [card('1', 'A 로 간다'), card('2', 'B 로 간다')], { nowMs: NOW, keepsWaiting: never }, policy).kind).toBe('conflict');
    expect(recallAnswer({ ...fp, cell: 'OTHER' }, [card('1', 'A')], { nowMs: NOW, keepsWaiting: never }, policy).kind).toBe('miss');
    expect(recallAnswer(fp, [card('1', 'A', { answeredAt: '2026-11-10T00:00:00.000Z' })], { nowMs: NOW, keepsWaiting: never }, policy).kind).toBe('miss');
  });
  test('a hold answer is never replayed', () => {
    expect(recallAnswer(fp, [card('1', '대기')], { nowMs: NOW, keepsWaiting: (t) => t === '대기' }, policy).kind).toBe('waiting');
  });
  test('promotion: the same answer from 3 sources → 1 candidate', () => {
    const c = promotionCandidates([card('1', 'A'), card('2', 'A'), card('3', 'A', { answeredBy: 'OP' }), card('4', 'B')], policy);
    expect(c).toEqual([{ scope: 'hand:TC-H-CX|RELEASE-DEV-BUMP|DEPENDENCY_WAIT', answer: 'A', count: 3, answerers: ['OP', 'TC'], sources: ['msg:1', 'msg:2', 'msg:3'] }]);
    expect(promotionCandidates([card('1', 'A'), card('2', 'A')], policy)).toEqual([]);
  });
});

describe('ledger rows', () => {
  test('card round trip', () => {
    const c = card('x', '[✋ RESOLVED · TC] owner TC · by 2026-11-30T10:00Z · 기존 가지로');
    const input = cardRecordInput(c, policy);
    expect(input.decision).toBe('기존 가지로');
    expect(cardOfRecord({ id: 'SD-20261130-01', ...input })).toEqual({ ...c, id: 'SD-20261130-01', answer: '기존 가지로' });
  });
  test('auto-answer row = scope · action · policyVersion · HEAD · actor · sourceDecisionId', () => {
    const row = { scope: 'hand:TC-H-CX|*|DEPENDENCY_WAIT', action: 'resolve' as const, policyVersion: 'v1-0000abcd', head: 'abc123', actor: 'COS', sourceDecisionId: 'SD-20261130-01', handMsgId: 7 };
    expect(autoRowOfRecord({ id: 'SD-20261130-02', ...autoRecordInput(row, '답') })).toEqual(row);
  });
  test('normalize drops the ladder header only', () => { expect(normalizeAnswer('[✋ RESOLVED · OP]  a\n b')).toBe('a b'); });
});

describe('seed rows (11-28 ledger shape)', () => {
  test('resumed hand rows with an answer → cards · op-ask / unanswered skipped', () => {
    const rows = [
      { id: 1, type: 'hand', from: 'SIM-H-POOL-1', cell: '*', reason: 'DEPENDENCY_WAIT', answer: '다음 칸', answeredBy: 'TC', raisedAt: '2026-11-27T15:02:20.244Z', ttaMin: 0.5, outcome: 'resumed' },
      { id: 2, type: 'op-ask', from: 'TC', reason: 'request/request', answer: 'x', answeredBy: 'OP', raisedAt: '2026-11-27T15:02:20.244Z', outcome: 'resumed' },
      { id: 3, type: 'hand', from: 'SIM-H-CX-1', cell: 'A-1', reason: 'HUMAN_DECISION/plan-limit', answer: '', answeredBy: 'TC', raisedAt: '2026-11-27T15:02:20.244Z', outcome: 'resumed' },
    ];
    expect(seedCards(rows, policy)).toEqual([{ fingerprint: { seatShape: 'SIM-H-POOL', cell: '*', rootShape: 'DEPENDENCY_WAIT' }, answer: '다음 칸', answeredBy: 'TC', answeredAt: '2026-11-27T15:02:50.244Z', source: 'seed:1' }]);
  });
});
