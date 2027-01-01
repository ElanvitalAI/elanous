// STAGE-CAPACITY-FRONT-RED — 단계별 처리량 표 · 역산 목표 · 가장 앞 빨강 · 기관 KPI · 2h 용량 회의 (PIPELINE-STAGE-CAPACITY-OWNER ·
// HAND-UTILIZATION-KPI-DSP-RUNDOCTOR · REVIEW-THROUGHPUT-KPI · 대표 12-18 13:0x «출력 속도는 누가 측정하나»). No shadow mode: the shipped
// gatherer reads real ledger files on a temp universe (gate-desk events · review stage ledger · train ledger · fed snapshots), the shipped
// fold writes the desired row, the shipped doctor decide() reads it, the shipped self-breach door pulls the shipped lever bodies (ports
// faked: claim-for · registry fire), the shipped council node writes the Rx rows. Literal expectations (OPS-RULES 11).
//   TODAY      12-18 꼴: lands 7/h (30) · hands submitted 0 pregates in the last hour (13.5/h over 6 h) · review 5 results/h · claimable 0 ·
//              9 idle hands with work · terra assigned with no result for 45 min → front red = supply (BRD) · impl · review red too ·
//              DSP idle_with_work 9 (≤ 2) ⊕ REVIEW-LOOP dead_reviewers breached · every later stage's throughput KPI suppressed
//   IMPL       the same with claimable 400 · 30 working hands that delivered 100 PRs/h before (600 in 6 h) → front red = impl (DSP) — and the doctor names impl, not the land refusal share
//              («merge-conflict» 20 · the 12-18 misdiagnosis) · without the table the same facts pick land (the old answer)
//   REVIEW     hands submit 80/h · GREEN 60/h → front red = review (REVIEW-LOOP)
//   FALLBACK   (r1n Ⓑ) nothing piled — claimable 0 · every hand busy · queues empty → the front-most below stage (supply) is the front red
//   REVIEWERS  (r1n Ⓒ②) dead = an assignment open ≥ 30 min with no result after it: just assigned alive · 31 min open dead · answered alive
//   HELD       claimable unreadable → held · the doctor falls back to its old ranking (never a guess)
//   ACT        hands front: DSP self-breach (flow from the table) → idle-hand-claim-for claims 5 seats · RUN-DOCTOR → assigner-relaunch
//              re-fires dsp-agent · TRAIN-MANAGER suppressed (act 0 · the 12-18 sim's ~40 upstream pulls) · #47568 shape: the train's
//              review ask with no request row (missing 1 · oldest queued 355 min ≤ 30 breached) → REVIEW-LOOP re-fires it with another reviewer
//   COUNCIL    S4 shape: meeting 1 → Rx rows (pregate → GATE-DESK · organ row · resource request → GUARDIAN ledger · none for the starved) ·
//              the dead_reviewers row reaches REVIEW-LOOP's rx hook → reviewer-swap (r1n Ⓐ: throughput · dead reviewers ride the council rows) ·
//              the same window → not due · 2 h later → due again
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decide, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { selfBreachTick, type SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import type { StageTable } from '../../../kit/stage-capacity/index.js';
import { runCapacityCouncil, type CouncilIo } from '../../../kit/stage-capacity/council-node.js';
import { assignerRelaunchLever, idleHandClaimForLever, reviewQueuedRefireLever } from '../../../kit/stage-capacity/levers.js';
import { liaisonOwner, readLatestTable, stageCapacityTick, stageFlowRead, type DoctorBase } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-18T04:00:00.000Z'); // 13:00 KST
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff).slice(0, 4000) });
const IDLE = ['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04', 'HAND-05', 'HAND-06', 'HAND-07', 'HAND-08', 'HAND-09'];
const BASE: DoctorBase = { idleWithWork: 9, idleWithWorkSeats: IDLE, pregateWaiting: 0, pregateRoom: 4, landsPerHour: 7, trainQueue: 3 };

