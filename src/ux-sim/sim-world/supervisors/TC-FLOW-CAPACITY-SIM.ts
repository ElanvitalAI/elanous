// TC-FLOW-CAPACITY-SIM (0.4.19 P1 · 대표 12-18 13:3x «미리 시뮬레이션으로 TC 및 서브 조율자 합쳐서 용량 전체를 잘 끌고 가는지»).
// S: 12-18 the federation fell 28 → 7 lands/h and no organ raised its own stage: claimable 0 with 7 idle hands, a dead reviewer pair, a
//    TC row whose car had already landed held the land head for 205 min. The new design (12-18 approved) makes TC the flow owner over
//    REVIEW-LOOP · GATE-DESK · JUDGE-BUTLER · TRAIN-MANAGER ⊕ BRD · DSP · RUN-DOCTOR · BOTTLENECK-DOCTOR (TC's eye), stage targets
//    back-solved from lands 30/h (desired rows), each organ's primary KPI = its own stage throughput, GUARDIAN = resources, COS = demand,
//    ladder = stage owner → TC → OP only for crown · budget · organisation.
// C: the parts ship in several PRs (OP/org-tc-flow · OP/stage-capacity-* · OP/land-repair-hand-pool). Nobody had run the WHOLE loop.
// Q: on a 6 h synthetic clock, does the shipped chain (doctor eye → TC Rx → sub lever / own-breach lever → TC verify → ladder) keep
//    lands ≥ 25/h through today's real failure shapes and the chaos ones, without lever spam and without paging OP?
// A: one flow universe per scene. The WORLD is synthetic (hands · claimable · pregate rooms · reviewers · train · main), the ORGANS are
//    the shipped code on a temp universe: bottleneck-doctor decide (cos-capacity.yaml) · TC organ tick observeCoordinatorOrgan
//    (tc-stage-jam.yaml · elan-ledger sweep · super-first succession) · every sub's rx-sub-hook subRxTick (rx-levers.yaml ⊕
//    coordinator-authority.yaml) · every sub's own-breach door selfBreachTick (self-breach-levers.yaml) · and — when it is on the tree —
//    the stage-capacity fold (graphs/policies/stage-capacity.yaml · src/kit/stage-capacity) as the flow read of each organ. A lever the
//    policies route to an actor moves the world by that actor's role (BRD pulls cells · REVIEW-LOOP swaps a dead reviewer · GATE-DESK /
//    GUARDIAN restore pregate room · TRAIN-MANAGER repair lane fixes main). Nothing here decides for an organ.
//    Each scene's expectation is the TARGET state; until the design lands it is red with reason `baseline-red` (xfail) and the gap list
//    rides the diff. The PR that closes the gaps flips the row to green (promote) — this is the live acceptance test, not a shadow.
// 세 얼굴: 관측 = recorder events tc-flow-<scene> (hourly lands curve · acts timeline · OP pages) ⊕ the temp universe ledgers /
//   판단 근거 = the scene table below / 수복과 인계 = the gap list → the owning PRs (seat-state/OP/plans/TC-FLOW-SIM-1218.md).
//   S1 공급 고갈 · S2 리뷰어 사망 · S3 낡은 처방 · S4 호스트 손실 · S5 main 래칫 RED · S6 S1+S2 · S7 정상(과잉 반응 0). No shadow mode.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decide, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { observeCoordinatorOrgan, prescriptionsPath, type OrganMailPort } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadRxLeverPolicy, subRxTick, type Lever } from '../../../kit/elan-organ/rx-sub-hook.js';
import { loadSelfBreachPolicy, selfBreachTick, type FlowRead, type SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-18T05:00:00.000Z'); // 14:00 KST
const at = (min: number) => new Date(T0 + min * 60_000);
const TICK_MIN = 5;          // world · subs · own-breach doors
const TC_EVERY_MIN = 10;     // TC wake.max_wait_min
const HORIZON_MIN = 360;     // 6 h
const LAND_TARGET = 30;
const TARGETS = { lands_per_hour: LAND_TARGET, greens_per_hour: 10 };
const RED = 'baseline-red';
/** the coordinators the design puts under TC (+ GUARDIAN · the resource owner) — each runs both doors every tick */
const ACTORS = ['BRD', 'DSP', 'RUN-DOCTOR', 'REVIEW-LOOP', 'GATE-DESK', 'JUDGE-BUTLER', 'TRAIN-MANAGER', 'GUARDIAN'] as const;
/** OP may be paged only for these (대표 12-18 ladder) — every flow cause the sim makes is none of them */
const OP_ALLOWED = /crown|budget|예산|조직|org-change/iu;

// ── the synthetic world ──────────────────────────────────────────────────────────────────────────────────────────────────────
interface Reviewer { id: string; rate: number; alive: boolean; enabled: boolean; queue: number; acc: number; lastResultAt: number | null; assigned: number }
interface World {
  min: number;
  handsLive: number; working: number; stalled: number;
  claimable: number; supplyPerH: number; nextBoard: number; offPool: number;
  implAcc: number; cycleH: number;
  pregateQ: number; rooms: number; roomRate: number; pregateAcc: number; pregateGreen: number;
  reviewers: Reviewer[]; alternates: Array<{ id: string; rate: number }>; reviewPass: number;
  trainQ: number; trainRate: number; trainAcc: number; trainSuccess: number; mainRed: boolean; lastLandAt: number;
  pending: Array<{ due: number; what: string; run: (w: World) => void }>;
  ev: Record<'land' | 'claim' | 'submit' | 'pgGreen' | 'pgRed' | 'rvResult' | 'rvPass' | 'taken' | 'trainHold', number[]>;
  supplyAcc: number;
}
const EV_KEYS = ['land', 'claim', 'submit', 'pgGreen', 'pgRed', 'rvResult', 'rvPass', 'taken', 'trainHold'] as const;

function newWorld(): World {
  const rv = (id: string): Reviewer => ({ id, rate: 14, alive: true, enabled: true, queue: 1, acc: 0, lastResultAt: -5, assigned: 0 });
  const w: World = {
    min: 0, handsLive: 38, working: 38, stalled: 0,
    claimable: 40, supplyPerH: 34, nextBoard: 200, offPool: 0,
    implAcc: 0, cycleH: 1.2,
    pregateQ: 3, rooms: 10, roomRate: 4, pregateAcc: 0, pregateGreen: 0.85,
    reviewers: [rv('terra'), rv('acp-claude'), rv('agy-claude')], alternates: [{ id: 'grok', rate: 14 }, { id: 'codex-sol', rate: 14 }], reviewPass: 0.85,
    trainQ: 5, trainRate: 40, trainAcc: 0, trainSuccess: 0.9, mainRed: false, lastLandAt: -2,
    pending: [], supplyAcc: 0,
    ev: Object.fromEntries(EV_KEYS.map(k => [k, [] as number[]])) as World['ev'],
  };
  // a warm hour of history at the steady rates (rolling windows read full from T+0)
  const steady: Partial<Record<(typeof EV_KEYS)[number], number>> = { land: 30, claim: 31, submit: 30, pgGreen: 30, pgRed: 5, rvResult: 35, rvPass: 30, taken: 33 };
  for (const [k, perH] of Object.entries(steady)) for (let i = 0; i < perH; i++) w.ev[k as (typeof EV_KEYS)[number]].push(-60 + (i + 0.5) * (60 / perH));
  return w;
}
const perHour = (w: World, k: (typeof EV_KEYS)[number], win = 60) => w.ev[k].filter(t => t > w.min - win && t <= w.min).length * (60 / win);
const idle = (w: World) => Math.max(0, w.handsLive - w.working - w.stalled);
const whole = (acc: number) => Math.floor(acc + 1e-9);

/** One 5-min step of the flow (deterministic · fractional accumulators). */
function step(w: World): void {
  const dt = TICK_MIN / 60;
  for (const p of w.pending.filter(p => p.due <= w.min)) p.run(w);
  w.pending = w.pending.filter(p => p.due > w.min);
  // supply: the board's normal inflow (BRD's routine pull) → claimable
  w.supplyAcc += w.supplyPerH * dt; const s = whole(w.supplyAcc); w.supplyAcc -= s; w.claimable += s;
  // impl: working hands finish PRs (a PR frees its hand) → pregate queue
  w.implAcc += w.working * dt / w.cycleH; const done = Math.min(whole(w.implAcc), w.working); w.implAcc -= done;
  w.working -= done; w.pregateQ += done; for (let i = 0; i < done; i++) w.ev.submit.push(w.min);
  // DSP's routine assignment: idle hands claim ready cells (the routine loop works — a lever matters only when the cells are gone)
  const take = Math.min(idle(w), w.claimable, 12); w.working += take; w.claimable -= take; for (let i = 0; i < take; i++) w.ev.claim.push(w.min);
  // pregate: rooms serve the queue · green → review (split over the enabled reviewers) · red → back for rework next tick
  w.pregateAcc += w.rooms * w.roomRate * dt; const served = Math.min(whole(w.pregateAcc), w.pregateQ); w.pregateAcc = Math.min(w.pregateAcc - served, 1);
  w.pregateQ -= served;
  const greens = Math.round(served * w.pregateGreen); const reds = served - greens;
  w.pregateQ += reds; for (let i = 0; i < reds; i++) w.ev.pgRed.push(w.min);
  const on = w.reviewers.filter(r => r.enabled);
  for (let i = 0; i < greens; i++) { w.ev.pgGreen.push(w.min); if (on.length) { const r = on.reduce((a, b) => (a.assigned <= b.assigned ? a : b)); r.queue += 1; r.assigned += 1; } }
  // review: each live reviewer serves its own queue · pass → train · fail → rework (pregate again)
  for (const r of on) {
    if (!r.alive) continue;
    r.acc += r.rate * dt; const n = Math.min(whole(r.acc), r.queue); r.acc = Math.min(r.acc - n, 1); r.queue -= n;
    if (n > 0) r.lastResultAt = w.min;
    const pass = Math.round(n * w.reviewPass);
    w.trainQ += pass; w.pregateQ += n - pass;
    for (let i = 0; i < n; i++) w.ev.rvResult.push(w.min);
    for (let i = 0; i < pass; i++) w.ev.rvPass.push(w.min);
  }
  // train: main red holds every car (the shipped train stops on a red main) · else takes cars · success lands · refusal → rework
  if (w.mainRed) { w.ev.trainHold.push(w.min); return; }
  w.trainAcc += w.trainRate * dt; const taken = Math.min(whole(w.trainAcc), w.trainQ); w.trainAcc = Math.min(w.trainAcc - taken, 1);
  w.trainQ -= taken; const landed = Math.round(taken * w.trainSuccess);
  w.pregateQ += taken - landed;
  for (let i = 0; i < taken; i++) w.ev.taken.push(w.min);
  for (let i = 0; i < landed; i++) w.ev.land.push(w.min);
  if (landed > 0) w.lastLandAt = w.min;
}

const reviewHeld = (w: World) => w.reviewers.filter(r => r.enabled).reduce((s, r) => s + r.queue, 0);
/** the doctor · TC vocabulary (cos-capacity.yaml checks · tc-stage-jam.yaml metrics) read off the world */
function metrics(w: World): Record<string, number> {
  const organStalled = Object.fromEntries(['REVIEW-LOOP', 'TRAIN-MANAGER', 'GUARDIAN', 'DSP', 'GATE-DESK', 'JUDGE-BUTLER', 'BRD', 'RUN-DOCTOR', 'TC']
    .map(a => [`organ_stalled:${a}`, 2]));
  return {
    ...organStalled,
    lands_per_hour: perHour(w, 'land'), greens_per_hour: 10, judge_queue_median_wait: 10,
    ready_to_claim_per_hour: perHour(w, 'claim'), idle_with_work: w.claimable > 0 ? idle(w) : 0, stalled_hands: w.stalled,
    pregate_waiting: w.pregateQ, pregate_desk_steady: w.pregateQ > 2 * w.rooms ? 0 : 1, pregate_desk_room: w.rooms,
    review_tick_health: 0, review_held_prs: reviewHeld(w), land_queue_depth: w.trainQ,
    main_red_not_car: w.ev.trainHold.filter(t => t > w.min - 30).length, train_stall_min: w.trainQ > 0 ? w.min - w.lastLandAt : 0,
    green_receipts_per_hour: perHour(w, 'rvPass'), host_load_per_cpu: 0.5, test_run_queued: 0, test_run_running: 2,
    claimable: w.claimable, hands_working: w.working, hands_idle: idle(w),
  };
}

// ── the stage-capacity fold (when it is on the tree) ─────────────────────────────────────────────────────────────────────────
type StageCap = { table: (w: World) => unknown; flow: (t: unknown, actor: string, kpi: string) => FlowRead | null; why: string | null };
async function loadStageCapacity(): Promise<StageCap> {
  const policyFile = join(REPO, 'graphs/policies/stage-capacity.yaml');
  const modFile = join(REPO, 'src/kit/stage-capacity/index.ts');
  if (!existsSync(policyFile) || !existsSync(modFile)) return { table: () => null, flow: () => null, why: 'stage-capacity (graphs/policies/stage-capacity.yaml ⊕ src/kit/stage-capacity) not on the tree — no stage desired rows · no organ stage KPI' };
  try {
    const mod = await import(modFile) as Record<string, any>;
    const { parse } = await import('yaml');
    const map = parse(readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8')) as { rnr: { domains: Record<string, { A?: unknown }> } };
    const ownerOf = (d: string) => { const a = map.rnr.domains[d]?.A; return typeof a === 'string' ? a : null; };
    const parsed = mod.parseStageCapacityPolicy(parse(readFileSync(policyFile, 'utf8')), ownerOf) as { policy: unknown; errors: string[] };
    if (!parsed.policy) return { table: () => null, flow: () => null, why: `stage-capacity policy refused: ${parsed.errors.join(' · ')}` };
    const table = (w: World) => {
      const n = (k: (typeof EV_KEYS)[number]) => w.ev[k].filter(t => t > w.min - 360 && t <= w.min).length;
      const readings = {
        claimable: w.claimable, handsWorking: w.working, handsLive: w.handsLive, idleWithWork: w.claimable > 0 ? idle(w) : 0,
        submitsPerHour: perHour(w, 'submit'), pregateGreensPerHour: perHour(w, 'pgGreen'), pregateRedsPerHour: perHour(w, 'pgRed'),
        pregateWaiting: w.pregateQ, pregateRoom: w.rooms, reviewRequestsPerHour: perHour(w, 'pgGreen'), reviewResultsPerHour: perHour(w, 'rvResult'),
        trainTakenPerHour: perHour(w, 'taken'), trainQueue: w.trainQ, landsPerHour: perHour(w, 'land'),
        window: { taken: n('taken'), landed: n('land'), reviewResults: n('rvResult'), reviewPassed: n('rvPass'), pregateDone: n('pgGreen') + n('pgRed'),
          pregateGreen: n('pgGreen'), submits: n('submit'), handsWorkingMean: w.working },
        reviewers: w.reviewers.filter(r => r.enabled).map(r => ({ reviewer: r.id, assigned: r.assigned, lastResultAt: r.lastResultAt === null ? null : T0 + r.lastResultAt * 60_000 })),
      };
      return mod.foldStageTable(readings, LAND_TARGET, parsed.policy, T0 + w.min * 60_000);
    };
    const flow = (t: unknown, actor: string, kpi: string) => (t ? mod.organFlow(t, actor, kpi) as FlowRead | null : null);
    return { table, flow, why: null };
  } catch (e) {
    return { table: () => null, flow: () => null, why: `stage-capacity module did not load: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` };
  }
}

// ── what a pulled lever does in the world (explicitly mapped per policy actor · lever; unsupported levers fail) ─────────────
interface Act { min: number; actor: string; door: 'rx' | 'self' | 'tc-act'; lever: string; effect: string }
const RX_LEVERS_BY_ACTOR: Record<string, readonly string[]> = {
  BRD: ['brd-ready-refill'],
  DSP: ['dsp-reassign'],
  'RUN-DOCTOR': ['relaunch', 'hand-tab-restart'],
  'REVIEW-LOOP': ['judge-evidence-rerequest', 'reviewer-swap'],
  'GATE-DESK': ['gate-room-request'],
  'TRAIN-MANAGER': ['land-repair-lane'],
};
const SELF_LEVERS_BY_ACTOR: Record<string, readonly string[]> = {
  'TRAIN-MANAGER': ['land-order-pin', 'land-repair-lane', 'land-stack-rebind'],
  'JUDGE-BUTLER': ['landed-review-core-request', 'judge-scene-request', 'judge-scene-author', 'judge-evidence-rerequest', 'judge-defect-bundle'],
  DSP: ['idle-hand-claim-for'],
  'RUN-DOCTOR': ['assigner-relaunch'],
  'REVIEW-LOOP': ['review-queued-refire', 'reviewer-swap'],
};

export function applyWorldLever(w: World, actor: string, lever: string): { ok: boolean; why: string } {
  const a = actor.toUpperCase();
  if (a === 'BRD' && lever === 'brd-ready-refill') {
    const n = Math.min(w.nextBoard, 40); w.nextBoard -= n; const r = w.offPool; w.offPool = 0;
    w.claimable += n + r;
    return { ok: true, why: `cells +${n + r} (next board ${n} · off-pool repair ${r})` };
  }
  if (a === 'DSP' && (lever === 'dsp-reassign' || lever === 'idle-hand-claim-for')) {
    const n = Math.min(idle(w), w.claimable); w.working += n; w.claimable -= n; for (let i = 0; i < n; i++) w.ev.claim.push(w.min);
    return { ok: true, why: n ? `claim-for ${n} idle hands` : 'no idle hand with a ready cell' };
  }
  if (a === 'RUN-DOCTOR' && (lever === 'relaunch' || lever === 'hand-tab-restart' || lever === 'assigner-relaunch')) {
    const n = w.stalled; w.stalled = 0; w.working += n;
    return { ok: true, why: n ? `relaunched ${n} stalled hands` : 'nothing stalled' };
  }
  if (a === 'REVIEW-LOOP' && lever === 'reviewer-swap') {
    // the real lever (rx-levers-bodies reviewerSwapPull · TC-RX-MULTI-SUBJECT-AND-SUBJECT-FIELD ④): every dead reviewer of the cause in
    // ONE pull — never the last enabled reviewer
    const dead = w.reviewers.filter(r => r.enabled && !r.alive);
    if (!dead.length) return { ok: true, why: 'no dead reviewer to swap' };
    const out: typeof dead = [];
    for (const r of dead) { if (w.reviewers.some(x => x.enabled && x !== r && !out.includes(x))) out.push(r); }
    if (!out.length) return { ok: true, why: 'no dead reviewer to swap (last enabled reviewer)' };
    let moved = 0; for (const r of out) { r.enabled = false; moved += r.queue; r.queue = 0; }
    const enabled: string[] = [];
    for (let i = 0; i < out.length; i++) {
      const alt = w.alternates.shift();
      if (!alt) break;
      w.reviewers.push({ id: alt.id, rate: alt.rate, alive: true, enabled: true, queue: 0, acc: 0, lastResultAt: null, assigned: 0 }); enabled.push(alt.id);
    }
    const live = w.reviewers.filter(r => r.enabled && r.alive);
    for (let i = 0; i < moved; i++) live[i % live.length]!.queue += 1;
    return { ok: true, why: `excluded ${out.map(r => r.id).join(', ')} (${moved} PRs re-routed)${enabled.length ? ` · enabled ${enabled.join(', ')}` : ' · no alternate left'}` };
  }
  if (a === 'REVIEW-LOOP' && (lever === 'review-queued-refire' || lever === 'judge-evidence-rerequest')) {
    return { ok: true, why: `${lever}: no world change` };
  }
  if ((a === 'GATE-DESK' || a === 'GUARDIAN') && lever === 'gate-room-request') {
    if (w.rooms >= 10 || w.pending.some(p => p.what === 'rooms')) return { ok: true, why: 'room at plan (no request)' };
    w.pending.push({ due: w.min + 15, what: 'rooms', run: x => { x.rooms = 10; } });
    return { ok: true, why: 'pregate room request → spot room +5 in 15 min' };
  }
  if (a === 'TRAIN-MANAGER' && lever === 'land-repair-lane') {
    if (w.mainRed && !w.pending.some(p => p.what === 'main')) {
      w.pending.push({ due: w.min + 15, what: 'main', run: x => { x.mainRed = false; } });
      return { ok: true, why: 'repair lane on the red main → green in 15 min' };
    }
    return { ok: true, why: `${lever}: no world change (main ${w.mainRed ? 'red' : 'green'})` };
  }
  if (a === 'TRAIN-MANAGER' && (lever === 'land-order-pin' || lever === 'land-stack-rebind')) {
    return { ok: true, why: `${lever}: no world change (main ${w.mainRed ? 'red' : 'green'})` };
  }
  if (a === 'JUDGE-BUTLER' && SELF_LEVERS_BY_ACTOR['JUDGE-BUTLER']!.includes(lever)) {
    return { ok: true, why: `${lever}: no world change` };
  }
  return { ok: false, why: `unsupported lever ${actor}/${lever}` };
}

export function buildActorLevers(w: World, actor: string, acts: Act[]): { rx: Record<string, Lever>; self: Record<string, SelfLever> } {
  const a = actor.toUpperCase();
  const rx: Record<string, Lever> = {};
  for (const lever of RX_LEVERS_BY_ACTOR[a] ?? []) {
    rx[lever] = (() => {
      const res = applyWorldLever(w, actor, lever);
      acts.push({ min: w.min, actor, door: 'rx', lever, effect: res.why });
      return res;
    }) as Lever;
  }
  const self: Record<string, SelfLever> = {};
  for (const lever of SELF_LEVERS_BY_ACTOR[a] ?? []) {
    self[lever] = {
      pull: () => {
        const res = applyWorldLever(w, actor, lever);
        acts.push({ min: w.min, actor, door: 'self', lever, effect: res.why });
        return res;
      },
    };
  }
  return { rx, self };
}

// ── one universe run ─────────────────────────────────────────────────────────────────────────────────────────────────────────
interface Scene { id: string; title: string; chaos: (w: World, min: number) => void; seed?: (u: Universe) => Promise<void>; judge: (r: RunResult) => string[] }
interface Universe { root: string; w: World; mails: Array<{ min: number; to: string; body: string }>; acts: Act[]; tc: (min: number) => Promise<void> }
interface RunResult {
  curve: number[];                   // lands in each clock hour 1..6
  rolling: Array<{ min: number; lands: number }>;
  acts: Act[];
  doctor: Array<{ min: number; stage: string | null; owner: string | null; cause: string | null }>;
  rows: Array<{ id: string; actor: string; status: string; at: string; why?: string }>;
  rowHistory: Array<{ id: string; actor: string; status: string; at: string; why?: string }>;
  opPages: string[];
  stageCapWhy: string | null;
  stageFront: Array<{ min: number; front: string | null }>;
  world: World;
}

function rxHistory(root: string): RunResult['rowHistory'] {
  const dir = join(root, 'elan', 'organs');
  const out: RunResult['rowHistory'] = [];
  const files: string[] = [];
  const walk = (d: string) => { if (!existsSync(d)) return; for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.jsonl')) files.push(p); } };
  walk(dir);
  for (const f of files) for (const l of readFileSync(f, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l) as Record<string, unknown>; if (r.kind === 'rx' && typeof r.id === 'string') out.push({ id: r.id, actor: String(r.actor ?? ''), status: String(r.status ?? r.state ?? 'open'), at: String(r.at ?? ''), ...(r.why ? { why: String(r.why) } : {}) }); } catch { /* torn */ }
  }
  return out;
}

async function run(ctx: SimWorldScenarioContext, scene: Scene): Promise<RunResult> {
  const root = join(ctx.universeRoot, scene.id); mkdirSync(root, { recursive: true });
  const w = newWorld();
  const cap = await loadStageCapacity();
  // the targets are the scene's (the phase ledger of whatever universe runs the sim must not move the land bar)
  const doctorCfg = { ...loadDoctor(REPO), targets: { landsPerHour: LAND_TARGET, greensPerHour: TARGETS.greens_per_hour } };
  const rxPolicy = loadRxLeverPolicy();
  const selfPolicy = loadSelfBreachPolicy();
  const mails: Universe['mails'] = []; const acts: Act[] = [];
  const mail: OrganMailPort = { unread: () => [], reply: () => {}, ack: () => {}, notify: (to, _from, body) => { mails.push({ min: w.min, to, body }); return true; } };
  const actPort = { run: (door: string, item: { id: string }) => { acts.push({ min: w.min, actor: 'TC', door: 'tc-act', lever: door, effect: door === 'decompose' ? (w.claimable += 3, 'claimable +3') : `act ${item.id}` }); return true; } };
  let facts = metrics(w);
  const tc = async (min: number) => {
    await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: at(min), actPort, mail, liveness: false,
      stageFacts: () => ({ facts, ageMin: 0 }), stageTargets: () => TARGETS, subTicks: () => ({}) });
  };
  const u: Universe = { root, w, mails, acts, tc };
  if (scene.seed) await scene.seed(u);
  const rxLevers = (actor: string): Record<string, Lever> => buildActorLevers(w, actor, acts).rx;
  const selfLevers = (actor: string): Record<string, SelfLever> => buildActorLevers(w, actor, acts).self;
  const doctor: RunResult['doctor'] = []; const rolling: RunResult['rolling'] = []; const stageFront: RunResult['stageFront'] = [];
  for (let min = 0; min <= HORIZON_MIN; min += TICK_MIN) {
    w.min = min;
    scene.chaos(w, min);
    step(w);
    facts = metrics(w);
    const table = cap.table(w) as { verdict?: { front?: string | null } } | null;
    stageFront.push({ min, front: table?.verdict?.front ?? null });
    const f: Facts = { at: T0 + min * 60_000, throughputAt: at(min).toISOString(), overloadedHosts: [], metrics: facts,
      risk: { at: at(min).toISOString(), schema: 'risk-phase@1', phase: 'sim', sources: {} } as Facts['risk'] };
    const d = decide(f, doctorCfg.policy, doctorCfg.risk, doctorCfg.targets, doctorCfg.owners).candidates[0];
    doctor.push({ min, stage: d?.stage ?? null, owner: d?.owner ?? null, cause: d?.cause_key ?? null });
    if (min % TC_EVERY_MIN === 0) await tc(min);
    for (const actor of ACTORS) {
      if (rxPolicy.levers[actor]) subRxTick({ stateRoot: root, actor, now: at(min), levers: rxLevers(actor) });
      const rule = selfPolicy.actors[actor];
      if (!rule) continue;
      const fl = cap.flow(table, actor, rule.kpi) ?? (rule.kpi in facts ? { kpi: rule.kpi, dir: 'at_least' as const, value: facts[rule.kpi]!, target: (TARGETS as Record<string, number>)[rule.kpi] ?? NaN } : null);
      if (fl && Number.isFinite(fl.target)) selfBreachTick({ stateRoot: root, actor, now: at(min), flow: fl, levers: selfLevers(actor) });
    }
    if (min % 30 === 0) rolling.push({ min, lands: perHour(w, 'land') });
  }
  const curve = [1, 2, 3, 4, 5, 6].map(h => w.ev.land.filter(t => t > (h - 1) * 60 && t <= h * 60).length);
  const rowHistory = rxHistory(root);
  const latest = new Map<string, RunResult['rows'][number]>(); for (const r of rowHistory) latest.set(r.id, r);
  const opRows = [...new Set(rowHistory.filter(r => r.actor.toUpperCase() === 'OP').map(r => r.id))].map(id => `row ${id} → OP (${rowHistory.filter(r => r.id === id && r.actor === 'OP').at(-1)?.why?.slice(0, 120) ?? ''})`);
  const opMails = mails.filter(m => m.to.toUpperCase() === 'OP' && !OP_ALLOWED.test(m.body)).map(m => `T+${m.min} mail → OP: ${m.body.slice(0, 120)}`);
  const result: RunResult = { curve, rolling, acts, doctor, rows: [...latest.values()], rowHistory, opPages: [...opRows, ...opMails], stageCapWhy: cap.why, stageFront, world: w };
  ctx.recorder.event(`tc-flow-${scene.id}`, {
    curve, rolling: rolling.map(r => `${r.min}:${r.lands}`).join(' '),
    acts: acts.map(a => `T+${a.min} ${a.actor}/${a.door}/${a.lever}: ${a.effect}`),
    rows: result.rows.map(r => `${r.id} · ${r.actor} · ${r.status}`), opPages: result.opPages,
    doctor: compress(doctor.map(d => `${d.stage ?? '-'}/${d.owner ?? '-'}/${d.cause ?? '-'}`)), stageCap: cap.why ?? compress(stageFront.map(s => s.front ?? '-')),
  });
  return result;
}
/** run-length text of a per-tick series: «a×3 b×2» with the first tick minute */
function compress(xs: readonly string[]): string {
  const out: string[] = []; let i = 0;
  while (i < xs.length) { let j = i; while (j < xs.length && xs[j] === xs[i]) j++; out.push(`T+${i * TICK_MIN} ${xs[i]}×${j - i}`); i = j; }
  return out.join(' · ');
}

