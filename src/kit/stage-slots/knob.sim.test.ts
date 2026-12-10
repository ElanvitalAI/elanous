// KNOB-LEDGER live 2 sim — stage-slots up-steps through the one knob ledger, fake clock, shipped stage-slots.yaml.
//   ROW       an up-step (test 1 → 3 with 6 waiting) is one knob row · verify_at = the stage cooldown · revert_if = the queue did not shrink
//   KEPT      the queue shrank by verify_at → kept
//   FROZEN    two up-steps that left the queue as long → reverted ×2 → frozen ⊕ one Rx to OP · the next up-step is held (cap = prev)
//   QUIET     no up-step (cap ≤ prev) or no queue read → no row · a manual run never reaches this gate (node.ts live only)
import { describe, expect, test } from 'bun:test';
import { loadElanLedgerPolicy, type KnobRow } from '../elan-ledger/index.js';
import type { StageSlotsSnapshot } from './index.js';
import { gateStageSlots } from './knob.js';
import { liveStageSlotsPolicy } from './live.js';

// the up-step mechanics from cap 1 — the shipped test floor (6 · LAND-30-RECEIPT-SUPPLY) is pinned in index.test.ts
// 출처: R-TST36 장면 리터럴(독립 · 바닥 1 = 정책 기본값 «a queue always gets a slot» · 12-09 08:32Z cap 1 장면)
const P0 = liveStageSlotsPolicy(); const P = { ...P0, stages: { ...P0.stages, test: { ...P0.stages.test!, floor: 1 } } }; const EP = loadElanLedgerPolicy();
const T0 = new Date('2026-12-09T09:00:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const snap = (prev: number, cap: number, queueDepth: number | undefined): StageSlotsSnapshot => ({
  at: T0.toISOString(), line: 'test', stages: { test: { wired: true, prev, cap, delta: cap - prev, why: `대기 ${queueDepth} ÷ 슬롯 ${prev}`, ...(queueDepth === undefined ? {} : { queueDepth }), lastGoodCap: cap } } as never,
});
const gate = (s: StageSlotsSnapshot, ledger: KnobRow[], min: number) => gateStageSlots({ snapshot: s, policy: P, ledger, elan: 'GUARDIAN', parent: 'OP', now: at(min), elanPolicy: EP });
const cap = (s: StageSlotsSnapshot) => (s.stages.test as { cap: number }).cap;

describe('KNOB-LEDGER on stage-slots', () => {
  test('ROW: one up-step = one row · verify_at one cooldown later · revert_if on the stage queue', () => {
    const g = gate(snap(1, 3, 6), [], 0);
    expect(g.rows.map(r => [r.knob, r.from, r.to, r.clamp, r.revert_if, r.verify_at])).toEqual([['stage-slots.test.cap', 1, 3, [1, 12], 'test.queue >= 6', at(P.stages.test!.cooldownMin).toISOString()]]);
    expect(cap(g.snapshot)).toBe(3);
  });

  test('KEPT: the queue shrank by verify_at', () => {
    const ledger = [...gate(snap(1, 3, 6), [], 0).rows];
    const g = gate(snap(3, 3, 2), ledger, 10);
    expect(g.rows.map(r => r.status)).toEqual(['kept']);
  });

  test('FROZEN: two no-effect up-steps → frozen ⊕ Rx to OP · the next up-step is held at prev', () => {
    const ledger: KnobRow[] = [];
    const tick = (s: StageSlotsSnapshot, min: number) => { const g = gate(s, ledger, min); ledger.push(...g.rows); return g; };
    tick(snap(1, 3, 6), 0);
    expect(tick(snap(3, 5, 6), 10).rows.map(r => r.status)).toEqual(['reverted', 'applied']);
    const g = tick(snap(5, 7, 7), 20);
    expect(g.rows.map(r => r.status)).toEqual(['reverted', 'frozen']);
    expect(g.escalations.map(e => [e.actor, e.door, e.kpi])).toEqual([['OP', 'knob.unfreeze-or-restructure', 'test.queue']]);
    // the same tick that froze it: its own up-step 5 → 7 is held
    expect([cap(g.snapshot), g.held, (g.snapshot.stages.test as { why: string }).why.includes('손잡이 동결')]).toEqual([5, ['test'], true]);
    const next = tick(snap(5, 7, 8), 30);
    expect([cap(next.snapshot), next.rows, next.escalations]).toEqual([5, [], []]);
  });

  test('QUIET: no up-step or no queue read → no row', () => {
    expect(gate(snap(3, 3, 6), [], 0).rows).toEqual([]);
    expect(gate(snap(4, 2, 6), [], 0).rows).toEqual([]);
    expect(gate(snap(1, 3, undefined), [], 0).rows).toEqual([]);
  });
});

