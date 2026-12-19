// GOAL-SELF-BREACH-SILENCE-AND-RETRY-PROOF — the self-breach door (kit/elan-organ/self-breach-act selfBreachTick) on the SHIPPED lever
// table (graphs/policies/self-breach-levers.yaml) and authority, with TRAIN-MANAGER's shipped order-pin lever over its live ports
// (runtime pins · limits = agent.yaml ⊕ OP phase ledger) — only the open-PR snapshot and the land ledger are stubbed. 12-18 backlog:
//   H  06:27~08:08Z suppressed (flow not judged) → a held row every 15 min (never a silent ledger)
//   R  the order pin refused at pins_active_max 4 → the OP phase moves to ACCEL (6) in the same hour → its inputs changed → pulled again
//   S  the same refusal with the same inputs → still «refused this hour» (no retry storm)
//   U  one lever failing for the same reason (numbers aside) 3× in a row → one `unfit` hypothesis row · the 4th failure writes no second
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { putRuntimePin, readRuntimePins } from '../../../kit/lane-pins/index.js';
import { landOrderPinLever, liveOrderPinPorts, type OrderPinPorts } from '../../../kit/elan-organ/self-levers-train.js';
import { selfBreachLogPath, selfBreachTick, type SelfLever, type SelfRow } from '../../../kit/elan-organ/self-breach-act.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const ACTOR = 'TRAIN-MANAGER';
const T0 = new Date('2026-12-18T08:18:25.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const iso = (min: number) => at(min).toISOString();
const HOG = 'src/land-graph/land-graph.ts';
const breachedFlow = { kpi: 'train_throughput', dir: 'at_least' as const, value: 13, target: 50 };

const rowsOf = (root: string): SelfRow[] => readFileSync(selfBreachLogPath(root, ACTOR), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as SelfRow);
const accel = (root: string, whenMin: number) => {
  const policy = livePhasePolicy();
  const r = decideSet({ phase: 'ACCEL', land: 50, budgets: {}, untilMs: T0.getTime() + 180 * 60_000, by: 'OP', why: 'ACCEL' }, policy, standingTargets(), liveCaps(policy), at(whenMin));
  if (!r.ok) throw new Error(r.error);
  appendRow(root, r.row);
};
/** a universe with 5 live runtime pins and a slot hog (12-18) · the shipped order-pin lever over the live ports */
function universe(ctx: SimWorldScenarioContext, name: string) {
  const root = join(ctx.universeRoot, name); mkdirSync(join(root, 'land-graph'), { recursive: true });
  for (let i = 0; i < 5; i++) putRuntimePin(root, { file: `src/other-${i}.ts`, prs: [100 + i, 200 + i], by: ACTOR, at: iso(-5), until: iso(120) }, T0.getTime() - 5 * 60_000);
  const ledger = [-50, -30, -10].map(m => ({ mode: 'live', at: iso(m), pr: 47333, head: 'h47333', event: 'landing' }));
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), ledger.map(r => JSON.stringify(r)).join('\n') + '\n');
  const ports: OrderPinPorts = { ...liveOrderPinPorts(root), ledger: () => ledger as never, pack: () => new Set<string>(),
    prs: () => [
      { number: 47333, head: 'h47333', base: 'main', draft: false, state: 'OPEN', title: '[OP] hog', files: [HOG] },
      { number: 47321, head: 'h47321', base: 'main', draft: false, state: 'OPEN', title: '[OP] waiting', files: [HOG] },
    ] as never };
  return { root, levers: { 'land-order-pin': landOrderPinLever(ports) } as Record<string, SelfLever> };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SELF-BREACH-SILENCE-AND-RETRY-PROOF',
  title: 'self-breach door: held rows while suppressed · a refused lever retries when its inputs change · repeated same failure = unfit hypothesis',
  async run(ctx) {
    const fails: string[] = [];
    // H — 06:27~08:08Z suppressed behind an upstream red, a tick every 5 min
    const h = universe(ctx, 'held');
    const start = Date.parse('2026-12-18T06:27:00.000Z');
    for (let t = start; t <= Date.parse('2026-12-18T08:08:00.000Z'); t += 5 * 60_000)
      selfBreachTick({ stateRoot: h.root, actor: ACTOR, now: new Date(t), flow: { ...breachedFlow, value: null, held: 'upstream:review' }, levers: h.levers });
    const held = rowsOf(h.root).filter(r => r.result === 'held');
    ctx.recorder.event('self-breach.held', { rows: held.length, first: held[0]?.at ?? null, last: held.at(-1)?.at ?? null });
    if (held.length !== 7 || held[0]?.at !== '2026-12-18T06:27:00.000Z' || held.at(-1)?.at !== '2026-12-18T07:57:00.000Z') fails.push(`H held rows ${held.length} ${held[0]?.at}…${held.at(-1)?.at} ≠ 7 06:27…07:57`);

    // R — refused at the base limit 4, then ACCEL (6) in the same hour → pulled again
    const r = universe(ctx, 'retry');
    const r1 = selfBreachTick({ stateRoot: r.root, actor: ACTOR, now: at(0), flow: breachedFlow, levers: r.levers });
    accel(r.root, 5);
    const r2 = selfBreachTick({ stateRoot: r.root, actor: ACTOR, now: at(10), flow: breachedFlow, levers: r.levers });
    const pin = readRuntimePins(r.root, at(10).getTime()).find(p => p.file === HOG);
    ctx.recorder.event('self-breach.retry', { first: r1.failed, second: { pulled: r2.pulled.map(p => p.lever), skipped: r2.skipped }, pin: pin ?? null });
    if (!r1.failed.some(f => f.lever === 'land-order-pin' && /pins_active_max 4/u.test(f.why))) fails.push(`R first tick should fail at pins_active_max 4: ${JSON.stringify(r1.failed)}`);
    if (!r2.pulled.some(p => p.lever === 'land-order-pin') || !pin) fails.push(`R after ACCEL the order pin should be pulled again: ${JSON.stringify(r2.skipped)}`);

    // S — same inputs → still refused this hour
    const s = universe(ctx, 'same');
    selfBreachTick({ stateRoot: s.root, actor: ACTOR, now: at(0), flow: breachedFlow, levers: s.levers });
    const s2 = selfBreachTick({ stateRoot: s.root, actor: ACTOR, now: at(10), flow: breachedFlow, levers: s.levers });
    ctx.recorder.event('self-breach.same-inputs', { skipped: s2.skipped, pulled: s2.pulled.length });
    if (s2.pulled.length || !s2.skipped.some(x => x.lever === 'land-order-pin' && /refused this hour/u.test(x.why))) fails.push(`S same inputs should stay refused this hour: ${JSON.stringify(s2.skipped)}`);

    // U — the same failure reason 3× in a row (numbers differ) → one unfit row; a 4th failure adds none
    const u = universe(ctx, 'unfit');
    let n = 0;
    const failing: SelfLever = { pull: () => ({ ok: false, why: `no lane to order — slot hogs #${47000 + ++n} · decide-budget victims ${n}` }) };
    const ticks = [0, 61, 122, 183].map(m => selfBreachTick({ stateRoot: u.root, actor: ACTOR, now: at(m), flow: breachedFlow, levers: { 'land-order-pin': failing } }));
    const unfit = rowsOf(u.root).filter(x => x.result === 'unfit');
    ctx.recorder.event('self-breach.unfit', { rows: unfit.map(x => ({ at: x.at, why: x.why })), perTick: ticks.map(t => t.unfit?.length ?? 0) });
    if (unfit.length !== 1 || unfit[0]!.at !== iso(122) || !/failed 3× in a row/u.test(unfit[0]!.why ?? '')) fails.push(`U expected one unfit row at the 3rd failure: ${JSON.stringify(unfit)}`);
    return fails.length ? { ok: false, diff: fails.join(' · ') } : { ok: true };
  },
}];
