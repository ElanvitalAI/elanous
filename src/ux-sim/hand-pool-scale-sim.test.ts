// HAND-POOL-LEDGER-SCALE — sim scenes (D-20261129-04: a supervision change ships with its sim). The kit's pure fold and plan,
// driven over a 5-minute tick world: DSP writes demand rows, the fake door opens HAND-<nn> panes, the ritual
// writes released rows. Expected values are literals (rule 11), not computed with the product's functions.
import { describe, expect, test } from 'bun:test';
import type { Fact } from '../fed-state/ledger.js';
import { handUsageEvents, workEventFact } from '../fed-state/work-event.js';
import { tickFrom, carryOpenHands, demandSamples, openedHands, poolUsage, poolUsageLines, quarantinedSeats, usageSessions } from '../kit/hand-pool-scale/index.js';
import { COST, HandPoolWorld, iso, policy } from './sim-world/supervisors/hand-pool-scale.js';

const World = HandPoolWorld;
// #45115 raised the live ceiling. Replay these historical burn boundaries with their original budget.
const HAND_HOURS = 600;
const budgetPlan = (w: HandPoolWorld) => tickFrom({
  now: w.now, policy: { ...policy, budgetUsdPerDay: HAND_HOURS * COST }, costPerHandHourUsd: COST,
  facts: w.facts, events: handUsageEvents(w.facts), pool: [...w.hands.values()],
}).plan;

describe('scene 1 · ready 120 · hands 10 → the pool grows', () => {
  test('no up before the 12-min sustain window is covered (first at the 15-min tick), then +4 per window, never two steps in one window', async () => {
    const w = new World(10);
    const seen: string[] = [];
    for (let m = 0; m <= 45; m += 5) {
      w.demand(120);
      const p = w.plan();
      seen.push(`${m}:${p.up}${p.blocked ? `/${p.blocked}` : ''}`);
      await w.apply(p, new Set([...w.hands.keys()]));
      w.tick(5);
    }
    expect(seen).toEqual(['0:0/not-sustained', '5:0/not-sustained', '10:0/not-sustained', '15:4', '20:0/cooldown', '25:0/cooldown', '30:4', '35:0/cooldown', '40:0/cooldown', '45:4']);
    expect(w.liveCount()).toBe(22);
    expect(w.log.filter((l) => l.startsWith('open'))).toEqual(['open HAND-11', 'open HAND-12', 'open HAND-13', 'open HAND-14', 'open HAND-15', 'open HAND-16',
      'open HAND-17', 'open HAND-18', 'open HAND-19', 'open HAND-20', 'open HAND-21', 'open HAND-22']);
  });

  test('a silent DSP (no fresh demand row) never grows the pool', async () => {
    const w = new World(10);
    w.demand(120); w.tick(20);
    const p = w.plan();
    expect(p.up).toBe(0);
    expect(p.blocked).toBe('no-demand-signal');
  });
});

describe('scene 2 · the cells run out → the pool shrinks only after the return ritual', () => {
  test('ready 0 · idle 60 min · low use → every hand (used or not) waits for its released row; then close, floor min_hands', async () => {
    const w = new World(4);
    // HAND-01 worked a cell (claimed → done) and the ritual released it; HAND-02 worked one with no released row yet;
    // HAND-03 never had a session but its ritual ran (released row); HAND-04 has neither.
    w.facts.push({ ...workEventFact({ seat: 'HAND-01', cell: 'C-1', event: 'claimed', coordinator: 'TC' }), ts: iso(w.now) } as Fact);
    w.facts.push({ ...workEventFact({ seat: 'HAND-02', cell: 'C-2', event: 'claimed', coordinator: 'UX' }), ts: iso(w.now) } as Fact);
    w.tick(2);
    w.facts.push({ ts: iso(w.now), type: 'cell', cell: 'C-1', state: 'green', doneBy: 'HAND-01' });
    w.facts.push({ ts: iso(w.now), type: 'cell', cell: 'C-2', state: 'green', doneBy: 'HAND-02' });
    w.tick(1);
    w.facts.push({ ts: iso(w.now), type: 'hand', seat: 'HAND-01', cell: 'C-1', state: 'released', source: 'hand-release' });
    w.facts.push({ ts: iso(w.now), type: 'hand', seat: 'HAND-03', state: 'released', source: 'hand-release' });
    for (const h of w.hands.values()) w.hands.set(h.seat, { ...h, state: 'idle', since: w.now });
    w.tick(61);
    w.demand(0);
    const p = w.plan();
    expect(p.up).toBe(0);
    expect(p.close).toEqual(['HAND-01', 'HAND-03']);
    expect(p.awaitingRelease).toEqual(['HAND-02']);
    await w.apply(p);
    expect(w.liveCount()).toBe(2);
    expect(w.facts.filter((f) => f.type === 'hand' && f.state === 'closed').map((f) => `${f.seat} ${f.result}`)).toEqual(['HAND-01 low-use', 'HAND-03 low-use']);
    w.tick(5); w.demand(0);
    const again = w.plan();
    expect(again.close).toEqual([]); // 2 live = min_hands 2
  });

  test('a hand with no session and no released row is never closed', async () => {
    const w = new World(3);
    w.tick(61); w.demand(0);
    const p = w.plan();
    expect(p.close).toEqual([]);
    expect(p.awaitingRelease).toEqual(['HAND-01', 'HAND-02', 'HAND-03']);
  });
});

