import { describe, expect, test } from 'bun:test';
import { createNextTuiQueue } from './core/queue.js';
import { createChildNoticeProducers } from './core/notice-producers.js';
import { createQueueFinishFirst, firstClassOverdue } from './queue-finish-first.js';
import { createSeatMailAdapter } from './turn-events/mail-adapter.js';
import { firstClassHandleBy, firstClassReason, parseFirstClassPolicy, FIRST_CLASS_DEFAULTS } from '../kit/first-class-lane/index.js';
import { importanceBatches, MAIL_IMPORTANCE_DEFAULTS } from '../kit/mail-importance/index.js';

/**
 * OP-FIRST-CLASS-DECISION-LANE (0.4.4 P0 · 대표 12-02 14:3x «우선순위가 바뀌어서라도 해야 하는 결정들») — expectations are literals
 * (rule 11), the clock is each module's own seam. Sim of the 12-02 eln OP screen: «needs action 473» · «📩 1 held in TUI queue» ·
 * COS calibration never arrived · 08:00 auth failure parked mail until a key · proxy «batched into next-turn digest».
 */
const MIN = 60_000; // 출처: 내부 문서 `CONDUCTOR` (OP-FIRST-CLASS-DECISION-LANE · minute unit for the sim clock)

function opRig() {
  let t = 1_000_000;
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  const queue = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {}, now: () => t, aging: null });
  const finish = createQueueFinishFirst({ now: () => t, opBatch: true, opBatchActionMaxMs: 3 * MIN, firstClassHandleWithinMs: 15 * MIN,
    log: (_c, event, data) => { logs.push({ event, data }); } });
  const queued = () => queue.logicalItems.filter((item) => item.status === 'queued');
  return { queue, finish, queued, logs, advance: (ms: number) => { t += ms; } };
}

describe('first-class rule — structured fields only (graphs/policies/first-class-decision-lane.yaml)', () => {
  test('crown · incident · card · deadline · and the ordinary lanes', () => {
    const p = FIRST_CLASS_DEFAULTS;
    expect(firstClassReason({ kind: 'info', crownDirective: 'CD-20261202-03' }, p)).toBe('crown');
    expect(firstClassReason({ kind: 'info', origin: { kind: 'human' } }, p)).toBe('crown');
    expect(firstClassReason({ kind: 'report', priority: 1 }, p)).toBe('incident');
    expect(firstClassReason({ kind: 'release-stop' }, p)).toBe('incident');
    expect(firstClassReason({ kind: 'info', refs: ['phase-calibration:cal-20261202-1400'] }, p)).toBe('card');
    expect(firstClassReason({ kind: 'coord', refs: ['lane:first-class'] }, p)).toBe('card');
    // the 12-02 COS calibration card as it is on the ledger: request × decision + incident:op-phase-calibration ref, no priority
    expect(firstClassReason({ kind: 'request', intent: 'decision', refs: ['incident:op-phase-calibration:calibration-20261201204253:2026-12-01T20:50:37.017Z:0'] }, p)).toBe('card');
    expect(firstClassReason({ kind: 'request', intent: 'decision' }, p)).toBe('card');
    expect(firstClassReason({ kind: 'decision', deadlineAt: '2026-12-02T17:30:00+09:00' }, p)).toBe('deadline');
    expect(firstClassReason({ kind: 'consult', intent: 'request', deadlineAt: '2026-12-02T17:30:00+09:00' }, p)).toBe('deadline');
    // the ordinary lanes: a consult without a deadline · a request · a question · a body that SAYS «결정» (the body is never read)
    expect(firstClassReason({ kind: 'consult', intent: 'request' }, p)).toBeNull();
    expect(firstClassReason({ kind: 'request', intent: 'request' }, p)).toBeNull();
    expect(firstClassReason({ kind: 'question', deadlineAt: '2026-12-02T17:30:00+09:00' }, p)).toBeNull();
    expect(firstClassReason({ kind: 'info', refs: ['cell:OP-FIRST-CLASS-DECISION-LANE'] }, p)).toBeNull();
    expect(firstClassReason({ kind: 'consult', deadlineAt: 'not-a-date' }, p)).toBeNull();
  });

  test('the YAML is the policy (an override replaces the kit default) · handle-by = the earlier of deadline and arrival + 15 min', () => {
    const p = parseFirstClassPolicy("priority_min: 2\ncard_ref_prefixes: ['cos-card:']\nhandle_within_minutes: 5\n");
    expect(firstClassReason({ kind: 'info', priority: 1 }, p)).toBeNull();
    expect(firstClassReason({ kind: 'info', refs: ['COS-CARD:7'] }, p)).toBe('card');
    expect(p.handleWithinMs).toBe(300_000);
    const at = Date.parse('2026-12-02T14:00:00+09:00');
    expect(firstClassHandleBy(at, null, FIRST_CLASS_DEFAULTS)).toBe(Date.parse('2026-12-02T14:15:00+09:00'));
    expect(firstClassHandleBy(at, '2026-12-02T14:05:00+09:00', FIRST_CLASS_DEFAULTS)).toBe(Date.parse('2026-12-02T14:05:00+09:00'));
  });
});