interface Shape { pregateRunning?: number; claimable: number | null; submitsLastHour: number; greensLastHour: number; reviewsLastHour: number; working: number; idle: number; history?: number; reviewPending?: number; askNoRequest?: number; extraReview?: Record<string, unknown>[] }
// 4 greens beside 7 landings: below half of the landings the desk's count is called partial and not used.
const TODAY: Shape = { claimable: 0, submitsLastHour: 0, greensLastHour: 4, reviewsLastHour: 4, working: 3, idle: 9 };

/** 74 landings of the train in 6 h, 7 of them in the last hour. */
const LANDED = Array.from({ length: 74 }, (_, i) => ({ pr: 40000 + i, min: i < 67 ? -350 + i * 4.3 : -50 + (i - 67) * 7 }));
/** The base with GitHub and main beside it: the pull requests `created` in the last hour, the last 20 that ended (17 landed) and main's
 *  commits. Without them the share of pull requests that lands is not measured, and every target behind it is unknown. */
function measured(created = 0, base: DoctorBase = BASE): DoctorBase {
  const lands = [...LANDED, ...Array.from({ length: Math.max(0, base.landsPerHour! - 7) }, (_, i) => ({ pr: 60000 + i, min: -40 + i }))];
  return { ...base, output: {
    pulls: () => Array.from({ length: created }, (_, i) => ({ number: 70000 + i, created_at: iso(-5 - i * (50 / created)) })),
    closed: () => Array.from({ length: 20 }, (_, i) => ({ closed_at: iso(-300 + i * 10), merged_at: i < 17 ? iso(-300 + i * 10) : null })),
    git: () => null,
    commits: (from, now) => lands.filter(l => T0 + l.min * 60_000 >= from && T0 + l.min * 60_000 <= now).map(l => ({ sha: `sha-${l.pr}`, pr: l.pr })),
  } };
}

function jsonl(path: string, rows: readonly Record<string, unknown>[]) { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); }

