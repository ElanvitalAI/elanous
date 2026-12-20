// KNOB-LEDGER live 1 sim — the 12-09 `train.max_cars` incident replayed on a fake clock with the shipped train-situations.yaml.
//   ONE-ROW     main-red-spike holds every 5-min tick → the 8 → 4 halving is ONE knob row until its verify_at (was: a «change» per tick)
//   NO-EFFECT   main_red_rate does not drop by verify_at → reverted · the next window tries once more → reverted again → frozen
//   FROZEN      the frozen knob's situation is dropped (adaptPolicy runs without it) ⊕ one Rx to the parent (OP) · no new row after
//   KEPT        the signal drops by verify_at → kept (the knob worked) · no freeze
//   OFF         a situations file without refusals.window_min → the gate is off (never a guessed window)
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { loadElanLedgerPolicy, type KnobRow } from '../../kit/elan-ledger/index.js';
import { parseTrainSituations, type Adjustment, type LedgerSignals } from './adapt.js';
import { LAND_TRAIN_SITUATIONS } from './body.js';
import { gateKnobs, signalRate } from './knob-gate.js';

const SIT = parseTrainSituations(readFileSync(LAND_TRAIN_SITUATIONS, 'utf8'));
const P = loadElanLedgerPolicy();
const T0 = new Date('2026-12-09T09:00:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const WINDOW = SIT.refusals!.windowMin;
const halve: Adjustment = { situation: 'main-red-spike', knob: 'train.max_cars', from: 8, to: 4, reason: 'main red', signal: 0.3 };
const sig = (mainRed: number, checks = 10): LedgerSignals => ({ checks, mainRed, flaky: 0, unmeasured: 0, hosts: {} });

function run(ticks: Array<{ min: number; signals: LedgerSignals }>) {
  const ledger: KnobRow[] = []; const log: Array<{ min: number; dropped: string[]; rows: string[]; esc: string[] }> = [];
  for (const t of ticks) {
    const g = gateKnobs({ adjustments: [halve], signals: t.signals, situations: SIT, ledger, elan: 'TRAIN-MANAGER', parent: 'OP', now: at(t.min), policy: P });
    ledger.push(...g.rows);
    log.push({ min: t.min, dropped: g.dropped, rows: g.rows.map(r => `${r.status}:${r.from}->${r.to}`), esc: g.escalations.map(e => `${e.actor}:${e.door}`) });
  }
  return { ledger, log };
}

describe('KNOB-LEDGER on the train', () => {
  test('the policy window is the refusal supervisor\'s window (shipped yaml)', () => {
    expect(WINDOW).toBe(60);
    expect(signalRate(sig(3), 'main_red_rate')).toBe(0.3);
    expect(signalRate(sig(0, 0), 'main_red_rate')).toBeNull();
  });

  test('ONE-ROW → NO-EFFECT ×2 → FROZEN: the 12-09 shape freezes on the second window and escalates to OP once', () => {
    const ticks = Array.from({ length: 30 }, (_, i) => ({ min: i * 5, signals: sig(3) }));   // 150 min · main red never drops
    const { ledger, log } = run(ticks);
    // one applied row in the first window (12 ticks), not twelve
    expect(log.slice(0, 12).flatMap(l => l.rows)).toEqual(['applied:8->4']);
    // verify_at 60: reverted (no effect) ⊕ the same tick a second try
    expect(log.find(l => l.min === 60)!.rows).toEqual(['reverted:8->4', 'applied:8->4']);
    // verify_at 120: reverted again → frozen ⊕ one Rx to the parent · the situation drops from that tick on
    expect(log.find(l => l.min === 120)).toEqual({ min: 120, dropped: ['main-red-spike'], rows: ['reverted:8->4', 'frozen:8->4'], esc: ['OP:knob.unfreeze-or-restructure'] });
    expect(log.filter(l => l.min > 120).every(l => l.rows.length === 0 && l.esc.length === 0 && l.dropped[0] === 'main-red-spike')).toBe(true);
    expect(ledger.map(r => r.status)).toEqual(['applied', 'reverted', 'applied', 'reverted', 'frozen']);
    expect(ledger[0]).toMatchObject({ elan: 'TRAIN-MANAGER', knob: 'train.max_cars', clamp: [2, 8], revert_if: 'main_red_rate >= 0.3', reason: expect.stringContaining('main-red-spike') });
  });

  test('an expired freeze admits one new train adjustment at the TTL boundary', () => {
    const expiry = 2 * WINDOW + P.knob.freezeTtlMin!;
    const { log } = run([0, WINDOW, 2 * WINDOW, expiry - 1, expiry].map(min => ({ min, signals: sig(3) })));
    expect(log[3]?.dropped).toEqual(['main-red-spike']);
    expect(log[4]).toEqual({ min: expiry, dropped: [], rows: ['applied:8->4'], esc: [] });
  });

  test('KEPT: the signal drops by verify_at → the change is kept and never frozen', () => {
    const ticks = [...Array.from({ length: 12 }, (_, i) => ({ min: i * 5, signals: sig(3) })), { min: 60, signals: sig(1) }, { min: 65, signals: sig(1) }];
    const { ledger, log } = run(ticks);
    expect(log.find(l => l.min === 60)!.rows).toEqual(['kept:8->4', 'applied:8->4']);
    expect(ledger.some(r => r.status === 'frozen')).toBe(false);
  });

  test('unmeasured at verify_at (no checks) counts as no effect', () => {
    const { log } = run([{ min: 0, signals: sig(3) }, { min: 60, signals: sig(0, 0) }]);
    expect(log[1]!.rows).toEqual(['reverted:8->4']);   // no new row either: the situation's rate is unmeasured this tick
  });

  test('OFF: no refusals window → no rows, nothing dropped', () => {
    const g = gateKnobs({ adjustments: [halve], signals: sig(3), situations: { ...SIT, refusals: null }, ledger: [], elan: 'TRAIN-MANAGER', parent: 'OP', now: T0, policy: P });
    expect(g).toEqual({ rows: [], escalations: [], dropped: [] });
  });
});