describe('TUI producer — a COS calibration card is P0 · rank 0 · never a digest row', () => {
  test('kind info + phase-calibration ref to OP: first-class card, not passive, no digest window', () => {
    const queue = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {}, aging: null });
    const producers = createChildNoticeProducers(queue);
    const item = producers.seatMessageArrived({ id: 990001, sender: 'COS', recipient: 'OP', kind: 'info',
      refs: ['phase-calibration:cal-20261202-1400'], body: 'phase calibrate: judge servers 2 -> 3 · adopt by 14:45' });
    expect(item).not.toBeNull();
    expect(item!.firstClass).toBe('card');
    expect(item!.mailClass).toBe('P0');
    expect(item!.mailRank).toBe(0);
    expect(item!.passive).toBeUndefined();
    expect(item!.digestWindowMs).toBeUndefined();
    const plain = producers.seatMessageArrived({ id: 990002, sender: 'TC', recipient: 'OP', kind: 'info', body: 'progress: 3 of 5 done' });
    expect(plain!.firstClass).toBeUndefined();
  });
});

describe('OP pulse batch — 50 low-priority mails + 1 first-class decision', () => {
  test('the first-class decision is the FIRST thing at the next turn boundary, alone (the 50 stay held)', () => {
    const { queue, finish, queued } = opRig();
    for (let i = 1; i <= 50; i += 1) queue.enqueueNotice(`report ${i}`, 'seat-mail', { msgId: 5000 + i, mailClass: 'P2', mailIntent: 'info', mailKind: 'report' });
    queue.enqueueNotice('COS calibration card', 'seat-mail', { msgId: 6001, mailClass: 'P0', mailRank: 0, firstClass: 'card', mailKind: 'info' });
    finish.noteTurnEnd({ workInProgress: true });
    const verdict = finish.decide(queued());
    expect(verdict.kind).toBe('pass-unheld');
    const keep = verdict.kind === 'pass-unheld' ? new Set(verdict.heldIds) : new Set<string>();
    expect(keep.size).toBe(50);
    const drained = queue.drainNotices((item) => keep.has(item.id));
    expect(drained.kind === 'notices' ? drained.notices.map((n) => n.msgId) : []).toEqual([6001]);
    expect(queued().length).toBe(50);
  });

  test('queue order alone: a first-class row leads 50 earlier notices in one drained bundle', () => {
    const { queue } = opRig();
    for (let i = 1; i <= 50; i += 1) queue.enqueueNotice(`report ${i}`, 'seat-mail', { msgId: 5000 + i, mailClass: 'P2' });
    queue.enqueueNotice('COS calibration card', 'seat-mail', { msgId: 6001, mailClass: 'P0', mailRank: 0, firstClass: 'card' });
    const drained = queue.drainNotices();
    expect(drained.kind === 'notices' ? drained.notices[0]!.msgId : null).toBe(6001);
  });

  test('a pulse due at the same boundary does not swallow it: first-class alone first, then the pulse releases the 50', () => {
    const { queue, finish, queued } = opRig();
    for (let i = 1; i <= 50; i += 1) queue.enqueueNotice(`info ${i}`, 'seat-mail', { msgId: 7000 + i, mailClass: 'P2', mailIntent: 'info' });
    queue.enqueueNotice('crown words', 'seat-mail', { msgId: 7999, mailClass: 'P0', mailRank: 0, firstClass: 'crown' });
    finish.notePulse();
    const first = finish.decide(queued());
    expect(first.kind).toBe('pass-unheld');
    const keep = first.kind === 'pass-unheld' ? new Set(first.heldIds) : new Set<string>();
    const drained = queue.drainNotices((item) => keep.has(item.id));
    expect(drained.kind === 'notices' ? drained.notices.map((n) => n.msgId) : []).toEqual([7999]);
    const second = finish.decide(queued());
    expect(second).toEqual({ kind: 'release', reason: 'pulse' });
  });

  test('windowed digest rows (proxy / steward batching) never delay a first-class decision', () => {
    const { queue, finish, queued } = opRig();
    for (let i = 1; i <= 30; i += 1) queue.enqueueNotice(`digest ${i}`, 'seat-mail', { msgId: 8000 + i, passive: true, digestWindowMs: 10 * MIN });
    queue.enqueueNotice('P0 incident', 'seat-mail', { msgId: 8999, mailClass: 'P0', mailRank: 0, firstClass: 'incident' });
    expect(queue.autoDispatchCount).toBe(1);
    const verdict = finish.decide(queued());
    const keep = verdict.kind === 'pass-unheld' ? new Set(verdict.heldIds) : new Set<string>();
    const drained = queue.drainNotices((item) => keep.has(item.id));
    expect(drained.kind === 'notices' ? drained.notices.map((n) => n.msgId) : []).toEqual([8999]);
    expect(importanceBatches({ kind: 'info', firstClass: true }, MAIL_IMPORTANCE_DEFAULTS)).toBe(false);
    expect(importanceBatches({ kind: 'info' }, MAIL_IMPORTANCE_DEFAULTS)).toBe(true);
  });

  test('a first-class item still queued past 15 min is logged overdue once (the COS escalation card hook)', () => {
    const { queue, finish, queued, logs, advance } = opRig();
    queue.enqueueNotice('decision with deadline', 'seat-mail', { msgId: 9001, mailClass: 'P0', mailRank: 0, firstClass: 'deadline' });
    advance(15 * MIN);
    finish.decide(queued());
    finish.decide(queued());
    expect(logs.filter((l) => l.event === 'first-class-overdue').map((l) => l.data.msgId)).toEqual([9001]);
    expect(firstClassOverdue([{ id: 'a', text: '', firstClass: 'card', enqueuedAt: 0 }, { id: 'b', text: '', enqueuedAt: 0 }], 900_000, (_i, at) => at + 900_000).map((i) => i.id)).toEqual(['a']);
  });
});

