// KNOB-LEDGER live 2 sim — stage-slots up-steps through the one knob ledger, fake clock, shipped stage-slots.yaml.
//   ROW       an up-step (test 1 → 3 with 6 waiting) is one knob row · verify_at = the stage cooldown · revert_if = no units finished
//   KEPT      a unit finished by verify_at → kept
//   FROZEN    two up-steps that left the queue as long → reverted ×2 → frozen ⊕ one Rx to OP · the next up-step is held (cap = prev)
//   QUIET     no up-step (cap ≤ prev) or no queue read → no row · a manual run never reaches this gate (node.ts live only)
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeFreeze, appendKnob, knobPath, knobUnfreeze, loadElanLedgerPolicy, readKnobs, type KnobRow } from '../elan-ledger/index.js';
import type { StageSlotsSnapshot } from './index.js';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { gateStageSlots } from './knob.js';
import { liveStageSlotsPolicy } from './live.js';

// the up-step mechanics from cap 1 — the shipped test floor (6 · LAND-30-RECEIPT-SUPPLY) is pinned in index.test.ts
// 출처: R-TST36 장면 리터럴(독립 · 바닥 1 = 정책 기본값 «a queue always gets a slot» · 12-09 08:32Z cap 1 장면)
const P0 = liveStageSlotsPolicy(); const P = { ...P0, stages: { ...P0.stages, test: { ...P0.stages.test!, floor: 1 } } }; const EP = loadElanLedgerPolicy();
const T0 = new Date('2026-12-09T09:00:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const snap = (prev: number, cap: number, queueDepth: number | undefined, doneInWindow = 0): StageSlotsSnapshot => ({
  at: T0.toISOString(), line: 'test', stages: { test: { wired: true, prev, cap, doneInWindow, delta: cap - prev, why: `대기 ${queueDepth} ÷ 슬롯 ${prev}`, ...(queueDepth === undefined ? {} : { queueDepth }), lastGoodCap: cap } } as never,
});
const gate = (s: StageSlotsSnapshot, ledger: KnobRow[], min: number) => gateStageSlots({ snapshot: s, policy: P, ledger, elan: 'GUARDIAN', parent: 'OP', now: at(min), elanPolicy: EP });
const cap = (s: StageSlotsSnapshot) => (s.stages.test as { cap: number }).cap;

