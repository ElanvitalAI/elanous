// CORE4-COUNCIL-WHOLE-BOARD-PROOF — 대표 12-17 03:1x «COS·수호자 둘 다 전체 판을 읽어야 · 1차원적 판단을 안 하게» · «OP·COS·수호자·TC
// 4개가 큰 역할 — 서브 조율자 문제를 같이 풀어야». Tonight's pregate shape, re-run through the REAL council graph
// (graphs/triggers/pipeline-council.yaml · board → board-gate decision → board-recheck → … → core4 → minutes):
//   S1 the 12-17 02:xx pregate: 59 queued · desk runs 4 · lease door «빈 후보 호스트 없음» ×2 (catalog 0) · spot graph launch on the same
//      ask · stage-slots test cap already 20 / lane room 20 · each gate host's slot cap 2 under a measured room of 6–8.
//      OLD (each organ alone): lease door = refuse · spot = launch · stage-slots = «cap raised, done» — three answers, no bound.
//      NEW: one board · contradictions refused-while-idle ⊕ organs-disagree ⊕ per-host-slot-cap · the decision node routes to a whole
//      re-read · confirmed in both reads · bottleneck = «진짜 병목 = 호스트별 슬롯 상한» (pregate → GUARDIAN) · GATE-DESK refused 2× rises
//      to TC · the flow-short TC share and the supply share are named a conflict · every row and the minutes carry the board id.
//   S2 the same with host@1 ⊕ world registry split on the lane's spot rows → the bottleneck is red «측정 불가» (unmeasured), not a guess.
//   S3 an open Rx whose holder is a loop with no living body (TC tick stale) → rx-owner-no-body → the deputy (liaison-map deputy ?? up).
//   S4 a contradiction seen in the first read only → transient · not a judgement input (no stage hold on the guardian card).
// REAL path: shipped policies (liaison-map · pipeline-council · stage-slots routes as facts · core4-council) · buildTerrain ·
// computePressure · foldBoard · recheckBoard · core4Council · boardCard · cardHoldsStage · the graph runner. Fakes: the world facts
// (synthetic · seeds 1..3 shuffle host order and add healthy hosts). Literal expectations · No shadow mode.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { boardCard, cardHoldsStage, core4Council, foldBoard, recheckBoard, type BoardInputs, type BodyFact, type LaneHostRoom } from '../../../coordination/board.js';
import { loadCore4Policy } from '../../../coordination/board-live.js';
import { computePressure, resolveTarget, type StageFacts } from '../../../coordination/pressure.js';
import { buildTerrain, loadTerrainInputs, ownersOf, REPO } from '../../../coordination/terrain-live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-16T17:50:00Z');
const at = (agoMin: number) => new Date(NOW.getTime() - agoMin * 60_000).toISOString();
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff).slice(0, 4000) });
function mulberry(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffle<T>(xs: readonly T[], rnd: () => number): T[] { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; }

const terrain = buildTerrain(loadTerrainInputs(REPO, null), NOW);
const map = parse(readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8')) as { actors: Record<string, { kind?: string; deputy?: string; up?: string | null }> };
const bodies = (dead: readonly string[] = []): BodyFact[] => Object.entries(map.actors).map(([actor, a]) => ({ actor, kind: a.kind ?? 'unknown',
  alive: a.kind === 'loop' ? !dead.includes(actor) : null, lastTickAt: a.kind === 'loop' ? at(dead.includes(actor) ? 600 : 1) : null, deputy: a.deputy ?? null, up: a.up ?? null }));

/** Synthetic hosts: gate hosts g1..g3 (measured 6–8 · slot cap 2) ⊕ `extra` healthy non-gate hosts (seed noise). */
export function world(seed: number, o: { split?: boolean; deadTc?: boolean; noSecondContradiction?: boolean } = {}): BoardInputs {
  const rnd = mulberry(seed);
  const gate = ['g1', 'g2', 'spot-s1'].map((h, i) => ({ purpose: 'pregate', host: h, measured: 6 + i, slotCap: 2, free: 2 }) satisfies LaneHostRoom);
  const extra = Array.from({ length: seed }, (_, i) => `n${i + 1}`);
  const facts: StageFacts[] = [{ stage: 'ready', ratePerH: 40 }, { stage: 'claim', ratePerH: null, unanswered: 0 }, { stage: 'impl', ratePerH: null, unanswered: 0 },
    { stage: 'pregate', ratePerH: null, unanswered: 59, waitSignal: 'pregate_waiting' }, { stage: 'judge', ratePerH: null, unanswered: 0 }, { stage: 'land', ratePerH: 34 }];
  const pressure = computePressure({ target: resolveTarget(30, 50), order: terrain.stages.map(s => s.id), facts: shuffle(facts, rnd), owners: ownersOf(terrain), dueMin: 60, now: NOW, supplier: 'GUARDIAN' });
  const lanes = shuffle(gate, rnd);
  const host1 = [...lanes.map(g => ({ id: g.host, lifecycle: g.host.startsWith('spot') ? 'spot' : 'owned', health: 'healthy', registryHealth: 'ready', state: 'active', serving: true, roles: ['gate'] })),
    ...extra.map(h => ({ id: h, lifecycle: 'owned', health: 'healthy', registryHealth: 'ready', state: 'active', serving: true, roles: ['hand'] }))];
  const registry = host1.filter(h => !(o.split && h.lifecycle === 'spot')).map(h => ({ id: h.id, state: 'active', health: 'ready', registered: true }));
  return {
    at: NOW.toISOString(), windowMin: 120, supplier: 'GUARDIAN',
    sources: ['terrain', 'pressure', 'stage-slots', 'gate-desk', 'leases', 'spot', 'lane-rooms', 'host@1', 'world-registry', 'council-rx', 'bodies'].map(id => ({ id, ok: true, at: NOW.toISOString(), ref: `sim:${id}` })),
    terrain, pressure,
    stageSlots: [{ stage: 'test', purpose: 'pregate', cap: 20, room: 20, blocked: 'host-room', queue: 59, laneHosts: lanes.map(g => g.host) }],
    desk: [{ lane: 'pregate', queued: 59, running: 4, room: 0, needSlots: 30, action: 'over' }],
    leases: o.noSecondContradiction ? [] : [
      { at: at(40), lane: 'pregate', by: 'GUARDIAN', requestBy: 'GATE-DESK', decision: 'refused', slots: 0, why: '빈 후보 호스트 없음 · 목적별 유료 호스트 1 · 카탈로그·보류 검사 통과 0 · 활성 임대 0' },
      { at: at(5), lane: 'pregate', by: 'GUARDIAN', requestBy: 'GATE-DESK', decision: 'refused', slots: 0, why: '빈 후보 호스트 없음 · 목적별 유료 호스트 1 · 카탈로그·보류 검사 통과 0 · 활성 임대 0' }],
    spot: { decision: { at: at(3), choice: 'launch', why: 'Jev launch 0.82 · desk ask pregate +4', decidedBy: 'jev' }, workers: [{ host: 'spot-s1', state: 'ready' }] },
    laneRooms: lanes, hostLedger: host1, registry,
    rx: o.deadTc ? [{ id: 'rx-tc-1', stage: 'pregate', owner: 'TC', holder: 'TC', due: at(-30), status: 'open', from: 'sim' }] : [],
    bodies: bodies(o.deadTc ? ['TC'] : []),
    kpi: { landsPerHour: 34, greensPerHour: 12 },
  };
}

export function councilReadings(): Record<string, unknown> {
  return {
    doctor: { ok: true, value: { metrics: { ready_to_claim_per_hour: 60, 'target:lands_per_hour': 30, review_tick_health: 0, pregate_waiting: 59, greens_per_hour: 12, 'target:greens_per_hour': 10, lands_per_hour: 34 } } },
    doctor_state: { ok: true, value: { episodes: [] } },
    fed_kpi: { ok: true, value: { aux: { workNext: 50, claims: 30 }, idleWithWorkHands: 0, stalledHolders: [] } },
    job_capacity: { ok: true, value: { last: { lanes: [{ lane: 'pregate', oldestAgeMin: 26 }, { lane: 'test-run', oldestAgeMin: 3 }] } } },
    judge: { ok: true, value: { door: {} } },
    train: { ok: true, rows: [{ at: at(10), event: 'train.done', landed: [1] }] },
    hq_receipts: { ok: true, ageMin: 5 },
  };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadCore4Policy();
  for (const seed of [1, 2, 3]) {
    // ── S1 · the OLD one-dimensional answers, then the board
    const w = world(seed);
    // OLD = the same fold fed ONE organ's piece (what each organ judged from): no contradiction is visible from any single piece —
    // the lease refusal stands unopposed · the spot launch stands · stage-slots alone sees cap 20 = room 20 (nothing bound)
    const none = { leases: null, spot: null, stageSlots: null, laneRooms: null, desk: null } as const;
    const piece = (o: Partial<BoardInputs>) => foldBoard({ ...w, ...none, ...o });
    const oldLease = piece({ leases: w.leases }); const oldSpot = piece({ spot: w.spot }); const oldSlots = piece({ stageSlots: w.stageSlots });
    const supplyKinds = new Set(['refused-while-idle', 'organs-disagree', 'per-host-slot-cap']);
    const old = { lease: oldLease.capacity.refusals.length, spot: oldSpot.capacity.spot?.choice ?? null,
      seen: [oldLease, oldSpot, oldSlots].flatMap(b => b.contradictions.filter(c => supplyKinds.has(c.kind)).map(c => c.kind)),
      bottleneck: [oldLease, oldSpot, oldSlots].map(b => b.bottleneck?.kind ?? null) };
    if (old.lease !== 2 || old.spot !== 'launch' || old.seen.length || old.bottleneck.some(k => k === 'per-host-slot-cap'))
      return fail(`seed ${seed} S1: the OLD single-piece readings must reproduce the night (refuse · launch · no bound seen)`, old);
    const b1 = foldBoard(w);
    const kinds = new Set(b1.contradictions.map(c => c.kind));
    for (const k of ['refused-while-idle', 'organs-disagree', 'per-host-slot-cap'] as const) if (!kinds.has(k)) return fail(`seed ${seed} S1: board must name ${k}`, b1.contradictions);
    if (b1.bottleneck?.kind !== 'per-host-slot-cap' || b1.bottleneck.stage !== 'pregate' || b1.bottleneck.owner !== 'GUARDIAN' || !b1.bottleneck.why.startsWith('진짜 병목 = 호스트별 슬롯 상한'))
      return fail(`seed ${seed} S1: the bottleneck is the per-host slot cap`, b1.bottleneck);
    if (!b1.measurable) return fail(`seed ${seed} S1: consistent ledgers are measurable`, b1.hosts.mismatches);

    // the REAL council graph: board → board-gate (decision: contradiction → recheck) → board-recheck → … → core4 → minutes
    const root = mkdtempSync(join(tmpdir(), 'sim-core4-'));
    try {
      writeFileSync(join(root, 'readings.json'), JSON.stringify(councilReadings()));
      writeFileSync(join(root, 'board-inputs.json'), JSON.stringify([w, world(seed)]));
      const run = await runGraph(resolve(REPO, 'graphs/triggers/pipeline-council.yaml'), {
        input: { vars: { stateRoot: root, readingsFile: join(root, 'readings.json'), boardInputsFile: join(root, 'board-inputs.json') } }, deps: { root }, pinChildUniverse: true, quiet: true,
      } as never) as { status: string };
      if (run.status !== 'done') return fail(`seed ${seed} S1: the council graph must finish`, run);
      const doc = JSON.parse(readFileSync(join(root, 'cos/board/board.json'), 'utf8')) as { id: string; recheck: { confirmed: string[]; transient: string[] } };
      if (!doc.recheck.confirmed.some(k => k.startsWith('per-host-slot-cap:pregate'))) return fail(`seed ${seed} S1: the decision node must route to the whole re-read and confirm`, doc.recheck);
      const minutes = readFileSync(join(root, 'cos/council/minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { board: string; core4: string | null });
      if (minutes.length !== 1 || minutes[0]!.board !== doc.id || !minutes[0]!.core4?.startsWith(doc.id)) return fail(`seed ${seed} S1: minutes cite the board id`, { minutes, id: doc.id });
      const core4 = readFileSync(join(root, 'cos/council/core4.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { organ: string; kind: string; board: string; confirmed: boolean; to: string; why: string });
      if (core4.some(r => r.board !== doc.id)) return fail(`seed ${seed} S1: every core4 row carries the board id`, core4);
      const g = core4.find(r => r.organ === 'GUARDIAN' && r.kind === 'per-host-slot-cap');
      if (!g?.confirmed) return fail(`seed ${seed} S1: GUARDIAN's share = the per-host slot cap, confirmed`, core4);
      const up = core4.find(r => r.organ === 'TC' && r.kind === 'sub-blocked' && r.why.startsWith('GATE-DESK 요청 거절 2회'));
      if (!up) return fail(`seed ${seed} S1: GATE-DESK refused twice rises to TC`, core4);
      const rx = readFileSync(join(root, 'cos/council/rx.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { board?: string });
      if (rx.some(r => r.board !== doc.id)) return fail(`seed ${seed} S1: the Rx row cites the board`, rx);
      ctx.recorder.event(`s1-seed-${seed}`, { board: doc.id, old, bottleneck: b1.bottleneck, core4: core4.length });
    } finally { rmSync(root, { recursive: true, force: true }); }

    const tick = core4Council(b1, policy, recheckBoard(b1, foldBoard(world(seed))).confirmed);
    if (!tick.conflicts.some(c => c.startsWith('pregate:'))) return fail(`seed ${seed} S1: the flow share and the supply share are named a conflict`, tick);
    const card = boardCard(b1, tick, 'GUARDIAN');
    if (cardHoldsStage(card, 'test', NOW.getTime(), policy.cardMaxAgeMin) === null) return fail(`seed ${seed} S1: the guardian card holds the test cap from a cut`, card);

    // ── S2 · ledger split over the lane's spot row → unmeasured red
    const b2 = foldBoard(world(seed, { split: true }));
    if (b2.bottleneck?.kind !== 'unmeasured' || b2.measurable || !b2.bottleneck.why.startsWith('측정 불가 빨강'))
      return fail(`seed ${seed} S2: a ledger split = red «측정 불가», not a capacity guess`, { bottleneck: b2.bottleneck, mismatches: b2.hosts.mismatches });
    if (!b2.hosts.mismatches.some(m => m.host === 'spot-s1')) return fail(`seed ${seed} S2: the split row is named`, b2.hosts.mismatches);

    // ── S3 · Rx holder with no living body → the deputy
    const b3 = foldBoard(world(seed, { deadTc: true }));
    const nb = b3.contradictions.find(c => c.kind === 'rx-owner-no-body');
    const wantDeputy = map.actors.TC?.deputy ?? map.actors.TC?.up;
    if (!nb || nb.owner !== wantDeputy || b3.rx[0]?.deputy !== wantDeputy) return fail(`seed ${seed} S3: owner without a body → deputy ${wantDeputy}`, { nb, rx: b3.rx });
    const t3 = core4Council(b3, policy, recheckBoard(b3, foldBoard(world(seed, { deadTc: true }))).confirmed);
    if (!t3.rows.some(r => r.kind === 'rx-owner-no-body' && r.organ === 'OP' && r.confirmed)) return fail(`seed ${seed} S3: OP's share holds the bodiless owner (조직)`, t3.rows);

    // ── S4 · seen once only → transient · no hold
    const r4 = recheckBoard(b1, foldBoard(world(seed, { noSecondContradiction: true })));
    if (!r4.transient.some(k => k.startsWith('refused-while-idle')) || r4.confirmed.some(k => k.startsWith('refused-while-idle'))) return fail(`seed ${seed} S4: a once-seen refusal is transient`, r4);
    const t4 = core4Council(b1, policy, ['organs-disagree:never']);
    if (t4.rows.some(r => r.kind === 'refused-while-idle' && r.confirmed)) return fail(`seed ${seed} S4: an unconfirmed contradiction is not a judgement input`, t4.rows);
    if (!core4Council(b1, policy, null).recheckRequired) return fail(`seed ${seed} S4: no recheck yet = recheck required`, null);
  }
  ctx.recorder.event('core4-whole-board', { scenes: ['S1 per-host slot cap', 'S2 ledger split → unmeasured', 'S3 bodiless owner → deputy', 'S4 transient'], seeds: 3 });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE4-COUNCIL-WHOLE-BOARD-PROOF',
    title: '핵심 4 카운슬 전체 판 — 12-17 pregate 꼴(카탈로그 0 · 스팟 launch · cap 상향 · 슬롯 상한) → «진짜 병목 = 호스트별 슬롯 상한» · 원장 불일치 = 측정 불가 · 몸 없는 주인 = 대리',
    run: scene,
  },
];
