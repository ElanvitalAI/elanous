// ORDER-PIN-PHASE-LIMIT (QW-2 · 12-18 TRAIN-MANAGER 진단 plans/TRAIN-MANAGER-DIAGNOSIS-1218.md) — the order-pin lever's limits = the body's
// agent.yaml policies overlaid by the OP phase ledger in force (train-manager phase.yaml knobs). No shadow mode: the shipped lever
// (landOrderPinLever) ⊕ the shipped limits read (liveOrderPinLimits → phasePolicies over a temp universe ledger). Literal expectations.
//   REPLAY  12-18 05:52 · 08:18Z: ACCEL in force · 5 live runtime pins · a slot hog → the lever used to fail «pins_active_max 4 — nothing
//           more to pin». Now limits = ACCEL { activeMax 6 · ttl 90 } → the lane is pinned (room 1) · until = now + 90 min.
//   NORMAL  no phase row → the base { 4 · 120 } · 5 live pins → «runtime pins at pins_active_max 4» (the base still limits).
//   BROKEN  a torn phase ledger → the live port keeps the base 4 · the lever refuses with it and writes no pin (fail-open · never no limit).
//   (#48000 r1 m1) the lever runs on the SHIPPED liveOrderPinPorts(root) — only the open-PR snapshot and the land ledger are stubbed.
// 세 얼굴: 관측 = self-breach 원장 행(pulled · failed 사유에 한도 수) ⊕ runtime-pins.json / 판단 근거 = agent.yaml policies ⊕ phase.yaml
//   knobs ⊕ 국면 원장 / 수복과 인계 = 핀 TTL(국면 값) ⊕ undo 파일 — 실패 시 다음 지렛대(수리 레인)로.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { putRuntimePin, readRuntimePins } from '../../../kit/lane-pins/index.js';
import { landOrderPinLever, liveOrderPinLimits, liveOrderPinPorts, type OrderPinPorts } from '../../../kit/elan-organ/self-levers-train.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const id = 'ORDER-PIN-PHASE-LIMIT';
const T0 = new Date('2026-12-18T08:18:25.000Z');
const iso = (min: number) => new Date(T0.getTime() + min * 60_000).toISOString();
const HOG = 'src/land-graph/land-graph.ts';

function universe(ctx: SimWorldScenarioContext, name: string, phase: 'ACCEL' | null, o: { tornLedger?: boolean } = {}) {
  const root = join(ctx.universeRoot, name); mkdirSync(join(root, 'land-graph'), { recursive: true });
  if (phase) {
    const policy = livePhasePolicy();
    const r = decideSet({ phase, land: 50, budgets: {}, untilMs: T0.getTime() + 120 * 60_000, by: 'OP', why: 'ACCEL' }, policy, standingTargets(), liveCaps(policy), new Date(T0.getTime() - 10 * 60_000));
    if (!r.ok) throw new Error(r.error);
    appendRow(root, r.row);
  }
  // BROKEN: a torn phase ledger line → the phase read fails → the live port keeps the base (never no limit)
  if (o.tornLedger) { mkdirSync(join(root, 'op-phase'), { recursive: true }); writeFileSync(join(root, 'op-phase', 'ledger.jsonl'), '{"v":1,"type":"desired",TORN\n'); }
  // 5 live runtime pins on other files (12-18 voice «런타임 핀 5/4»)
  for (let i = 0; i < 5; i++) putRuntimePin(root, { file: `src/other-${i}.ts`, prs: [100 + i, 200 + i], by: 'TRAIN-MANAGER', at: iso(-5), until: iso(60) }, T0.getTime() - 5 * 60_000);
  const ledger = [-50, -30, -10].map(m => ({ mode: 'live', at: iso(m), pr: 47333, head: 'h47333', event: 'landing' }));
  // #48000 r1 m1: the SHIPPED live port (liveOrderPinPorts(root)) for runtime pins · pack-free · limits — only the outer boundary (the open-PR
  // snapshot · the land ledger) is stubbed, so reverting the port's limits() to the agent.yaml base turns this scene RED
  const live = liveOrderPinPorts(root);
  const ports: OrderPinPorts = {
    ...live,
    ledger: () => ledger as never, prs: () => [
      { number: 47333, head: 'h47333', base: 'main', draft: false, state: 'OPEN', title: '[OP] hog', files: [HOG] },
      { number: 47321, head: 'h47321', base: 'main', draft: false, state: 'OPEN', title: '[OP] waiting', files: [HOG] },
    ] as never,
    pack: () => new Set<string>(),
  };
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), ledger.map(r => JSON.stringify(r)).join('\n') + '\n');
  return { root, lever: landOrderPinLever(ports) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'order-pin lever limits follow the OP phase in force (12-18 ACCEL 6 vs base 4)',
  async run(ctx) {
    const fails: string[] = [];
    const flow = { kpi: 'train_throughput', dir: 'at_least' as const, value: 13, target: 50 };
    // REPLAY
    const a = universe(ctx, 'replay', 'ACCEL');
    const lim = liveOrderPinLimits(a.root, T0.getTime());
    const r = a.lever.pull({ now: T0, flow, actor: 'TRAIN-MANAGER' });
    const hog = readRuntimePins(a.root, T0.getTime()).find(p => p.file === HOG);
    ctx.recorder.event('order-pin.replay', { lim, r, hog });
    if (lim?.activeMax !== 6 || lim?.ttlMin !== 90) fails.push(`REPLAY limits ${JSON.stringify(lim)} ≠ {90,6}`);
    if (!r.ok) fails.push(`REPLAY pull failed: ${r.why}`);
    if (!hog || hog.prs.join('>') !== '47321>47333' || hog.until !== iso(90)) fails.push(`REPLAY pin ${JSON.stringify(hog)} ≠ 47321>47333 until +90`);
    // NORMAL
    const b = universe(ctx, 'normal', null);
    const limB = liveOrderPinLimits(b.root, T0.getTime());
    const rb = b.lever.pull({ now: T0, flow, actor: 'TRAIN-MANAGER' });
    ctx.recorder.event('order-pin.normal', { limB, rb });
    if (limB?.activeMax !== 4 || limB?.ttlMin !== 120) fails.push(`NORMAL limits ${JSON.stringify(limB)} ≠ {120,4}`);
    if (rb.ok || !/pins_active_max 4/.test(rb.why)) fails.push(`NORMAL expected «pins_active_max 4» refusal: ${rb.why}`);
    // BROKEN
    const c = universe(ctx, 'broken', null, { tornLedger: true });
    const limC = liveOrderPinLimits(c.root, T0.getTime(), () => { throw new Error('phase ledger torn'); });
    const rc = c.lever.pull({ now: T0, flow, actor: 'TRAIN-MANAGER' });
    const hogC = readRuntimePins(c.root, T0.getTime()).find(p => p.file === HOG);
    ctx.recorder.event('order-pin.broken', { limC, rc, hogC });
    if (limC?.activeMax !== 4 || limC?.ttlMin !== 120) fails.push(`BROKEN limits ${JSON.stringify(limC)} ≠ base {120,4}`);
    if (rc.ok || !/pins_active_max 4/.test(rc.why) || hogC) fails.push(`BROKEN live port with a torn ledger: expected the base-4 refusal and no new pin (${rc.why})`);
    return fails.length ? { ok: false, diff: fails.join(' · ') } : { ok: true };
  },
}];