// KNOB-FREEZE-TTL (OP 12-10 21:0x · impl cap frozen 12-09 18:30Z at 8 · 604 waiting · lane room 42 · no unfreeze door)
//   THROUGHPUT  a stage row with `doneInWindow` → revert_if on throughput · inflow keeps the queue long but more units went through → kept
//   TTL         a freeze older than elan-ledger.yaml knob.freeze_ttl_min lets the next up-step through (one re-test)
//   REFREEZE    the re-test with no effect re-freezes at once (the last two closed rows are both reverted)
describe('KNOB-FREEZE-TTL on stage-slots', () => {
  const TTL = EP.knob.freezeTtlMin!;
  const snapD = (prev: number, cap: number, queueDepth: number, doneInWindow: number): StageSlotsSnapshot => ({
    at: T0.toISOString(), line: 'test', stages: { test: { wired: true, prev, cap, delta: cap - prev, why: `대기 ${queueDepth} ÷ 슬롯 ${prev}`, queueDepth, doneInWindow, lastGoodCap: cap } } as never,
  });
  test('THROUGHPUT: queue grew with inflow but more units went through → kept (no freeze)', () => {
    const ledger: KnobRow[] = [];
    const tick = (s: StageSlotsSnapshot, min: number) => { const g = gate(s, ledger, min); ledger.push(...g.rows); return g; };
    expect(tick(snapD(1, 3, 600, 0), 0).rows.map(r => r.revert_if)).toEqual(['test.done <= 0']);
    expect(tick(snapD(3, 5, 640, 4), 10).rows.map(r => r.status)).toEqual(['kept', 'applied']);
    expect(tick(snapD(5, 7, 700, 9), 20).rows.map(r => r.status)).toEqual(['kept', 'applied']);
  });
  test('TTL: a freeze past freeze_ttl_min lets one up-step through · a second no-effect re-freezes', () => {
    expect(TTL).toBeGreaterThan(0);
    const ledger: KnobRow[] = [];
    const tick = (s: StageSlotsSnapshot, min: number) => { const g = gate(s, ledger, min); ledger.push(...g.rows); return g; };
    tick(snap(1, 3, 6), 0); tick(snap(3, 5, 6), 10);
    expect(tick(snap(5, 7, 7), 20).rows.map(r => r.status)).toEqual(['reverted', 'frozen']);
    expect(cap(tick(snap(5, 7, 8), 20 + TTL - 1).snapshot)).toBe(5);              // still frozen inside the TTL
    const retest = tick(snap(5, 7, 8), 20 + TTL);                                   // TTL passed → one re-test
    expect([cap(retest.snapshot), retest.rows.map(r => [r.status, r.from, r.to])]).toEqual([7, [['applied', 5, 7]]]);
    const again = tick(snap(7, 9, 9), 20 + TTL + 10);                                // no effect again → re-frozen, its own step held
    expect([again.rows.map(r => r.status), cap(again.snapshot)]).toEqual([['reverted', 'frozen'], 7]);
  });
});
