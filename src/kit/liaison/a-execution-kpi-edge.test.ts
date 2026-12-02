// RNR-A-EXECUTION-KPI — edge/failure paths (follow-up to the merged E4 suite, PR #41172).
// Covers: receipt-only vs event-absence split · read failure → 관측 불명 · empty event input → 관측 불명 ·
// concurrent identical directives → duplicate · existing-meter cross-check · large-input performance.
import { describe, expect, test } from 'bun:test';
import {
  aExecutionSituationLine,
  computeAExecutionKpi,
  computeAExecutionKpiSafe,
  crossCheckExistingMeter,
  formatAExecutionRetroSection,
  type ActorActionEvent,
  type DirectiveRecord,
} from './index.js';

const NOW = new Date('2026-12-02T08:00:00.000Z');
const agoMin = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();

describe('RNR-A-EXECUTION-KPI edge/failure paths', () => {
  test('receipt-only and event-absence are split in unexecuted and neither counts as executed', () => {
    const directives: DirectiveRecord[] = [
      { id: 'd1', correlationId: 'c1', accountable: 'DSP', issuedAt: agoMin(50), dueAt: agoMin(10) },
      { id: 'd2', correlationId: 'c2', accountable: 'DSP', issuedAt: agoMin(50), dueAt: agoMin(10) },
      { id: 'd3', correlationId: 'c3', accountable: 'DSP', issuedAt: agoMin(50), dueAt: agoMin(10) },
    ];
    const actions: ActorActionEvent[] = [
      { eventId: 'e1', correlationId: 'c1', actor: 'DSP', kind: 'ack', at: agoMin(45) },
      { eventId: 'e3', correlationId: 'c3', actor: 'DSP', kind: 'refused', at: agoMin(40), reason: '권한 없음' },
      { eventId: 'e9', correlationId: 'other', actor: 'DSP', kind: 'executed', at: agoMin(40) },
    ];
    const kpi = computeAExecutionKpi({ directives, actions, now: NOW });
    expect(kpi.counts.executed).toBe(0);
    expect(kpi.counts.unexecuted).toBe(3);
    expect(kpi.unexecutedSplit).toEqual({ receiptOnly: 1, eventAbsent: 1, failedOrRefused: 1 });
    expect(formatAExecutionRetroSection(kpi)).toContain('단순 접수만 1 · 사건 부재 1 · 실패/거부 1');
  });

  test('directive read failure and action read failure inject -> 관측 불명, never a rate', () => {
    const boom = (): never => { throw new Error('EIO'); };
    const dFail = computeAExecutionKpiSafe(boom, () => [], NOW);
    expect(dFail.observable).toBe(false);
    expect(dFail.executionRatePct).toBeNull();
    expect(dFail.unobservedReason).toBe('directives_read_failed');

    const directives: DirectiveRecord[] = [{ id: 'd1', correlationId: 'c1', accountable: 'DSP', issuedAt: agoMin(30), dueAt: agoMin(5) }];
    const aFail = computeAExecutionKpiSafe(() => directives, boom, NOW);
    expect(aFail.observable).toBe(false);
    expect(aFail.executionRatePct).toBeNull();
    expect(aFail.unobservedReason).toBe('actions_read_failed');
    expect(aFail.counts.unobserved).toBe(1);
    expect(aExecutionSituationLine(aFail)).toContain('actions_read_failed');
    expect(formatAExecutionRetroSection(dFail)).toContain('directives_read_failed');
  });

  test('empty event input with directives present -> 관측 불명 (not 0%)', () => {
    const directives: DirectiveRecord[] = [{ id: 'd1', correlationId: 'c1', accountable: 'DSP', issuedAt: agoMin(30), dueAt: agoMin(5) }];
    const kpi = computeAExecutionKpi({ directives, actions: [], now: NOW });
    expect(kpi.observable).toBe(false);
    expect(kpi.executionRatePct).toBeNull();
    expect(kpi.unobservedReason).toBe('actions_empty');
    expect(kpi.counts.unexecuted).toBe(0);
    expect(kpi.counts.unobserved).toBe(1);
    // nothing to measure at all -> observable with empty denominator
    const none = computeAExecutionKpi({ directives: [], actions: [], now: NOW });
    expect(none.observable).toBe(true);
    expect(none.executionRatePct).toBeNull();
  });

  test('concurrent identical directives (same instant) -> exactly one counted, rest duplicate', () => {
    const at = agoMin(20);
    const directives: DirectiveRecord[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, correlationId: 'same', accountable: 'dsp', issuedAt: at, dueAt: agoMin(5) }));
    const actions: ActorActionEvent[] = [{ eventId: 'e1', correlationId: 'same', actor: 'DSP', kind: 'executed', at: agoMin(10) }];
    const kpi = computeAExecutionKpi({ directives, actions, now: NOW });
    expect(kpi.counts).toMatchObject({ totalInWindow: 4, validDenominator: 1, executed: 1, duplicate: 3 });
    expect(kpi.items.filter((i) => i.status === 'duplicate').map((i) => i.id)).toEqual(['b', 'c', 'd']);
    // order of input must not change the result
    const rev = computeAExecutionKpi({ directives: [...directives].reverse(), actions, now: NOW });
    expect(rev.counts).toEqual(kpi.counts);
  });

  test('existing-meter cross-check: agree, disagree, and unobservable', () => {
    const directives: DirectiveRecord[] = [
      { id: 'd1', correlationId: 'c1', accountable: 'DSP', issuedAt: agoMin(30), dueAt: agoMin(5) },
      { id: 'd2', correlationId: 'c1', accountable: 'DSP', issuedAt: agoMin(25), dueAt: agoMin(5) },
      { id: 'd3', correlationId: 'c2', accountable: 'DSP', issuedAt: agoMin(25), dueAt: agoMin(5) },
    ];
    const actions: ActorActionEvent[] = [{ eventId: 'e1', correlationId: 'c1', actor: 'DSP', kind: 'executed', at: agoMin(20) }];
    const kpi = computeAExecutionKpi({ directives, actions, now: NOW });
    expect(crossCheckExistingMeter(kpi, { executed: 1, unexecuted: 1, duplicate: 1 })).toEqual({ agree: true, diffs: [] });
    const bad = crossCheckExistingMeter(kpi, { executed: 2, unexecuted: 1, duplicate: 0 });
    expect(bad.agree).toBe(false);
    expect(bad.diffs).toHaveLength(2);
    expect(crossCheckExistingMeter(computeAExecutionKpi({ directives, actions: null, now: NOW }), { executed: 1, unexecuted: 1 }).agree).toBe(false);
  });

  test('large input performance: 50k directives x 150k events stays fast and exact', () => {
    const N = 50_000;
    const directives: DirectiveRecord[] = [];
    const actions: ActorActionEvent[] = [];
    for (let i = 0; i < N; i++) {
      const actor = `SEAT-${i % 50}`;
      directives.push({ id: `d${i}`, correlationId: `c${i}`, accountable: actor, issuedAt: agoMin(30 + (i % 25)), dueAt: agoMin(5) });
      actions.push({ eventId: `a${i}`, correlationId: `c${i}`, actor, kind: 'ack', at: agoMin(29 - (i % 25)) });
      if (i % 2 === 0) actions.push({ eventId: `x${i}`, correlationId: `c${i}`, actor, kind: 'executed', at: agoMin(20 - (i % 10)) });
      else if (i % 4 === 1) actions.push({ eventId: `f${i}`, correlationId: `c${i}`, actor, kind: 'failed', at: agoMin(20 - (i % 10)), reason: '실패' });
    }
    const t0 = performance.now();
    const kpi = computeAExecutionKpi({ directives, actions, now: NOW });
    const retro = formatAExecutionRetroSection(kpi);
    const ms = performance.now() - t0;
    console.log(`PERF execution-kpi directives=${N} events=${actions.length} ms=${ms.toFixed(1)}`);
    expect(kpi.counts.totalInWindow).toBe(N);
    expect(kpi.counts.executed).toBe(N / 2);
    expect(kpi.counts.unexecuted).toBe(N / 2);
    expect(kpi.counts.validDenominator).toBe(N);
    expect(retro).toContain('50.0%');
    expect(ms).toBeLessThan(5000);
  });
});