describe('scene 3 · the day budget stops the growth', () => {
  test('hands opened today use the budget; the next up is blocked budget, not opened', async () => {
    const w = new World(26);
    // 26 live hands (HAND-01…26) opened by the scale at 00:00 and still open at 23:15 = 26 × 23.25 h × $1.5 = $906.75 — the scenario day budget is $900.
    w.now = new Date(2026, 10, 29, 23, 0).getTime();
    for (const seat of w.hands.keys()) w.facts.push({ ts: iso(new Date(2026, 10, 29, 0, 0).getTime()), type: 'hand', seat, state: 'opened', ref: `pane-${seat}`, source: 'hand-pool' });
    for (let m = 0; m <= 15; m += 5) { w.demand(120); if (m < 15) w.tick(5); }
    expect(w.plan().up).toBe(policy.step); // #45115 leaves room for a full step here.
    const p = budgetPlan(w);
    expect(p.up).toBe(0);
    expect(p.blocked).toBe('budget');
    expect(p.spentTodayUsd).toBe(906.75);
  });

  test('working hands burn to midnight: 26 WORKING hands since 00:00 at 09:15 project $936 of $900 → no 27th hand (a hand to midnight = 14.75 h × $1.5 = $22.13)', async () => {
    const w = new World(0);
    for (let i = 0; i < 26; i++) w.addHand('working', `C-${i}`);
    for (const seat of w.hands.keys()) w.facts.push({ ts: iso(new Date(2026, 10, 29, 0, 0).getTime()), type: 'hand', seat, state: 'opened', ref: `pane-${seat}`, source: 'hand-pool' });
    for (let m = 0; m <= 15; m += 5) { w.demand(120); if (m < 15) w.tick(5); }
    expect(w.plan().up).toBe(policy.step); // #45115 leaves room for a full step here.
    const p = budgetPlan(w);
    expect(p.up).toBe(0);
    expect(p.blocked).toBe('budget');
    expect(p.why).toBe('준비 120 ÷ 쉬는 손 0 = 120 (목표 2) — 페이스 경보: 오늘 $360.75 · 소진 $39/h(일하는 손 26 · 쉬는 손 0은 1h 뒤 축소) → 자정 예상 $936 + 손 하나 $22.13 > 하루 예산 $900');
  });

  test('carry-over: a hand the scale opened yesterday 22:00 and still running is charged today; one whose pane is gone is not', async () => {
    const w = new World(10);
    w.now = new Date(2026, 10, 29, 9, 15).getTime();
    const yesterday = new Date(2026, 10, 28, 22, 0).getTime();
    const all: Fact[] = [
      { ts: iso(yesterday), type: 'hand', seat: 'HAND-01', state: 'opened', ref: 'pane-HAND-01', source: 'hand-pool' },
      { ts: iso(yesterday), type: 'hand', seat: 'HAND-GONE', state: 'opened', ref: 'pane-GONE', source: 'hand-pool' },
      { ts: iso(yesterday), type: 'hand', seat: 'HAND-02', state: 'opened', ref: 'pane-HAND-02', source: 'hand-pool' },
      { ts: iso(yesterday + 30 * 60_000), type: 'hand', seat: 'HAND-02', state: 'closed', ref: 'pane-HAND-02', source: 'hand-pool' },
    ];
    const since = new Date(2026, 10, 29, 0, 0).getTime();
    expect(carryOpenHands(all, since).map((f) => `${f.state} ${f.seat}`)).toEqual(['opened HAND-01', 'opened HAND-GONE']);
    w.facts = carryOpenHands(all, since);
    w.demand(120);
    // HAND-01: 00:00 → 09:15 = 9.25 h × $1.5 = $13.88 · HAND-GONE: not in the pool → settled at its open time → $0
    expect(w.plan().spentTodayUsd).toBe(13.88);
  });

  test('max_hands caps the pool', async () => {
    const w = new World(30);
    for (let m = 0; m <= 15; m += 5) { w.demand(500); if (m < 15) w.tick(5); }
    const p = w.plan();
    expect(p.up).toBe(0);
    expect(p.blocked).toBe('max');
  });
});

