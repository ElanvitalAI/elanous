// TRAIN-MANAGER-ACT-BODY — 기차 매니저 몸 (대표 12-17 15:5x «트레인? … 몸을 만들어주세요» · COORD-ACT-BODY-COMMON 위). No shadow mode:
// the shipped self-breach door (selfBreachTick · shipped self-breach-levers.yaml ⊕ coordinator-authority.yaml) pulls the shipped
// TRAIN-MANAGER levers (trainSelfLevers → runtime lane pins of kit/lane-pins · the repair lane's repair-wake.json) on a temp universe.
// Fakes: the open-PR snapshot · the land ledger rows · the flow read · the clock. Literal expectations (OPS-RULES 11).
//   REPLAY     12-17 13–15시 KST: lands 14/h (≥30) · #47333 took the land slot 3× on one head · #47321 #47320 parked «decide budget 180 s
//              spent» 3× each → land-order-pin: src/land-graph/land-graph.ts [#47321 → #47333] · src/kit/x.ts [#47320 → #47333] ·
//              undo file = the runtime pins before ([]) · 20 min later lands 23 → verified
//   NEVER      a held (queue drop hold) · draft · base≠main PR on the hog's files is in no pin · the repair lane never wakes a draft /
//              off-main churn head (only #610)
//   CHURN      no hog: #501 refused merge-conflict on its head → src/kit/y.ts [#501 → #502]
//   PINNED     a file the live runtime pin already orders is not re-pinned · at pins_active_max → order pin fails → repair lane next
//   EDGES      (#47380 r1) m1 a draft slot hog is in no pin · m2 decide-budget victims make their own lane (no hog) · m3 the newest
//              verdict is by time on the CURRENT head (a hold written out of order still holds · an old head's hold does not) · m4 two
//              slot hogs on one file both stay behind the waiting car · m5 an unreadable pack → the order pin fails → the repair lane next
//   NOTHING    no hog · no churn · no repair head → both fail → one Rx row TC → COS → OP with both reasons
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { putRuntimePin, readRuntimePins } from '../../../kit/lane-pins/index.js';
import { liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { selfBreachTick, type FlowRead } from '../../../kit/elan-organ/self-breach-act.js';
import { trainSelfLevers, type OrderPinPorts } from '../../../kit/elan-organ/self-levers-train.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-17T05:30:00.000Z'); // 14:30 KST
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const iso = (min: number) => at(min).toISOString();
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const lands = (v: number): FlowRead => ({ kpi: 'train_throughput', dir: 'at_least', value: v, target: 30 });
type Pr = { number: number; head: string; base: string; draft: boolean; state: 'OPEN'; title: string; files: string[]; labels?: string[] };
const pr = (number: number, files: string[], o: Partial<Pr> = {}): Pr => ({ number, head: `h${number}`, base: 'main', draft: false, state: 'OPEN', title: `[OP] PR ${number}`, files, ...o });

function universe(ctx: SimWorldScenarioContext, name: string, prs: Pr[], ledger: Record<string, unknown>[], o: { limits?: { ttlMin: number; activeMax: number }; pack?: string[] | null } = {}) {
  const root = join(ctx.universeRoot, name); mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), ledger.map(r => JSON.stringify({ mode: 'live', ...r })).join('\n') + '\n');
  const ports: OrderPinPorts = {
    ledger: () => readFileSync(join(root, 'land-graph', 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)),
    prs: () => prs, pack: () => (o.pack === null ? null : new Set(o.pack ?? [])),
    runtimePins: (nowMs) => readRuntimePins(root, nowMs), putPin: (p, nowMs) => { putRuntimePin(root, p, nowMs); },
    limits: () => o.limits ?? { ttlMin: 120, activeMax: 4 },
  };
  const levers = trainSelfLevers(ports, liveLandRepairPorts(root));
  const tick = (min: number, v: number) => selfBreachTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: at(min), flow: lands(v), levers });
  return { root, tick };
}

const HOG_FILES = ['src/land-graph/land-graph.ts', 'src/kit/x.ts'];
function replayLedger(): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const m of [-50, -30, -10]) rows.push({ at: iso(m), pr: 47333, head: 'h47333', event: 'landing' });
  for (const n of [47321, 47320]) for (const m of [-45, -25, -5]) rows.push({ at: iso(m), pr: n, head: `h${n}`, event: 'decision', action: 'wait', why: 'decide budget 180 s spent · re-decide next tick' });
  rows.push({ at: iso(-20), pr: 47290, head: 'h47290', event: 'decision', action: 'hold', cls: 'held', why: 'queue drop' });
  rows.push({ at: iso(-15), pr: 47291, head: 'h47291', event: 'refused', cls: 'merge-conflict' });
  rows.push({ at: iso(-12), pr: 47292, head: 'h47292', event: 'refused', cls: 'stale-base-revert' });
  rows.push({ at: iso(-8), pr: 610, head: 'h610', event: 'refused', cls: 'merge-conflict' });
  return rows;
}