/** a temp universe with the 1st-class ledgers of one shape (6 h history: 81 author submits · 82 done · 125 reviews · 79 taken · 74 landed) */
function universe(ctx: SimWorldScenarioContext, name: string, s: Shape): string {
  const root = join(ctx.universeRoot, name);
  const desk: Record<string, unknown>[] = [{ at: iso(-400), ev: 'submitted', kind: 'pregate-light', by: 'OP', key: 'old' }];
  const history = s.history ?? 81;
  for (let i = 0; i < history; i++) desk.push({ at: iso(-355 + i * (290 / history)), ev: 'submitted', kind: 'pregate-light', by: 'OP', key: `k${i}` });
  for (let i = 0; i < 20; i++) desk.push({ at: iso(-350 + i * 3), ev: 'submitted', kind: 'pregate-light', by: 'land-graph-rehome', key: `r${i}` }); // not an author submit
  for (let i = 0; i < 82; i++) desk.push({ at: iso(-350 + i * 3.5), ev: 'done', kind: 'pregate-light', rc: i % 10 < 7 ? 0 : 1, key: `k${i}` });
  for (let i = 0; i < s.submitsLastHour; i++) desk.push({ at: iso(-55 + i * (50 / Math.max(1, s.submitsLastHour))), ev: 'submitted', kind: 'pregate-light', by: 'OP', key: `n${i}` });
  for (let i = 0; i < s.greensLastHour; i++) desk.push({ at: iso(-55 + i * (50 / Math.max(1, s.greensLastHour))), ev: 'done', kind: 'pregate-light', rc: 0, key: `g${i}` });
  desk.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  jsonl(join(root, 'gate-desk', 'events.jsonl'), desk);
  if (s.pregateRunning !== undefined) writeFileSync(join(root, 'gate-desk', 'last-scale.json'),
    JSON.stringify({ at: iso(-1), lanes: [{ lane: 'pregate', running: s.pregateRunning }] }));
  const review: Record<string, unknown>[] = [{ at: iso(-400), meta: { state: 'requested' } }];
  for (let i = 0; i < 125; i++) review.push({ at: iso(-358 + i * 2.4), meta: { state: 'result', reviewed: true, reviewer: 'grok', verdict: i % 9 < 5 ? 'pass' : 'fail' } });
  for (let i = 0; i < 4; i++) review.push({ at: iso(-40 + i * 5), meta: { state: 'assigned', reviewer: 'terra' } });
  review.push({ at: iso(-45), meta: { state: 'result', reviewed: true, reviewer: 'terra', verdict: 'pass' } });
  review.push(...(s.extraReview ?? []));
  for (let i = 0; i < (s.reviewPending ?? 0); i++) review.push({ at: iso(-50 + i * 0.5), subject: `${46000 + i}@h${i}`, meta: { state: 'requested', pr: 46000 + i } });
  for (let i = 0; i < s.reviewsLastHour; i++) review.push({ at: iso(-50 + i * 10), meta: { state: 'result', reviewed: true, reviewer: 'grok', verdict: 'warn' } });
  review.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  jsonl(join(root, 'stage-ledger', 'review.jsonl'), review);
  const train: Record<string, unknown>[] = [{ at: iso(-400), event: 'train.supervise' }];
  for (let i = 0; i < 79; i++) train.push({ at: iso(-355 + i * 4.4), event: 'train.take', prs: [40000 + i] });
  for (const l of LANDED) train.push({ at: iso(l.min), event: 'train.landed', pr: l.pr });
  // #47568 shape (대표 12-18 13:5x): the train asked a review ahead (queued) every 10 min and no review request row ever followed
  if (s.askNoRequest) for (let m = -355; m <= -5; m += 10) train.push({ at: iso(m), event: 'train.review-ask-ahead', pr: s.askNoRequest, head: 'h47568full', state: 'queued' });
  train.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  jsonl(join(root, 'land-graph', 'train.jsonl'), train);
  const snaps = join(root, 'fed-state', 'snapshots'); mkdirSync(snaps, { recursive: true });
  writeFileSync(join(snaps, 'situation.json'), JSON.stringify({ at: iso(-2), ...(s.claimable === null ? {} : { readyCells: s.claimable }) }));
  writeFileSync(join(snaps, 'latest.json'), JSON.stringify({ at: iso(-3), totals: { hands: { working: s.working, idle: s.idle, holding: 0, noPane: 0 } } }));
  return root;
}

function doctorPick(table: StageTable | undefined) {
  const { policy, risk, owners } = loadDoctor();
  const facts: Facts = { at: T0, overloadedHosts: [], throughputAt: iso(-1),
    metrics: { lands_per_hour: table?.stages.find(s => s.id === 'land')?.value ?? 7, greens_per_hour: 12, 'target:lands_per_hour': 30, 'target:greens_per_hour': 10 },
    risk: { at: iso(0), schema: risk.schema, phase: 'doctor', sources: { land: { ok: true, error: null, fields: {}, dists: { refusals: { 'merge-conflict': 20 } }, raw: null } } } as Facts['risk'],
    ...(table ? { capacity: table } : {}) };
  return decide(facts, policy, risk, { landsPerHour: 30, greensPerHour: 10 }, owners).candidates[0];
}