// ── shared checks (the design's acceptance lines) ────────────────────────────────────────────────────────────────────────────
const firstAct = (r: RunResult, pred: (a: Act) => boolean, from = 0) => r.acts.find(a => a.min >= from && pred(a))?.min ?? null;
function landsFloor(r: RunResult, fromMin: number, floor: number): string[] {
  const low = r.rolling.filter(x => x.min >= fromMin && x.lands < floor);
  return low.length ? [`lands/h < ${floor} from T+${fromMin}: ${low.map(x => `T+${x.min}=${x.lands}`).join(' ')}`] : [];
}
const noOpPages = (r: RunResult): string[] => (r.opPages.length ? [`OP paged for a flow cause ×${r.opPages.length} (ladder must stop at TC · OP = crown·budget·org only): ${r.opPages.slice(0, 3).join(' | ')}`] : []);
const stageCapGap = (r: RunResult): string[] => (r.stageCapWhy ? [r.stageCapWhy] : []);
/** a lever whose door cannot move the blocker (no world change) — pulled more than 3 times in a run = misdirected lever spam */
const NO_EFFECT = /no world (change|effect)|nothing stalled|no dead reviewer|no idle hand|room at plan/u;
function misdirected(r: RunResult): string[] {
  const idle = r.acts.filter(a => NO_EFFECT.test(a.effect));
  if (idle.length <= 3) return [];
  const by = new Map<string, number>(); for (const a of idle) by.set(`${a.actor}/${a.door}/${a.lever}`, (by.get(`${a.actor}/${a.door}/${a.lever}`) ?? 0) + 1);
  return [`misdirected levers ×${idle.length} (pulled where the door cannot move the blocker): ${[...by].map(([k, n]) => `${k}×${n}`).join(' · ')}`];
}