describe('scene 4 · a hand with no first turn is quarantined', () => {
  test('opened · no work next row in readback_min → closed, quarantined 6 h, counted in the first-turn failure rate', async () => {
    const w = new World(10);
    for (let m = 0; m <= 15; m += 5) { w.demand(120); if (m < 15) w.tick(5); }
    await w.apply(w.plan(), new Set());
    expect(w.log).toEqual(['open HAND-11', 'open HAND-12', 'open HAND-13', 'open HAND-14']);
    w.tick(20); w.demand(120);
    const p = w.plan();
    expect(p.firstTurnCheck.map((o) => o.seat)).toEqual(['HAND-11', 'HAND-12', 'HAND-13', 'HAND-14']);
    expect(p.up).toBe(0); // the 20-min gap broke the sustain window
    await w.apply(p, new Set(['HAND-11', 'HAND-13', 'HAND-14'])); // HAND-12 never pulled
    expect(w.log).toEqual(['open HAND-11', 'open HAND-12', 'open HAND-13', 'open HAND-14', 'quarantine HAND-12']);
    const q = quarantinedSeats(w.facts, w.now, policy);
    expect([...q]).toEqual(['HAND-12']);
    const usage = poolUsage({ now: w.now, windowMin: 60, policy, sessions: [], pool: [...w.hands.values()], samples: demandSamples(w.facts), opened: openedHands(w.facts), quarantined: q });
    expect(usage.kpi.opened).toBe(4);
    expect(usage.kpi.firstTurnFailRate).toBe(0.25);
    expect(usage.kpi.firstTurnFailed).toBe(1);
  });
});

describe('scene 5 · usage anomalies (coordinator note 12:1x)', () => {
  test('7 WORKING hands with no claimed cell 15 min+ · three on one cell → working-without-cell ×4 · cell-multi-writer ×1', async () => {
    const w = new World(0);
    for (let i = 0; i < 4; i++) w.addHand('working');
    for (const seat of ['HAND-05', 'HAND-06', 'HAND-07']) {
      w.hands.set(seat, { seat, home: 'TC', state: 'working', cell: 'GRAPH-EDGE', since: w.now, pane: 'WORKING' });
      w.facts.push({ ...workEventFact({ seat, cell: 'GRAPH-EDGE', event: 'claimed', coordinator: 'TC' }), ts: iso(w.now) } as Fact);
    }
    w.next = 8;
    w.tick(16); w.demand(3);
    const sessions = usageSessions(handUsageEvents(w.facts), w.facts);
    const usage = poolUsage({ now: w.now, windowMin: 60, policy, sessions, pool: [...w.hands.values()], samples: demandSamples(w.facts), opened: [], quarantined: new Set() });
    expect(usage.anomalies.map((a) => `${a.rule}→${a.to}:${a.hands.join(',')}`)).toEqual([
      'working-without-cell→TC:HAND-01', 'working-without-cell→TC:HAND-02', 'working-without-cell→TC:HAND-03', 'working-without-cell→TC:HAND-04',
      'cell-multi-writer→TC:HAND-05,HAND-06,HAND-07',
    ]);
    expect(usage.coordinators).toEqual([{ coordinator: 'TC', handMin: 48, hands: 3, sessions: 3, results: { open: 3 } }]);
    const lines = poolUsageLines(usage);
    expect(lines.some((l) => l.startsWith('⚠ cell-multi-writer → TC: GRAPH-EDGE 에 손 3(HAND-05,HAND-06,HAND-07)'))).toBe(true);
    expect(lines.find((l) => l.startsWith('KPI:'))).toBe('KPI: 손 가동률 12% · 준비 칸/쉬는 손 3 (준비 3 · 쉬는 손 0) · 첫 턴 실패율 ? (0/0) · 이상 5');
    await w.apply(w.plan(), new Set());
    const incidents = w.facts.filter(f => f.type === 'hand' && f.state === 'incident');
    expect(incidents.filter(f => f.kind === 'working-without-cell').map(f => f.seat))
      .toEqual(['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04']);
    expect(w.log.filter(line => line.includes('working-without-cell'))).toEqual([]);
  });
});