describe('KNOB-LEDGER on stage-slots', () => {
  test('ROW: one up-step = one row · verify_at one cooldown later · revert_if on stage completions', () => {
    const g = gate(snap(1, 3, 6), [], 0);
    expect(g.rows.map(r => [r.knob, r.from, r.to, r.clamp, r.revert_if, r.verify_at])).toEqual([['stage-slots.test.cap', 1, 3, [1, 12], 'test.done <= 0', at(P.stages.test!.cooldownMin).toISOString()]]);
    expect(cap(g.snapshot)).toBe(3);
  });

  test('KEPT: a unit finished by verify_at', () => {
    const ledger = [...gate(snap(1, 3, 6), [], 0).rows];
    const g = gate(snap(3, 3, 2, 1), ledger, 10);
    expect(g.rows.map(r => r.status)).toEqual(['kept']);
  });

  test('FROZEN: two no-effect up-steps → frozen ⊕ Rx to OP · the next up-step is held at prev', () => {
    const ledger: KnobRow[] = [];
    const tick = (s: StageSlotsSnapshot, min: number) => { const g = gate(s, ledger, min); ledger.push(...g.rows); return g; };
    tick(snap(1, 3, 6), 0);
    expect(tick(snap(3, 5, 6), 10).rows.map(r => r.status)).toEqual(['reverted', 'applied']);
    const g = tick(snap(5, 7, 7), 20);
    expect(g.rows.map(r => r.status)).toEqual(['reverted', 'frozen']);
    expect(g.escalations.map(e => [e.actor, e.door, e.kpi])).toEqual([['OP', 'knob.unfreeze-or-restructure', 'test.done']]);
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

// KNOB-FREEZE-HOST-LOSS (OP 12-14 14:4x · land 10→29 measured on minim5 ⊕ msb1 · msb1 dark 04:31Z → frozen · cap 10 → 0 on a room-0
// tick · held at 0 for 2 h with lane room 74). Scene literals (hosts h-a · h-b) — independent of the live registry.
//   HOSTS     an up-step row records the lane's open hosts it was measured on
//   LOST      the freeze's own host is closed as not routable (down) on a later up-step → one `kept` host-loss row lifts it · the
//             up-step goes through as a new knob row on the lane without it · no Rx
//   STAYS     the freeze's hosts are still in the lane (closed only as not needed / room used up) → frozen as before
//   CEILING   a frozen stage whose cap fell below the freeze's last working value climbs back to it — never above it
describe('KNOB-FREEZE-HOST-LOSS on stage-slots', () => {
  // Keep the two-host setup host-bound at verification so the fixture can still create a real freeze.
  const laneOf = (open: string[], closed: Array<[string, string]> = []) => ({ open: open.map(host => ({ host, room: 1 })), room: open.length, roomAll: open.length, closed: closed.map(([host, why]) => ({ host, why })), dropped: [] });
  const snapL = (prev: number, c: number, queueDepth: number, lane: ReturnType<typeof laneOf>): StageSlotsSnapshot => ({
    at: T0.toISOString(), line: 'test', stages: { test: { wired: true, prev, cap: c, delta: c - prev, why: `대기 ${queueDepth} ÷ 슬롯 ${prev}`, queueDepth, doneInWindow: 0, lastGoodCap: c, lane } } as never,
  });
  const freezeOn = (lane: ReturnType<typeof laneOf>) => {
    const ledger: KnobRow[] = [];
    const tick = (s: StageSlotsSnapshot, min: number) => { const g = gate(s, ledger, min); ledger.push(...g.rows); return g; };
    expect(tick(snapL(1, 3, 6, lane), 0).rows.map(r => r.hosts)).toEqual([['h-a', 'h-b']]);
    tick(snapL(3, 5, 6, lane), 10);
    const f = tick(snapL(5, 7, 7, lane), 20);
    expect(f.rows.map(r => r.status)).toEqual(['reverted', 'frozen']);
    expect(f.rows.find(r => r.status === 'frozen')?.hosts).toEqual(['h-a', 'h-b']);
    return { ledger, tick };
  };

  test('LOST: the freeze host went down → host-loss row lifts the freeze · the up-step is a new row without that host · no Rx', () => {
    const { tick } = freezeOn(laneOf(['h-a', 'h-b']));
    const g = tick(snapL(5, 9, 8, laneOf(['h-a', 'h-c'], [['h-b', 'unhealthy (registry health down)']])), 30);
    expect(g.rows.map(r => [r.status, r.from, r.to])).toEqual([['kept', 5, 5], ['applied', 5, 9]]);
    expect(g.rows[0]!.why).toContain('host loss: h-b');
    expect(g.rows[1]!.hosts).toEqual(['h-a', 'h-c']);
    expect([cap(g.snapshot), g.held, g.escalations]).toEqual([9, [], []]);
  });

  test('STAYS: the freeze hosts are only closed as not needed or busy → frozen as before', () => {
    const { tick } = freezeOn(laneOf(['h-a', 'h-b']));
    const g = tick(snapL(5, 9, 8, laneOf(['h-a'], [['h-b', 'not needed for the slot count']])), 30);
    expect([cap(g.snapshot), g.held, g.rows]).toEqual([5, ['test'], []]);
    const busy = tick(snapL(5, 9, 8, laneOf(['h-a'], [['h-b', 'host load 30/18 over the headroom']])), 31);
    expect([cap(busy.snapshot), busy.held, busy.rows]).toEqual([5, ['test'], []]);
  });

  test('CEILING: a frozen cap that fell to 1 climbs back to the last working value (3) and no higher', () => {
    const { tick } = freezeOn(laneOf(['h-a', 'h-b']));
    // a room-0 tick took the cap down (a down-step is not a knob change) — the freeze row says 3 → 5 had no effect
    const g = tick(snapL(1, 9, 8, laneOf(['h-a', 'h-b'])), 30);
    expect([cap(g.snapshot), g.held, g.rows]).toEqual([3, ['test'], []]);
    expect((g.snapshot.stages.test as { why: string }).why).toContain('마지막 효과 값 3 까지 1→3');
    expect(cap(tick(snapL(3, 9, 8, laneOf(['h-a', 'h-b'])), 35).snapshot)).toBe(3);
  });
});

// KNOB-FREEZE-HOST-LOSS: the parent decision door (knob.freeze_door · `eln elan knob unfreeze`) — the freeze Rx named it, nothing wrote it.
//   DOOR      a live freeze + --by on the succession tail + --why → one kept row (value = the freeze's last working value) → not frozen
//   REFUSED   not frozen · --by off the tail · empty --why → refused, nothing written
//   CLI       `eln elan knob unfreeze GUARDIAN stage-slots.test.cap --by OP --why …` in an isolated state root writes that row
describe('KNOB-FREEZE-HOST-LOSS parent decision door', () => {
  const frozenLedger = () => {
    const ledger: KnobRow[] = [];
    const tick = (s: StageSlotsSnapshot, min: number) => { const g = gate(s, ledger, min); ledger.push(...g.rows); return g; };
    tick(snap(1, 3, 6), 0); tick(snap(3, 5, 6), 10); tick(snap(5, 7, 7), 20);
    return ledger;
  };
  const parent = EP.rx.successionTail[0]!;
  test('DOOR: the parent lifts a live freeze with one kept row · the next up-step goes through', () => {
    const ledger = frozenLedger();
    const row = knobUnfreeze(ledger, { elan: 'GUARDIAN', knob: 'stage-slots.test.cap', by: parent, why: 'host loss · spots joined' }, at(25), EP);
    expect([row.status, row.from, row.to, row.reason.includes(EP.knob.freezeDoor), row.why]).toEqual(['kept', 3, 3, true, `parent decision (${parent.toUpperCase()}): unfreeze — host loss · spots joined`]);
    expect(activeFreeze([...ledger, row], 'GUARDIAN', 'stage-slots.test.cap', at(25), EP.knob.freezeTtlMin)).toBeNull();
    const next = gate(snap(5, 7, 8), [...ledger, row], 30);
    expect([cap(next.snapshot), next.rows.map(r => r.status)]).toEqual([7, ['applied']]);
  });
  test('REFUSED: not frozen · not on the tail · no why', () => {
    expect(() => knobUnfreeze([], { elan: 'GUARDIAN', knob: 'stage-slots.test.cap', by: parent, why: 'x' }, at(0), EP)).toThrow('not frozen');
    expect(() => knobUnfreeze(frozenLedger(), { elan: 'GUARDIAN', knob: 'stage-slots.test.cap', by: 'SIM-NOBODY', why: 'x' }, at(25), EP)).toThrow('only the parent chain');
    expect(() => knobUnfreeze(frozenLedger(), { elan: 'GUARDIAN', knob: 'stage-slots.test.cap', by: parent, why: '  ' }, at(25), EP)).toThrow('--why is required');
  });
  test('CLI: eln elan knob unfreeze writes the decision row in the instance ledger · a second call is refused', async () => {
    const root = mkdtempSync(join(tmpdir(), 'knob-unfreeze-'));
    try {
      const file = knobPath(root, 'GUARDIAN', EP);
      // the scene clock is 12-09; the CLI decides on the wall clock — the freeze is moved to «just now» (inside freeze_ttl_min)
      const shift = Date.now() - at(20).getTime();
      const moved = (iso: string) => new Date(Date.parse(iso) + shift).toISOString();
      appendKnob(file, frozenLedger().map(r => ({ ...r, at: moved(r.at), verify_at: moved(r.verify_at) })));
      const run = () => simCli(['elan', 'knob', 'unfreeze', 'GUARDIAN', 'stage-slots.test.cap', '--by', parent, '--why', 'sim decision'],
        { allowPaths: [['elan', 'knob', 'unfreeze']], stateRoot: root });
      const first = await run();
      const written = readKnobs(file).filter(r => r.id.includes(':parent-decision:'));
      expect([first.exitCode, written.length, written[0]?.status]).toEqual([0, 1, 'kept']);
      const second = await run();
      expect([second.exitCode, second.stderr.includes('not frozen')]).toEqual([1, true]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('foreign finisher applied row is not swept by stage slots', () => {
  const foreign: KnobRow = { kind: 'knob', id: 'foreign', elan: 'GUARDIAN', knob: 'land.finisher.concurrency', from: 3, to: 6, clamp: [1, 6], reason: 'test', status: 'applied', at: T0.toISOString(), verify_at: at(1).toISOString(), revert_if: 'finisher_batch_done_per_h <= 6' };
  expect(gate(snap(1, 1, 6), [foreign], 60).rows).toEqual([]);
});

describe('runtime policy overrides', () => {
  test('admitted replacement survives a lower policy ceiling and supersedes history at expiry', () => {
    const { applyStageSlotsOverrides, validateStageSlotsOverride } = require('./knob.js');
    const original = { ...P, stages: { ...P.stages, test: { ...P.stages.test!, floor: 1, ceiling: 4 } } };
    const lowered = { ...original, stages: { ...original.stages, test: { ...original.stages.test, ceiling: 3 } } };
    const first = { actor: 'OP', stage: 'test', floor: 2, reason: 'first', at: at(0).toISOString(), expiresAt: at(60).toISOString(), admittedCeiling: 4 };
    const replacement = { ...first, floor: 4, at: at(1).toISOString(), expiresAt: at(10).toISOString() };
    validateStageSlotsOverride(first, original, at(0)); validateStageSlotsOverride(replacement, original, at(1));
    expect(applyStageSlotsOverrides(lowered, [first, replacement], at(2)).stages.test.floor).toBe(3);
    expect(applyStageSlotsOverrides(lowered, [first, replacement], at(10)).stages.test.floor).toBe(1);
    expect(applyStageSlotsOverrides(lowered, [first, { ...replacement, floor: 5 }], at(2)).stages.test.floor).toBe(2);
  });
  test('legacy replacement cannot revive prior decision under lowered ceiling', () => {
    const { applyStageSlotsOverrides, validateStageSlotsOverride } = require('./knob.js');
    const original = { ...P, stages: { ...P.stages, test: { ...P.stages.test!, floor: 1, ceiling: 4 } } };
    const lowered = { ...original, stages: { ...original.stages, test: { ...original.stages.test, ceiling: 3 } } };
    const first = { actor: 'OP', stage: 'test', floor: 2, reason: 'first', at: at(0).toISOString(), expiresAt: at(60).toISOString() };
    const replacement = { ...first, floor: 4, at: at(1).toISOString(), expiresAt: at(10).toISOString() };
    validateStageSlotsOverride(first, original, at(0)); validateStageSlotsOverride(replacement, original, at(1));
    expect(applyStageSlotsOverrides(lowered, [first, replacement], at(2)).stages.test.floor).toBe(1);
    expect(applyStageSlotsOverrides(lowered, [first, replacement], at(10)).stages.test.floor).toBe(1);
    expect(applyStageSlotsOverrides(lowered, [first, { ...replacement, reason: '' }], at(2)).stages.test.floor).toBe(2);
    expect(applyStageSlotsOverrides(lowered, [first, { ...replacement, admittedCeiling: 'invalid' }], at(2)).stages.test.floor).toBe(2);
  });
  test('valid guardian override changes floor and expires back to policy', () => {
    const { applyStageSlotsOverrides } = require('./knob.js');
    const row = { actor: 'GUARDIAN', stage: 'test', floor: 7, reason: 'supply refill', at: at(0).toISOString(), expiresAt: at(10).toISOString() };
    expect(applyStageSlotsOverrides(P, [row], at(1)).stages.test.floor).toBe(7);
    expect(applyStageSlotsOverrides(P, [row], at(10)).stages.test.floor).toBe(P.stages.test!.floor);
  });
});

test('runtime overrides reject missing reasons and invalid values', () => {
  const { validateStageSlotsOverride } = require('./knob.js');
  const row = { actor: 'GUARDIAN', stage: 'test', floor: 7, reason: 'refill', at: at(0).toISOString(), expiresAt: at(10).toISOString() };
  expect(() => validateStageSlotsOverride({ ...row, reason: '  ' }, P, at(1))).toThrow();
  expect(() => validateStageSlotsOverride({ ...row, ghMinShareLeft: 2 }, P, at(1))).toThrow();
  expect(() => validateStageSlotsOverride({ ...row, actor: 'OTHER' }, P, at(1))).toThrow();
  expect(() => validateStageSlotsOverride(row, P, at(10))).toThrow();
});

for (const missing of ['stage', 'queueDepth']) {
  test('pending verification preserves the reverted tail when missing ' + missing, () => {
    const ledger = gate(snap(1, 3, 6), [], 0).rows;
    ledger.push(...gate(snap(3, 5, 6), ledger, 10).rows);
    const snapshot = missing === 'stage' ? { ...snap(5, 5, 6), stages: {} as StageSlotsSnapshot['stages'] } : snap(5, 5, undefined);
    const actions: string[] = [];
    const g = gateStageSlots({ snapshot, policy: P, ledger, elan: 'GUARDIAN', parent: 'OP', now: at(20), elanPolicy: EP, actions });
    expect(g.rows).toEqual([]);
    expect(actions).toContain('knob test verification unavailable: missing ' + missing);
    expect(gate(snap(5, 5, 6), ledger, 30).rows.map(r => r.status)).toEqual(['reverted', 'frozen']);
  });
}

test('two unavailable ticks cannot stack raises for one recovery reading', () => {
  const ledger: KnobRow[] = [];
  let prev = 1;
  const tick = (min: number, available: boolean) => {
    const snapshot = snap(prev, prev + 2, 6);
    Object.assign(snapshot.stages.test!, { doneInWindow: 0 });
    const g = gateStageSlots({ snapshot, policy: P, ledger, elan: 'GUARDIAN', parent: 'OP', now: at(min), elanPolicy: EP,
      verifyStage: () => available ? { demand: 6, hostRoom: 1, capRoom: prev } : null });
    ledger.push(...g.rows);
    prev = cap(g.snapshot);
    return g;
  };
  tick(0, true);
  const outages = [tick(10, false), tick(20, false)];
  const recovery = tick(30, true);
  expect(recovery.rows.map(r => r.status)).toEqual(['reverted', 'applied']);
  expect(recovery.escalations).toEqual([]);
  for (const g of outages) {
    expect(g.rows).toEqual([]);
    expect(g.snapshot.stages.test).toMatchObject({ cap: 3, delta: 0, lastGoodCap: 3 });
  }
  expect(cap(recovery.snapshot)).toBe(5);
  expect(tick(40, true).rows.map(r => r.status)).toEqual(['reverted', 'frozen']);
});

test('legacy overlapping raises consume only one recovery reading', () => {
  const first = gate(snap(1, 3, 6), [], 0).rows[0]!;
  const second = gate(snap(3, 5, 6), [], 10).rows[0]!;
  const ledger = [first, second];
  let reads = 0;
  const recovered = gateStageSlots({ snapshot: snap(5, 5, 6), policy: P, ledger, elan: 'GUARDIAN', parent: 'OP', now: at(30), elanPolicy: EP,
    verifyStage: () => { reads++; return { demand: 6, hostRoom: 1, capRoom: 5 }; } });
  expect(reads).toBe(1);
  expect(recovered.rows.map(r => [r.id, r.status])).toEqual([[first.id, 'kept'], [second.id, 'reverted']]);
  expect(recovered.rows[0]!.why).toContain(second.id);
  expect(recovered.rows[0]!.reading).toBeUndefined();
  expect(recovered.escalations).toEqual([]);
  expect(gate(snap(5, 5, 6), [...ledger, ...recovered.rows], 40).rows).toEqual([]);
});

test('two legacy outage raises wait for the newest cooldown before judging recovered demand', () => {
  const ledger: KnobRow[] = [];
  for (const [min, prev] of [[0, 1], [10, 3]] as const) {
    const snapshot = snap(prev, prev + 2, 6);
    Object.assign(snapshot.stages.test!, { doneInWindow: 0 });
    // Replay each historical writer without the pending guard seeing the other raise.
    ledger.push(...gateStageSlots({ snapshot, policy: P, ledger: [], elan: 'GUARDIAN', parent: 'OP', now: at(min), elanPolicy: EP }).rows);
  }
  expect(ledger.map(r => r.status)).toEqual(['applied', 'applied']);
  const early = gate(snap(5, 7, 6), ledger, 10);
  expect(early.rows.map(r => r.status)).toEqual(['kept']);
  expect(cap(early.snapshot)).toBe(5);
  ledger.push(...early.rows);
  const snapshot = snap(5, 7, 6);
  Object.assign(snapshot.stages.test!, { doneInWindow: 0 });
  const recovered = gate(snapshot, ledger, 30);
  expect(recovered.rows.map(r => r.status)).toEqual(['reverted', 'applied']);
  expect(recovered.rows[0]!.id).toBe(ledger[1]!.id);
  expect(recovered.escalations).toEqual([]);
});