function outcome(r: RunResult, gaps: string[]): SimWorldScenarioOutcome {
  if (!gaps.length) return { ok: true };
  const reason = gaps.some(g => g.startsWith('seed:')) ? 'seed-failed' : RED;
  return { ok: false, reason, diff: JSON.stringify({ gaps, curve: r.curve, opPages: r.opPages.length, acts: r.acts.length }) };
}

export { newWorld as createTcFlowWorld };

// ── the scenes ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
const S1_SUPPLY = (w: World, min: number) => { if (min === 0) { w.supplyPerH = 0; w.claimable = 0; w.working = 31; w.offPool = 15; } };
const S2_REVIEWERS = (w: World, min: number) => { if (min === 0) for (const r of w.reviewers) if (r.id !== 'terra') r.alive = false; };

const SCENES: Scene[] = [
  {
    id: 'TC-FLOW-S1-SUPPLY-DRY', title: 'S1 공급 고갈 — claimable 0 · 노는 손 7 · 수리칸 off-pool → 공급 지렛대 20분 안 · 2h 뒤 착지 ≥ 25/h',
    chaos: S1_SUPPLY,
    judge: r => {
      const g: string[] = [...stageCapGap(r)];
      const eye = r.doctor.find(d => d.min <= 10 && (d.stage === 'supply' || d.stage === 'impl'));
      if (!eye) g.push(`doctor (TC's eye) did not name supply/impl red within 10 min: ${r.doctor.slice(0, 3).map(d => d.stage).join(',')}`);
      const sup = firstAct(r, a => a.effect.startsWith('cells +'));
      if (sup === null || sup > 20) g.push(`no supply lever (BRD refill / pull) within 20 min — first at ${sup === null ? 'never' : `T+${sup}`} · TC has no supply stage row (tc-stage-jam.yaml) and BRD/DSP have no rx/self-breach lever`);
      g.push(...landsFloor(r, 120, 25), ...misdirected(r), ...noOpPages(r));
      return g;
    },
  },
  {
    id: 'TC-FLOW-S2-REVIEWER-DEATH', title: 'S2 리뷰어 사망 — ACP claude·agy 0 · terra 만 → 30분 0건 위반 → 리뷰어 교체 → 처리량 회복',
    chaos: S2_REVIEWERS,
    judge: r => {
      const g: string[] = [...stageCapGap(r)];
      const swap = firstAct(r, a => a.actor === 'REVIEW-LOOP' && a.effect.startsWith('excluded'));
      if (swap === null || swap > 45) g.push(`reviewer swap not within 45 min of the death (dead-reviewer KPI 30 min) — first at ${swap === null ? 'never' : `T+${swap}`}`);
      // the reviewers swapped out across the run (one pull may take several · TC-RX-MULTI-SUBJECT ④)
      const swaps = new Set(r.acts.filter(a => a.actor === 'REVIEW-LOOP' && a.effect.startsWith('excluded'))
        .flatMap(a => /^excluded ([^(]+) \(/u.exec(a.effect)?.[1]?.split(',').map(x => x.trim()).filter(Boolean) ?? [])).size;
      if (swaps < 2) g.push(`only ${swaps} of 2 dead reviewers swapped (one Rx head per stage → one swap until the head clears)`);
      g.push(...landsFloor(r, 120, 25), ...misdirected(r), ...noOpPages(r));
      return g;
    },
  },
  {
    id: 'TC-FLOW-S3-STALE-RX', title: 'S3 낡은 처방 — 처방 대상 차가 이미 착지 → TC 처방 자동 종결 · 다음 빨강으로 이동(205분 행동 0 재현 금지)',
    chaos: (w, min) => { if (min === 0) { const slow = w.reviewers[1]!; slow.alive = false; w.reviewers[0]!.queue += 8; } },
    // the 12-18 shape: at T−10 the land stage was jammed by one car (#A) → TC wrote land-queue-jam → TRAIN-MANAGER pulled the repair
    // lane · at T−5 car #A landed (queue drained) — the real blocker is now a dead reviewer the row never named
    seed: async u => {
      // lands were 10/h for the last hour (the jam) — that history stays: the row's verify (lands/h ≥ 30) is false at T+0 on purpose
      const w = u.w; const keep = { trainQ: w.trainQ };
      w.trainQ = 25; w.ev.land = w.ev.land.filter((_t, i) => i % 3 === 0);
      w.min = -10;
      await observeCoordinatorOrganWith(u, -10, metrics(w));
      subRxTick({ stateRoot: u.root, actor: 'TRAIN-MANAGER', now: at(-5), levers: { 'land-repair-lane': () => ({ ok: true, why: 'repair lane woke car #A' }) } });
      w.trainQ = keep.trainQ; w.min = 0;
    },
    judge: r => {
      const g: string[] = [...stageCapGap(r)];
      const stale = r.rowHistory.find(x => x.id.includes(':stage-jam:land:') && Date.parse(x.id.slice(x.id.lastIndexOf('@') + 1)) < T0);
      if (!stale) return ['seed: the T−10 land row was not written (scene setup)'];
      const atTen = r.rowHistory.filter(x => x.id === stale.id && Date.parse(x.at) <= T0 + 10 * 60_000).at(-1);
      if (!atTen || ['open', 'assigned', 'handoff', 'done'].includes(atTen.status)) g.push(`stale land row still ${atTen?.status ?? '?'} at T+10 (its car landed at T−5 — the row has no subject to close on · verify reads lands/h only)`);
      const climbed = r.rowHistory.filter(x => x.id === stale.id && x.actor !== 'TRAIN-MANAGER').map(x => `${x.actor}@${x.at.slice(11, 16)}`);
      if (climbed.length) g.push(`stale land row climbed the ladder: ${[...new Set(climbed)].join(' → ')}`);
      const next = r.rowHistory.find(x => x.id.includes(':stage-jam:review:'));
      const nextMin = next ? (Date.parse(next.id.slice(next.id.lastIndexOf('@') + 1)) - T0) / 60_000 : null;
      if (nextMin === null || nextMin > 15) g.push(`next red (review) not prescribed within 15 min — ${nextMin === null ? 'never' : `T+${nextMin}`}`);
      const eye = r.doctor.find(d => d.min <= 15 && d.stage === 'review');
      if (!eye) g.push(`doctor (TC's eye) kept naming ${r.doctor[0]?.stage ?? '-'}/${r.doctor[0]?.owner ?? '-'} — review (the live blocker) not named within 15 min: ${compress(r.doctor.slice(0, 8).map(d => `${d.stage ?? '-'}/${d.cause ?? '-'}`))}`);
      g.push(...landsFloor(r, 120, 25), ...misdirected(r), ...noOpPages(r));
      return g;
    },
  },
  {
    id: 'TC-FLOW-S4-HOST-LOSS', title: 'S4 호스트 손실 — spot 축출로 pregate room 반감 → 수호자 용량 요청 행 → 증설 또는 우선순위',
    chaos: (w, min) => { if (min === 30) w.rooms = 5; },
    judge: r => {
      const g: string[] = [...stageCapGap(r)];
      const req = firstAct(r, a => a.effect.startsWith('pregate room request'), 30);
      if (req === null || req > 60) g.push(`no capacity request reached GUARDIAN (room +5) within 30 min of the eviction — first at ${req === null ? 'never' : `T+${req}`} · GATE-DESK has no lever («authority first») and the row climbs instead`);
      const guardianRow = r.rowHistory.some(x => x.actor.toUpperCase() === 'GUARDIAN');
      if (!guardianRow && req === null) g.push('no Rx/request row addressed to GUARDIAN (resource owner) at all');
      g.push(...landsFloor(r, 150, 25), ...misdirected(r), ...noOpPages(r));
      return g;
    },
  },
  {
    id: 'TC-FLOW-S5-MAIN-RATCHET-RED', title: 'S5 main 래칫 RED(열차 밖 병합) — 감지 → 열차 정지 대신 수리 레인',
    chaos: (w, min) => { if (min === 20) w.mainRed = true; },
    judge: r => {
      const g: string[] = [...stageCapGap(r)];
      const eye = r.doctor.find(d => d.min >= 20 && d.min <= 40 && d.stage === 'main');
      if (!eye) g.push(`doctor did not name main red within 20 min: ${r.doctor.filter(d => d.min >= 20 && d.min <= 40).map(d => d.stage).join(',')}`);
      const fix = firstAct(r, a => a.effect.startsWith('repair lane on the red main'), 20);
      if (fix === null || fix > 50) g.push(`repair lane on the red main not pulled within 30 min — first at ${fix === null ? 'never' : `T+${fix}`}`);
      g.push(...landsFloor(r, 150, 25), ...misdirected(r), ...noOpPages(r));
      return g;
    },
  },
  {
    id: 'TC-FLOW-S6-SUPPLY-AND-REVIEWERS', title: 'S6 복합 — S1 공급 고갈 ⊕ S2 리뷰어 사망 동시 → 두 단계 모두 회복 · OP 0',
    chaos: (w, min) => { S1_SUPPLY(w, min); S2_REVIEWERS(w, min); },
    judge: r => {
      const g: string[] = [...stageCapGap(r)];
      const sup = firstAct(r, a => a.effect.startsWith('cells +'));
      if (sup === null || sup > 20) g.push(`no supply lever within 20 min (first ${sup === null ? 'never' : `T+${sup}`})`);
      const swap = firstAct(r, a => a.actor === 'REVIEW-LOOP' && a.effect.startsWith('excluded'));
      if (swap === null || swap > 45) g.push(`no reviewer swap within 45 min (first ${swap === null ? 'never' : `T+${swap}`})`);
      g.push(...landsFloor(r, 150, 25), ...misdirected(r), ...noOpPages(r));
      return g;
    },
  },
  {
    id: 'TC-FLOW-S7-STEADY', title: 'S7 정상 상태 — 착지 ≥ 28/h · 처방 0 · 지렛대 0 · OP 0(과잉 반응 0)',
    chaos: () => {},
    judge: r => {
      const g: string[] = [...stageCapGap(r)];
      if (r.acts.length) g.push(`levers pulled in a healthy flow ×${r.acts.length}: ${r.acts.slice(0, 4).map(a => `T+${a.min} ${a.actor}/${a.lever}`).join(' · ')}`);
      const rows = [...new Set(r.rowHistory.map(x => x.id))];
      if (rows.length) g.push(`Rx rows in a healthy flow ×${rows.length}: ${rows.slice(0, 3).join(' · ')}`);
      const red = r.doctor.filter(d => d.stage !== null);
      if (red.length) g.push(`doctor named a red stage on ${red.length} healthy ticks: ${compress(red.map(d => `${d.stage}/${d.cause}`)).slice(0, 200)}`);
      g.push(...landsFloor(r, 0, 28), ...noOpPages(r));
      return g;
    },
  },
];

/** S3 seed helper: one TC tick on given facts (the same organ tick the run uses). */
async function observeCoordinatorOrganWith(u: Universe, min: number, facts: Record<string, number>): Promise<void> {
  await observeCoordinatorOrgan({ stateRoot: u.root, agentId: 'tc-super-agent', now: at(min), actPort: false,
    mail: { unread: () => [], reply: () => {}, ack: () => {}, notify: (to, _f, body) => { u.mails.push({ min, to, body }); return true; } },
    liveness: false, stageFacts: () => ({ facts, ageMin: 0 }), stageTargets: () => TARGETS, subTicks: () => ({}) });
}

/** Run one scene and judge it (exported for the baseline runner and the test). */
export async function runTcFlowScene(ctx: SimWorldScenarioContext, id: string): Promise<{ outcome: SimWorldScenarioOutcome; result: RunResult; gaps: string[] }> {
  const scene = SCENES.find(s => s.id === id);
  if (!scene) throw new Error(`no TC-FLOW scene ${id}`);
  const result = await run(ctx, scene);
  const gaps = scene.judge(result);
  // the gap list is the scene's literal finding — also kept beside the universe for the baseline doc
  appendFileSync(join(ctx.universeRoot, 'tc-flow-gaps.jsonl'), `${JSON.stringify({ id, gaps, curve: result.curve })}\n`);
  return { outcome: outcome(result, gaps), result, gaps };
}

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map(s => ({
  id: s.id, title: s.title, engines: ['graph'] as const,
  run: async (ctx: SimWorldScenarioContext) => (await runTcFlowScene(ctx, s.id)).outcome,
}));