describe('scene 6 · HAND-BUDGET-PACE-PROJECTION — the day budget follows the burn, not a reservation of every open hand', () => {
  // 03:00 local · 24 hands opened by the scale at 00:00: 9 closed at 02:40 (panes gone) · 15 live = 9 WORKING + 6 idle.
  // spent = 15 × 3 h × $1.5 ($67.50) + 9 × 2.667 h × $1.5 ($36) = $103.50 · hours to midnight 21.
  const night = (workingLive: number, idleLive: number, gone: number) => {
    const midnight = new Date(2026, 11, 10, 0, 0).getTime();
    const w = new World(0, midnight + 2 * 3_600_000 + 45 * 60_000);
    for (let i = 0; i < workingLive; i++) w.addHand('working', `C-${i}`);
    for (let i = 0; i < idleLive; i++) w.addHand('idle');
    for (const seat of w.hands.keys()) w.facts.push({ ts: iso(midnight), type: 'hand', seat, state: 'opened', ref: `pane-${seat}`, source: 'hand-pool' });
    for (let i = 0; i < gone; i++) {
      const seat = `HAND-G${i}`;
      w.facts.push({ ts: iso(midnight), type: 'hand', seat, state: 'opened', ref: `pane-${seat}`, source: 'hand-pool' });
      w.facts.push({ ts: iso(midnight + 160 * 60_000), type: 'hand', seat, state: 'closed', ref: `pane-${seat}`, source: 'hand-pool' });
    }
    for (let m = 0; m <= 15; m += 5) { w.demand(347); if (m < 15) w.tick(5); }
    return w;
  };

  test('03:00 · $103.50 spent · 9 working × $1.5/h × 21 h + 6 idle × 1 h shrink → $396 projected → +4 (before: 15 open × 21 h reserved = $576 + $31.50 > the old $600 → blocked)', async () => {
    const w = night(9, 6, 9);
    const p = w.plan();
    expect(p.spentTodayUsd).toBe(103.5);
    expect(p.blocked).toBeUndefined();
    expect(p.up).toBe(4);
    await w.apply(p, new Set([...w.hands.keys()]));
    expect(w.log.filter((l) => l.startsWith('open'))).toEqual(['open HAND-16', 'open HAND-17', 'open HAND-18', 'open HAND-19']);
  });

  test('a real burn spike — 28 hands WORKING at 03:00 → $126 + 28 × $31.50 = $1008 projected > $900 → blocked budget with the pace alarm', async () => {
    const p = budgetPlan(night(28, 0, 0));
    expect(p.up).toBe(0);
    expect(p.blocked).toBe('budget');
    expect(p.why).toBe('준비 347 ÷ 쉬는 손 0 = 347 (목표 2) — 페이스 경보: 오늘 $126 · 소진 $42/h(일하는 손 28 · 쉬는 손 0은 1h 뒤 축소) → 자정 예상 $1008 + 손 하나 $31.5 > 하루 예산 $900');
  });

  test('near the cap the projection opens only what fits: 22 working at 03:00 → $99 + $693 = $792 → +3 ($31.50 each)', async () => {
    const p = budgetPlan(night(22, 0, 0));
    expect(p.up).toBe(3);
    expect(p.why).toContain('(daily budget $900)');
  });
});