describe('held after a failed turn (08:00 auth) — first-class resumes by itself', () => {
  test('an open circuit parks ordinary new mail but a first-class mail is tried (resume 1)', () => {
    let t = 0;
    const adapter = createSeatMailAdapter({ now: () => t });
    for (const id of [1, 2]) { adapter.claim('notice', [id]); adapter.settle('notice', [id], 'failed'); }
    expect(adapter.circuitOpen('notice')).toBe(true);
    expect(adapter.claim('notice', [3]).waiting).toEqual([3]);
    expect(adapter.claim('notice', [4], { bypassCircuit: new Set([4]) }).granted).toEqual([4]);
  });

  test('two failed turns give an ordinary mail up; a first-class mail stays parked and is offered again after the back-off', () => {
    let t = 0;
    const adapter = createSeatMailAdapter({ now: () => t });
    adapter.claim('notice', [10, 11]);
    const keep = new Set([11]);
    adapter.settle('notice', [10, 11], 'failed', { keepOnFailure: keep });
    t += 30_000;
    adapter.claim('notice', [10, 11]);
    const second = adapter.settle('notice', [10, 11], 'failed', { keepOnFailure: keep });
    expect(second.gaveUp).toEqual([10]);
    expect(second.retry).toEqual([11]);
    t += 240_000;
    expect(adapter.due('notice')).toEqual([11]);
    expect(adapter.claim('notice', [11]).granted).toEqual([11]);
    expect(adapter.settle('notice', [11], 'responded').seen).toEqual([11]);
  });
});
