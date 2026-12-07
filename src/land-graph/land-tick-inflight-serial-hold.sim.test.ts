// LAND-TICK-INFLIGHT-SERIAL-HOLD (12-07 실측): one land tick decided 6 lands at 09:57Z and then spent 30 min re-measuring the rest
// (decide 1,817 s · 19 lands deferred «tick budget spent») — no decision row until 10:43Z while merges ran slow on the desk. Scene:
// slow merges (30 min each on the gate desk) ⊕ a slow decide (each PR re-measure costs 60 s of tick clock). The decide budget parks
// what it cannot measure for the next tick, in-flight lands are never re-measured, and decision rows keep flowing tick after tick.
import { afterAll, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { TrainWorld } from '../ux-sim/sim-world/supervisors/train-desk.js';
import { evaluatePredicate, parsePredicate, type ConditionProbes } from '../loops/trigger-conditions.js';
import { readTriggerDecl } from '../loops/trigger-registry.js';
import { landHome, readLedger, tickLand } from './land-graph.js';

const worlds: TrainWorld[] = [];
afterAll(() => { for (const w of worlds) rmSync(w.dir, { recursive: true, force: true }); });
const MIN = 60_000; // 출처: #43850 scene clock — one minute in ms
const MEASURE_MS = 60_000; // 출처: scene — one PR re-measure costs a minute of tick time (12-07 decideSlow rows 38–143 s)
const DECIDE_BUDGET_SEC = 180; // 출처: graphs/loop-agents/train-manager/agent.yaml decide_budget_sec

function world(prs: number) {
  // 출처: #43850 scene — every merge takes 30 min on the desk (12-07: one tick's lands merged over 46 min) · 20 slots
  const w = new TrainWorld(() => ({ mins: 30, end: 'merge' }), 20);
  worlds.push(w);
  for (let i = 1; i <= prs; i++) w.addPr(81100 + i);
  return w;
}

/** One tick whose re-measures cost tick clock · returns the result and the PRs it re-measured. */
async function slowTick(w: TrainWorld, decideBudgetSec?: number) {
  let ms = 0;
  const measured: number[] = [];
  const base = w.deps({ desk: true, clock: () => ms });
  const r = await tickLand({
    ...base,
    receipt: (n, h) => { ms += MEASURE_MS; measured.push(n); return base.receipt(n, h); },
    ...(decideBudgetSec ? { decideBudgetSec } : {}),
  });
  return { r, measured, tickMs: ms };
}

test('the shipped policy carries a decide budget well under the tick budget', () => {
  const pol = (parseYaml(readFileSync(join(import.meta.dir, '../../graphs/loop-agents/train-manager/agent.yaml'), 'utf8')) as { policies: Record<string, number> }).policies;
  expect(pol.decide_budget_sec).toBe(DECIDE_BUDGET_SEC);
  expect(pol.decide_budget_sec!).toBeLessThan(pol.tick_budget_sec!);
});

test('slow merges ⊕ slow decide: decisions keep flowing every tick · in-flight lands are never re-measured · each PR lands once', async () => {
  const w = world(10);
  const decisionTimes: number[] = [];
  const stamp = () => { for (const x of readLedger(w.stateRoot)) if (x.event === 'decision' || x.event === 'landing') decisionTimes.push(Date.parse(String(x.at ?? ''))); };

  // tick 1: the budget (180 s) measures 3 PRs (3 × 60 s) · 7 parked for the next tick (no land · no refusal)
  const t1 = await slowTick(w, DECIDE_BUDGET_SEC);
  expect(t1.measured).toEqual([81101, 81102, 81103]);
  expect(t1.r.desk?.submitted).toBe(3);
  expect(t1.r.budget?.deferredDecides).toBe(7);
  expect(t1.r.budget?.deferredLands).toBe(0);
  // 출처: #43850 done-when — the decide pass stops at its budget
  expect(t1.tickMs).toBeLessThanOrEqual(DECIDE_BUDGET_SEC * 1000);
  expect(t1.r.decisions.filter(x => x.action === 'refuse')).toEqual([]);
  w.dispatch();

  // tick 2 (2 min later · merges still running): the 3 in-flight lands cost nothing · the next 3 are measured and submitted
  w.now += 2 * MIN;
  const t2 = await slowTick(w, DECIDE_BUDGET_SEC);
  expect(t2.measured).toEqual([81104, 81105, 81106]);
  expect(t2.r.desk?.submitted).toBe(3);
  expect(t2.r.decisions.filter(x => x.why === 'land in flight').map(x => x.pr)).toEqual([81101, 81102, 81103]);
  w.dispatch();

  // ticks 3..: the rest drain while no merge has finished yet
  w.now += 2 * MIN;
  const t3 = await slowTick(w, DECIDE_BUDGET_SEC);
  expect(t3.measured).toEqual([81107, 81108, 81109]);
  w.dispatch();
  w.now += 2 * MIN;
  const t4 = await slowTick(w, DECIDE_BUDGET_SEC);
  expect(t4.measured).toEqual([81110]);
  w.dispatch();
  stamp();
  // every land was handed out within 6 min of the first tick although no merge finished (30 min each)
  expect(w.launches.map(l => l.pr).sort()).toEqual(Array.from({ length: 10 }, (_, i) => 81101 + i));
  const sorted = [...new Set(decisionTimes)].sort((a, b) => a - b);
  // 출처: #43850 scene — one stamp per tick at least (ticks 1–4)
  expect(sorted.length).toBeGreaterThanOrEqual(4);
  // 출처: #43850 cell LAND-TICK-INFLIGHT-SERIAL-HOLD done-when — gap between ledger decision rows ≤ 5 min
  for (let i = 1; i < sorted.length; i++) expect(sorted[i]! - sorted[i - 1]!).toBeLessThanOrEqual(5 * MIN);

  // the merges finish → each PR lands exactly once
  w.now += 31 * MIN; w.settle();
  await slowTick(w, DECIDE_BUDGET_SEC);
  expect([...w.mergesOf.values()].every(n => n === 1)).toBe(true);
  expect(w.mergesOf.size).toBe(10);
});

test('without the decide budget the same scene re-measures in-flight-free PRs all tick long (the 12-07 hold)', async () => {
  const w = world(10);
  const t1 = await slowTick(w);
  expect(t1.measured.length).toBe(10); // 10 min of decide in one tick: nothing new is decided until it ends
  expect(t1.tickMs).toBe(10 * MEASURE_MS);
});

// ── #43850 review must-fixes ─────────────────────────────────────────────────────────────────────────────────────────────────

test('plan (dry) ignores the decide budget: the 1st PR exhausts it and plan still returns the 2nd PR\'s real verdict', async () => {
  const run = async (decideBudgetSec?: number) => {
    const w = world(2);
    let ms = 0;
    const base = w.deps({ desk: true, clock: () => ms });
    // 출처: #43850 review — the first re-measure alone spends more than the 180 s budget
    const r = await tickLand({ ...base, dry: true, receipt: (n, h) => { ms += 200_000; return base.receipt(n, h); }, ...(decideBudgetSec ? { decideBudgetSec } : {}) });
    return r.decisions.find(x => x.pr === 81102)!;
  };
  const withBudget = await run(DECIDE_BUDGET_SEC);
  const without = await run();
  expect(withBudget.action).not.toBe('wait');
  expect(withBudget.why ?? '').not.toContain('decide budget');
  expect({ action: withBudget.action, why: withBudget.why }).toEqual({ action: without.action, why: without.why });
});

test('last-tick.json with only decideBudgetSec: no submit limit is written (no limitSec: 0)', async () => {
  const w = world(4);
  let ms = 0;
  const base = w.deps({ desk: true, clock: () => ms });
  const { tickBudgetSec: _unset, ...noSubmitLimit } = base;
  await tickLand({ ...noSubmitLimit, receipt: (n, h) => { ms += MEASURE_MS; return base.receipt(n, h); }, decideBudgetSec: DECIDE_BUDGET_SEC });
  const last = JSON.parse(readFileSync(join(landHome(w.stateRoot), 'last-tick.json'), 'utf8')) as { budget: Record<string, unknown> };
  expect('limitSec' in last.budget).toBe(false);
  expect(last.budget.decideLimitSec).toBe(DECIDE_BUDGET_SEC);
  expect(last.budget.deferredDecides).toBe(1);
});

test('per-item overrun: a re-measure that starts at 179 s and takes 143 s finishes · the decide pass ends at ≤ budget + one item', async () => {
  const w = world(3);
  let ms = 0;
  const cost = [179_000, 143_000, 60_000]; // 출처: #43850 review should-fix — 179 s start · 143 s = the slowest 12-07 decideSlow row
  let i = 0;
  const base = w.deps({ desk: true, clock: () => ms });
  const r = await tickLand({ ...base, receipt: (n, h) => { ms += cost[i++]!; return base.receipt(n, h); }, decideBudgetSec: DECIDE_BUDGET_SEC });
  expect(r.desk?.submitted).toBe(2);
  expect(r.budget?.deferredDecides).toBe(1);
  // 출처: #43850 done line — allowance = decide_budget_sec + one in-progress item (≤ 143 s measured) = 323 s
  expect(ms).toBeLessThanOrEqual((DECIDE_BUDGET_SEC + 143) * 1000);
});

/** One synthetic clock drives the scene: each re-measure advances the world clock by `cost(k)` (k = the k-th re-measure of that
 *  tick), the land trigger is the condition the real registry loads (`readTriggerDecl` · predicate · cooldown · max_wait) evaluated
 *  every minute on that clock with the registry's fire rule (fired_key = the key evaluated at fire time), the desk settles on it. */
async function triggerScene(opts: { dropParkedBell?: boolean; cost?: (k: number) => number; prs?: number; minutes?: number } = {}) {
  const w = world(opts.prs ?? 10);
  const t0 = w.now;
  const cond = readTriggerDecl('graphs/triggers/land-graph.yaml', join(import.meta.dir, '../..')).condition!;
  const raw = cond.predicate as unknown as { kind: string; parts: Array<{ file: string }> };
  const pred = opts.dropParkedBell ? parsePredicate({ ...raw, parts: raw.parts.filter(p => !p.file.endsWith('parked.bell')) }) : cond.predicate;
  const expand = (x: string) => x.replace('{stateRoot}', w.stateRoot).replace('{seatState}', join(w.dir, 'seat-state'));
  const probes = { now: () => new Date(w.now), mtimeMs: (p: string) => (existsSync(p) ? statSync(p).mtimeMs : null) } as unknown as ConditionProbes;
  let lastKey: string | null = null;
  let lastFire = -Infinity;
  const fires: number[] = [];
  // 출처: #43850 scene — 40 synthetic minutes by default (merges take 30)
  for (let minute = 0; minute <= (opts.minutes ?? 40); minute++) {
    if (w.now < t0 + minute * MIN) w.now = t0 + minute * MIN;
    w.settle();
    const { key } = await evaluatePredicate(pred, probes, { expand, sinceIso: new Date(t0).toISOString() });
    const cooled = w.now - lastFire >= cond.cooldownMin * MIN;
    if (!(cooled && (key !== lastKey || w.now - lastFire >= cond.maxWaitMin! * MIN))) continue;
    lastFire = w.now; lastKey = key; fires.push(w.now - t0);
    const base = w.deps({ desk: true, clock: () => w.now });
    let k = 0;
    await tickLand({ ...base, receipt: (n, h) => { w.now += (opts.cost ?? (() => MEASURE_MS))(k++); return base.receipt(n, h); }, decideBudgetSec: DECIDE_BUDGET_SEC });
    w.dispatch();
  }
  const decisions = readLedger(w.stateRoot).filter(x => x.event === 'decision');
  const landPrs = new Set(decisions.filter(x => x.action === 'land').map(x => x.pr));
  const lastLand = Math.max(...decisions.filter(x => x.action === 'land').map(x => Date.parse(String(x.at))));
  // the done-when window: while follow-up work remains (up to the last PR's land decision)
  const at = [...new Set(decisions.map(x => Date.parse(String(x.at))).filter(x => x <= lastLand))].sort((a, b) => a - b);
  return { w, landPrs, fires, gaps: at.slice(1).map((x, k) => x - at[k]!) };
}

test('179 s ⊕ 143 s re-measures in consecutive ticks (decide 322 s each): real ledger decision rows stay ≤ 300 s apart', async () => {
  // 출처: #43850 review round 2 must-fix — each tick: 1st re-measure 179 s, 2nd 143 s (slowest 12-07 decideSlow row), rest parked
  const { landPrs, gaps } = await triggerScene({ cost: k => (k === 0 ? 179_000 : 143_000), minutes: 60 });
  expect(landPrs.size).toBe(10);
  // 출처: #43850 review round 2 — enough decision instants that the gap check is not vacuous
  expect(gaps.length).toBeGreaterThanOrEqual(9);
  // 출처: #43850 cell LAND-TICK-INFLIGHT-SERIAL-HOLD done-when — gap between ledger decision rows ≤ 5 min
  for (const g of gaps) expect(g).toBeLessThanOrEqual(300_000);
});

test('budget-parked work re-wakes the next tick through the land trigger: consecutive decision rows ≤ 5 min apart', async () => {
  const { landPrs, gaps, fires } = await triggerScene();
  expect(landPrs.size).toBe(10);
  // 출처: #43850 review must-fix — at least two decision instants, so the gap check is not vacuous
  expect(gaps.length).toBeGreaterThan(0);
  // 출처: #43850 cell LAND-TICK-INFLIGHT-SERIAL-HOLD done-when — gap between ledger decision rows ≤ 5 min
  for (const g of gaps) expect(g).toBeLessThanOrEqual(5 * MIN);
  // should-fix: the bell (not max_wait) starts each follow-up tick — ticks 2–4 (each after a tick that parked work) fire < max_wait after the last
  // 출처: #43850 review round 2 should-fix — fire interval below the shipped max_wait_min (10)
  for (let k = 1; k < 4; k++) expect(fires[k]! - fires[k - 1]!).toBeLessThan(10 * MIN);
});

test('control: without the parked bell the next tick waits for max_wait (> 5 min) — the bell is what keeps decisions flowing', async () => {
  const { gaps } = await triggerScene({ dropParkedBell: true });
  // 출처: #43850 review must-fix — the 10-min max_wait alone breaks the 5-min done-when
  expect(Math.max(...gaps)).toBeGreaterThan(5 * MIN);
});