function replay(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'replay', [
    pr(47333, HOG_FILES), pr(47321, ['src/land-graph/land-graph.ts']), pr(47320, ['src/kit/x.ts']),
    pr(47290, ['src/land-graph/land-graph.ts']), pr(47291, ['src/kit/x.ts'], { draft: true }), pr(47292, ['src/land-graph/land-graph.ts'], { base: 'OP/tc-rx-levers' }),
    pr(610, ['docs/z.md']),
  ], replayLedger());
  const t = u.tick(0, 14);
  if (t.pulled[0]?.lever !== 'land-order-pin') return fail('REPLAY: land-order-pin pulled first', t);
  const pins = readRuntimePins(u.root, at(0).getTime()).map(p => `${p.file}:${p.prs.join('>')}:${p.by}`).sort();
  if (pins.join(' | ') !== 'src/kit/x.ts:47320>47333:TRAIN-MANAGER | src/land-graph/land-graph.ts:47321>47333:TRAIN-MANAGER') return fail('REPLAY: waiting PRs ahead of the hog · no held/draft/off-main PR in any pin', pins);
  const undo = JSON.parse(readFileSync(t.pulled[0]!.undo!, 'utf8')) as { snapshot?: { runtimePins?: unknown[] } };
  if (!Array.isArray(undo.snapshot?.runtimePins) || undo.snapshot!.runtimePins!.length !== 0) return fail('REPLAY: undo = the runtime pins before ([])', undo);
  // NEVER via the repair lane: order pin settling → repair lane next — only #610 (eligible churn head) is woken, never draft #47291 / off-main #47292
  const r = u.tick(10, 14);
  if (r.pulled[0]?.lever !== 'land-repair-lane' || !r.skipped.some(s => s.lever === 'land-order-pin' && /^settling/.test(s.why))) return fail('NEVER: order pin settling → repair lane', r);
  const woke = (readRepairWake(u.root)?.prs ?? []).map(w => w.pr).sort((a, b) => a - b);
  if (woke.join(',') !== '610') return fail('NEVER: the repair lane wakes only #610 (draft · base≠main · held left out)', woke);
  const v = u.tick(20, 23);
  if (!v.verified.some(x => x.lever === 'land-order-pin' && x.ok)) return fail('REPLAY: 14 → 23 after 20 min = verified', v);
  return null;
}

function churn(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'churn', [pr(501, ['src/kit/y.ts']), pr(502, ['src/kit/y.ts']), pr(503, ['src/kit/y.ts'], { labels: ['security-held'] })],
    [{ at: iso(-10), pr: 501, head: 'h501', event: 'refused', cls: 'merge-conflict' }]);
  const t = u.tick(0, 9);
  const pins = readRuntimePins(u.root, at(0).getTime()).map(p => `${p.file}:${p.prs.join('>')}`);
  if (t.pulled[0]?.lever !== 'land-order-pin' || pins.join('|') !== 'src/kit/y.ts:501>502') return fail('CHURN: #501 first on y.ts · the security-held #503 left out', { t, pins });
  return null;
}

function pinned(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'pinned', [pr(47333, HOG_FILES), pr(47321, ['src/land-graph/land-graph.ts']), pr(47320, ['src/kit/x.ts'])], replayLedger());
  putRuntimePin(u.root, { file: 'src/kit/x.ts', prs: [47333, 47320], by: 'TRAIN-MANAGER', at: iso(-30), until: iso(90) }, at(-30).getTime());
  u.tick(0, 14);
  const pins = readRuntimePins(u.root, at(0).getTime()).map(p => `${p.file}:${p.prs.join('>')}`).sort();
  if (pins.join('|') !== 'src/kit/x.ts:47333>47320|src/land-graph/land-graph.ts:47321>47333') return fail('PINNED: the live pin of x.ts kept · only land-graph.ts pinned', pins);
  const full = universe(ctx, 'full', [pr(47333, HOG_FILES), pr(47321, ['src/land-graph/land-graph.ts'])], replayLedger(), { limits: { ttlMin: 120, activeMax: 1 } });
  putRuntimePin(full.root, { file: 'src/other.ts', prs: [1, 2], by: 'TRAIN-MANAGER', at: iso(-5), until: iso(90) }, at(-5).getTime());
  const t = full.tick(0, 14);
  if (!t.failed.some(f => f.lever === 'land-order-pin' && /pins_active_max 1/.test(f.why))) return fail('PINNED: at pins_active_max the order pin fails with the reason', t);
  return null;
}