function stages(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const today = stageCapacityTick(universe(ctx, 'today', TODAY), T0, 30, measured());
  const line = today.stages.map(s => `${s.id}:${s.value}/${s.target}${s.red ? '!' : ''}`).join(' ');
  if (today.verdict.front !== 'supply' || line !== `supply:0/24! hands:3/14 impl:0/35.3 pregate:4/52 review:5/52 judge:null/${today.stages.find(s => s.id === 'judge')!.target} train:11/32 cheap-check:null/null land:7/30 rail-install:null/1`)
    return fail('TODAY: supply front (claimable 0 · 9 idle hands waiting) · later stages below target but not piled (starved)', { line, verdict: today.verdict, rates: today.rates });
  if (today.owner !== liaisonOwner('TC 기술 파이프라인 조율') || today.stages[0]!.owner !== liaisonOwner('공급')) return fail('TODAY: owner TC · stage owners from liaison-map', today);
  const breached = today.organs.filter(o => o.breached).map(o => `${o.actor}.${o.kpi}`);
  for (const k of ['DSP.idle_with_work', 'REVIEW-LOOP.dead_reviewers'])
    if (!breached.includes(k)) return fail(`TODAY: ${k} breached`, { breached, reviewers: today.reviewers });
  // supply is the front red → every later stage's own throughput KPI is suppressed (TRAIN-MANAGER does not pull on lands it cannot move)
  const suppressed = today.organs.filter(o => o.suppressed).map(o => `${o.actor}.${o.kpi}`).sort().join();
  if (suppressed !== 'DSP.impl_throughput,DSP.working_hand_ratio,GATE-DESK.pregate_throughput,REVIEW-LOOP.review_throughput,RUN-DOCTOR.working_hand_ratio,TRAIN-MANAGER.train_throughput')
    return fail('TODAY: downstream KPIs suppressed behind the supply front', suppressed);
  const impl = stageCapacityTick(universe(ctx, 'impl', { ...TODAY, claimable: 400, working: 30, idle: 1, history: 600 }), T0, 30, measured());
  if (impl.verdict.front !== 'impl') return fail('IMPL: claimable 400 · 30 working → front = impl', impl.verdict);
  const pick = doctorPick(impl);
  if (pick?.cause_key !== 'stage-capacity:impl' || pick.owner !== liaisonOwner('구현-공급') || pick.stage !== 'impl') return fail('IMPL: the doctor names impl → its owner (not the merge-conflict share)', pick);
  // A long review wait can coexist with zero author output. Preserve both rows across ticks.
  const mixed = { ...TODAY, claimable: 400, working: 30, idle: 1, history: 600, reviewPending: 40, pregateRunning: 2 };
  const root = universe(ctx, 'mixed', mixed);
  const first = stageCapacityTick(root, T0, 30, measured());
  const waited = first.stages.find(s => s.id === 'review');
  if (!waited?.red || !waited.waitP50Min || first.verdict.front !== 'impl' || doctorPick(first)?.cause_key !== 'stage-capacity:impl')
    return fail('Review wait must not displace zero implementation output', { verdict: first.verdict, waited });
  const next = T0 + 60_000;
  stageCapacityTick(root, next, 7, measured());
  const latest = readLatestTable(root, next, 1);
  const rows = readFileSync(join(root, 'stage-capacity', 'desired.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as StageTable);
  if (rows.length !== 2 || rows[0]?.verdict.front !== 'impl' || rows[1]?.verdict.state !== 'clear' ||
      rows.some(row => row.owner !== first.owner) || latest?.at !== iso(1) || latest.landTarget !== 7 ||
      latest.stages.find(s => s.id === 'review')?.target === waited.target)
    return fail('Both TC ticks persist and the latest targets follow the landing goal', rows.map(row => row.verdict));
  const busy = { ...BASE, pregateWaiting: 30, pregateRoom: 0 };
  for (const [name, claimable, landsPerHour] of [['missing', null, 7], ['met', 400, 30]] as const) {
    const t = stageCapacityTick(universe(ctx, name, { ...mixed, claimable }), T0, 30, measured(0, { ...busy, landsPerHour }));
    if (!t.requests.some(q => q.stage === 'pregate') || doctorPick(t)?.cause_key?.startsWith('stage-capacity:'))
      return fail('Keep overload visible to the council without a throughput prescription', { name, pick: doctorPick(t) });
  }
  const old = doctorPick(undefined);
  if (old?.stage !== 'land') return fail('IMPL: without the table the same facts pick land (the 12-18 answer)', old);
  const review = stageCapacityTick(universe(ctx, 'review', { ...TODAY, claimable: 400, submitsLastHour: 80, greensLastHour: 60, working: 30, idle: 1, history: 600, reviewPending: 40, pregateRunning: 2 }), T0, 30, measured(80, { ...BASE, idleWithWork: 0 }));
  if (review.verdict.front !== 'review' || review.stages.find(s => s.id === 'review')!.owner !== liaisonOwner('리뷰')) return fail('REVIEW: front = review → REVIEW-LOOP', review.verdict);
  // hole ⑧ (12-18 overlap test with TC-FLOW-CAPACITY-SIM): S2 · S4 shapes — claimable below the back-solved number but all hands busy;
  // the jam is downstream with its queue piled → that stage is the front red, never supply (the starved stages behind it are not red)
  const piled = { ...TODAY, claimable: 30, working: 38, idle: 0, history: 600, submitsLastHour: 80, greensLastHour: 60, reviewPending: 40 };
  const missing = stageCapacityTick(universe(ctx, 's2-missing', piled), T0, 30, measured(80, { ...BASE, idleWithWork: 0 }));
  if (missing.verdict.state !== 'held' || missing.stages.find(x => x.id === 'pregate')?.red !== null || !missing.stages.find(x => x.id === 'review')?.red)
    return fail('S2: review piled but pregate running unknown → held', missing.verdict);
  const s2 = stageCapacityTick(universe(ctx, 's2-review', { ...piled, pregateRunning: 2 }), T0, 30, measured(80, { ...BASE, idleWithWork: 0 }));
  if (s2.stages.find(x => x.id === 'pregate')?.running !== 2 || s2.verdict.front !== 'review' || !s2.stages.find(x => x.id === 'train')?.starved) return fail('S2: review queue piled (40 GREEN waiting) → front review · train starved', { verdict: s2.verdict, line: s2.stages.map(x => `${x.id}:${x.value}/${x.target}[${x.queue}/${x.queueNeed}]${x.red ? '!' : x.starved ? '~' : ''}`).join(' ') });
  const s4 = stageCapacityTick(universe(ctx, 's4-pregate', { ...TODAY, claimable: 30, working: 38, idle: 0, history: 600, submitsLastHour: 80, greensLastHour: 6 }), T0, 30, measured(80, { ...BASE, idleWithWork: 0, pregateWaiting: 30, pregateRoom: 0 }));
  const s4pregate = s4.stages.find(x => x.id === 'pregate');
  if (s4.verdict.front !== 'pregate' || !(s4pregate?.queueAgeMin! >= 30) || !s4.requests.some(q => q.stage === 'pregate' && q.kind === 'resource'))
    return fail('S4: pregate 30 waiting (oldest ≥ 30 min) · room 0 → front pregate ⊕ resource request', { verdict: s4.verdict, pregate: s4pregate, requests: s4.requests });
  // r1n Ⓑ: no below stage has a piled queue (claimable 0 · 2 hands, both busy · empty queues) → the front-most below stage = supply
  const fb = stageCapacityTick(universe(ctx, 'fallback', { ...TODAY, pregateRunning: 0, claimable: 0, working: 2, idle: 0, history: 600 }), T0, 30, measured(0, { ...BASE, idleWithWork: 0, trainQueue: 0 }));
  if (fb.verdict.front !== 'supply' || !fb.verdict.line.includes('가장 앞 미달') || !fb.stages.find(x => x.id === 'supply')?.red)
    return fail('FALLBACK: nothing piled → the front-most below stage (supply) is the front red', { verdict: fb.verdict, stages: fb.stages.map(x => `${x.id}:${x.value}/${x.target}[${x.queue}/${x.queueNeed}]`) });
  if (doctorPick(fb)?.cause_key !== 'stage-capacity:supply') return fail('FALLBACK: the doctor prescribes supply to its owner', doctorPick(fb));
  // r1n Ⓒ②: dead = an assignment waited ≥ 30 min with no result after it — just assigned (alive) · 31 min open (dead) · results only after
  // its assignment (alive) — read from the review stage ledger
  const life = stageCapacityTick(universe(ctx, 'reviewer-life', { ...TODAY, extraReview: [
    { at: iso(-180), meta: { state: 'result', reviewed: true, reviewer: 'just', verdict: 'pass' } }, { at: iso(-2), meta: { state: 'assigned', reviewer: 'just' } },
    { at: iso(-31), meta: { state: 'assigned', reviewer: 'stuck' } },
    { at: iso(-95), meta: { state: 'assigned', reviewer: 'done' } }, { at: iso(-90), meta: { state: 'result', reviewed: true, reviewer: 'done', verdict: 'warn' } },
  ].sort((a, b) => String(a.at).localeCompare(String(b.at))) }), T0, 30, measured()).reviewers;
  if (life?.dead.join() !== 'stuck,terra' || life.alive.join() !== 'done,just')
    return fail('REVIEWER-LIFE: just assigned alive · 31 min open dead · answered alive (terra: open 40 min · dead)', life);
  const held = stageCapacityTick(universe(ctx, 'held', { ...TODAY, claimable: null }), T0, 30, measured());
  if (held.verdict.state !== 'held' || doctorPick(held)?.cause_key?.startsWith('stage-capacity:')) return fail('HELD: claimable unreadable → held · no capacity pick', held.verdict);
  return null;
}

function act(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const root = universe(ctx, 'act', { ...TODAY, claimable: 400, history: 600 });
  const front = stageCapacityTick(root, T0, 30, measured()).verdict.front;
  if (front !== 'hands') return fail('ACT: 3 working of 12 with 400 claimable → front hands', front);
  const now = new Date(T0 + 60_000);
  const table = (d: Date) => readLatestTable(root, d.getTime(), 30);
  const claimed: string[] = [];
  const dsp: SelfLever = idleHandClaimForLever({ table, maxPerPull: 5, claimFor: (seat) => { claimed.push(seat); return { ok: true, cell: `CELL-${seat}`, line: 'claimed' }; }, post: () => 1 });
  const d = selfBreachTick({ stateRoot: root, actor: 'DSP', now, flow: stageFlowRead(root, 'DSP', 'idle_with_work', now), levers: { 'idle-hand-claim-for': dsp } });
  if (d.pulled[0]?.lever !== 'idle-hand-claim-for' || claimed.join() !== IDLE.slice(0, 5).join()) return fail('ACT: DSP claims for 5 idle seats', { d, claimed });
  const fired: string[] = [];
  const rd = assignerRelaunchLever({ table, loopIdOf: a => (a === liaisonOwner('배정') ? 'dsp' : null), fire: (g) => { fired.push(g); return { ok: true, line: 'queued' }; } });
  const r = selfBreachTick({ stateRoot: root, actor: 'RUN-DOCTOR', now, flow: stageFlowRead(root, 'RUN-DOCTOR', 'working_hand_ratio', now), levers: { 'assigner-relaunch': rd } });
  if (r.pulled[0]?.lever !== 'assigner-relaunch' || fired.join() !== 'dsp-agent') return fail('ACT: RUN-DOCTOR re-fires the assigner loop', { r, fired });
  // TRAIN-MANAGER: hands are the front red → its train_throughput is suppressed → the door acts 0 (no order pin on an upstream red)
  let tmPulls = 0;
  const tmLever: SelfLever = { pull: () => { tmPulls++; return { ok: true, why: 'pinned' }; } };
  const tm = selfBreachTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now, flow: stageFlowRead(root, 'TRAIN-MANAGER', 'train_throughput', now),
    levers: { 'land-order-pin': tmLever, 'land-repair-lane': tmLever, 'land-stack-rebind': tmLever } });
  if (tmPulls || tm.pulled.length || tm.escalated || tm.flow?.value !== null) return fail('ACT: TRAIN-MANAGER suppressed behind the hands front — no pull', tm);
  const rroot = universe(ctx, 'act-review', { ...TODAY, claimable: 400, submitsLastHour: 80, greensLastHour: 60, working: 30, idle: 1, history: 600, reviewPending: 40, pregateRunning: 2, askNoRequest: 47568 });
  if (stageCapacityTick(rroot, T0, 30, measured(80, { ...BASE, idleWithWork: 0 })).verdict.front !== 'review') return fail('ACT: review front', null);
  // REVIEW-LOOP (대표 12-18 13:5x): the oldest queued review ask = #47568 (asked by the train 355 min ago · no request row · missing 1) → the
  // door re-fires it with another reviewer: its held key (same_head_run_max 3) gets one more run · its last reviewer (gemini-acp) out
  const rt = readLatestTable(rroot, now.getTime(), 30)!;
  const rk = (k: string) => rt.organs.find(o => o.actor === 'REVIEW-LOOP' && o.kpi === k);
  if (rk('review_requests_missing')?.value !== 1 || rk('review_oldest_queued_min')?.value !== 355 || !rk('review_oldest_queued_min')?.breached)
    return fail('ACT: #47568 asked 355 min ago with no request → missing 1 · oldest queued 355 (≤ 30) breached', rt.organs.filter(o => o.actor === 'REVIEW-LOOP'));
  const state = { overload: {} as Record<string, { streak: number; lastAt: string }>, headRuns: { '47568@id:b6cb93': { n: 3, at: iso(-800) } } as Record<string, { n: number; at: string }>,
    picks: [{ at: iso(-820), pr: 47568, reviewer: 'grok' }, { at: iso(-805), pr: 47568, reviewer: 'gemini-acp' }] };
  const refire = reviewQueuedRefireLever({ table: d => readLatestTable(rroot, d.getTime(), 30), read: () => state, write: () => true, maxPerPull: 3,
    policy: () => ({ sameHeadRunMax: 3, streakMax: 2 }), reviewers: ['terra', 'grok', 'gemini-acp'] });
  const rv = selfBreachTick({ stateRoot: rroot, actor: 'REVIEW-LOOP', now, flow: stageFlowRead(rroot, 'REVIEW-LOOP', 'review_oldest_queued_min', now), levers: { 'review-queued-refire': refire } });
  if (rv.pulled[0]?.lever !== 'review-queued-refire' || state.headRuns['47568@id:b6cb93']!.n !== 2 || state.overload['gemini-acp']?.streak !== 2 || !/#47568/u.test(rv.pulled[0]!.why))
    return fail('ACT: REVIEW-LOOP re-fires #47568 with another reviewer', { rv, state });
  return null;
}

async function council(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const S4_BASE = measured(80, { ...BASE, idleWithWork: 0, pregateWaiting: 30, pregateRoom: 0 });
  const root = universe(ctx, 'council', { ...TODAY, claimable: 30, working: 38, idle: 0, history: 600, submitsLastHour: 80, greensLastHour: 6 });
  stageCapacityTick(root, T0, 30, S4_BASE);
  let clock = T0 + 5 * 60_000;
  const io: CouncilIo = { now: () => clock, landTarget: () => 30, doctorBase: () => S4_BASE };
  const run = async (operation: string, outputs: Record<string, Record<string, unknown>> = {}) =>
    runCapacityCouncil({ nodeInput: { operation }, input: { vars: { stateRoot: root } }, outputs }, io) as Promise<Record<string, unknown>>;
  const g = await run('gather');
  if (g.due !== 1 || g.front !== 'pregate') return fail('COUNCIL: first meeting due · front pregate', g);
  const a = await run('act');
  await run('minutes', { act: a });
  const ledger = loadElanLedgerPolicy();
  const tc = readRx(rxPath(root, 'organ', { organ: 'tc' }, ledger));
  const owners = Object.fromEntries(tc.map(r => [r.id.replace(/@.*/u, ''), r.actor]));
  const want: Record<string, string | null> = { 'tc:stage-capacity:stage:pregate': liaisonOwner('pregate'), 'tc:stage-capacity:organ:GATE-DESK:pregate_throughput': liaisonOwner('pregate') };
  for (const [id, owner] of Object.entries(want)) if (owners[id] !== owner) return fail(`COUNCIL: ${id} → ${owner}`, owners);
  // starved stages behind the jam (review · train · land) get no row — their owners cannot move a number the pregate jam starves
  if (Object.keys(owners).some(id => /stage:(review|train|land)$|TRAIN-MANAGER:train_throughput|REVIEW-LOOP:review_throughput/u.test(id))) return fail('COUNCIL: no row for starved stages', owners);
  const guardian = readRx(rxPath(root, 'guardian', {}, ledger));
  if (!guardian.some(r => r.id.startsWith('tc:stage-capacity:request:resource:') && r.actor === liaisonOwner('파이프라인 공급'))) return fail('COUNCIL: resource request → guardian ledger', guardian);
  const minutes = readFileSync(join(root, 'stage-capacity', 'council', 'minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { attendees: string[]; front: string });
  if (minutes.length !== 1 || minutes[0]!.front !== 'pregate' || !minutes[0]!.attendees.includes('OP') || !minutes[0]!.attendees.includes('GUARDIAN')) return fail('COUNCIL: one minutes row · attendees from liaison-map', minutes);
  // r1n Ⓐ: throughput · dead reviewers reach REVIEW-LOOP through the council rows → its rx hook pulls reviewer-swap on the dead_reviewers row
  if (!owners['tc:stage-capacity:organ:REVIEW-LOOP:dead_reviewers']) return fail('COUNCIL: a dead_reviewers row to REVIEW-LOOP', owners);
  const swapped: string[] = [];
  const hook = subRxTick({ stateRoot: root, actor: 'REVIEW-LOOP', now: new Date(clock + 60_000), levers: { 'reviewer-swap': (rx) => { swapped.push(rx.id); return { ok: true, why: 'terra out' }; } } });
  if (!hook.pulled.some(x => x.lever === 'reviewer-swap' && /organ:REVIEW-LOOP:dead_reviewers@/u.test(x.rx)))
    return fail('COUNCIL: REVIEW-LOOP rx hook pulls reviewer-swap on the dead_reviewers row', hook);
  clock += 60 * 60_000;
  const g2 = await run('gather');
  if (g2.due !== 0) return fail('COUNCIL: 1 h later → not due (every_min 120)', g2);
  // CAPACITY-COUNCIL-SKIP-GOAL: the skipped window still touches the trigger goal (checked.json) — done, not «missed»
  const checked = JSON.parse(readFileSync(join(root, 'stage-capacity', 'council', 'checked.json'), 'utf8')) as { at: string; due: number };
  if (checked.at !== new Date(clock).toISOString() || checked.due !== 0) return fail('COUNCIL: skip window touches checked.json (trigger goal)', checked);
  clock += 55 * 60_000;
  const g3 = await run('gather');
  if (g3.due !== 1) return fail('COUNCIL: 115 min after (slack 10) → due', g3);
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const s of [stages, act]) { const r = s(ctx); if (r) return r; }
  const c = await council(ctx); if (c) return c;
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'STAGE-CAPACITY-FRONT-RED', title: '단계별 처리량 표 — 착지 목표에서 역산한 단계 목표 · 가장 앞 빨강 · DSP·RUN-DOCTOR·REVIEW-LOOP 주 KPI 위반 → 레버 · 2h 용량 회의 원장 행 · 12-18 꼴 재생', run: scene },
];