function nothing(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const u = universe(ctx, 'nothing', [pr(700, ['a.ts']), pr(701, ['b.ts'])], [{ at: iso(-10), pr: 700, head: 'h700', event: 'decision', action: 'wait', cls: 'no-receipt' }]);
  const t = u.tick(0, 14);
  const rows = readRx(rxPath(u.root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));
  if (t.pulled.length || !t.escalated || !/land-order-pin: no lane to order/.test(t.escalated.why) || !/land-repair-lane: nothing for the repair lane/.test(t.escalated.why)
    || rows.length !== 1 || rows[0]!.actor !== 'TC' || existsSync(join(u.root, 'land-steward', 'runtime-pins.json'))) return fail('NOTHING: both levers fail → one Rx row to TC with both reasons · no pin written', { t, rows });
  return null;
}

function edges(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const L: Record<string, unknown>[] = [];
  for (const m of [-40, -20]) for (const n of [900, 901, 911]) L.push({ at: iso(m), pr: n, head: `h${n}`, event: 'landing' });          // hogs: draft 900 · 901 · 911
  for (const m of [-35, -15]) L.push({ at: iso(m), pr: 801, head: 'h801', event: 'decision', action: 'wait', why: 'decide budget 180 s spent · re-decide next tick' });
  L.push({ at: iso(-10), pr: 950, head: 'h950', event: 'decision', action: 'hold', cls: 'held', why: 'queue drop' });                      // m3: newest by time …
  L.push({ at: iso(-30), pr: 950, head: 'h950', event: 'decision', action: 'wait', cls: 'no-receipt' });                                   // … though written after
  L.push({ at: iso(-12), pr: 960, head: 'h960', event: 'refused', cls: 'merge-conflict' });                                                 // 960 current head churn
  L.push({ at: iso(-5), pr: 960, head: 'h960-old', event: 'decision', action: 'hold', cls: 'held' });                                       // an OLD head's hold
  const u = universe(ctx, 'edges', [
    pr(900, ['src/h.ts'], { draft: true }), pr(902, ['src/h.ts']),                     // m1: the draft hog never pinned (no lane at all)
    pr(901, ['src/two.ts']), pr(911, ['src/two.ts']), pr(903, ['src/two.ts']),         // m4: both hogs behind #903
    pr(801, ['src/v.ts']), pr(802, ['src/v.ts']),                                      // m2: victim lane
    pr(950, ['src/c.ts']), pr(960, ['src/c.ts']), pr(961, ['src/c.ts']),               // m3: 950 held (newest by time) · 960 eligible
  ], L);
  const t = u.tick(0, 14);
  const pins = readRuntimePins(u.root, at(0).getTime()).map(p => `${p.file}:${p.prs.join('>')}`).sort();
  if (t.pulled[0]?.lever !== 'land-order-pin' || pins.join(' | ') !== 'src/c.ts:960>961 | src/two.ts:903>901>911 | src/v.ts:801>802')
    return fail('EDGES: two hogs behind #903 · victim lane · held #950 left (newest by time) · #960 kept (old-head hold ignored) · draft hog #900 nowhere', { t, pins });
  const np = universe(ctx, 'nopack', [pr(47333, HOG_FILES), pr(47321, ['src/land-graph/land-graph.ts'])], replayLedger(), { pack: null });
  const t2 = np.tick(0, 14);
  if (!t2.failed.some(f => f.lever === 'land-order-pin' && /pack unreadable/.test(f.why)) || readRuntimePins(np.root, at(0).getTime()).length) return fail('EDGES m5: unreadable pack → order pin fails closed (no pin)', t2);
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const s of [replay, churn, pinned, edges, nothing]) { const r = s(ctx); if (r) return r; }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TRAIN-MANAGER-ACT-BODY', title: '기차 매니저 몸 — 착지/h 위반 → 순서 핀(슬롯 독점 뒤로 · decide 예산 피해·충돌 거절 앞으로) → 수리 레인 · 보류·draft·base≠main 되살림 금지 · 12-17 실측 재생', run: scene },
];
