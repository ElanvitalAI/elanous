// TC-RX-LEVERS — TC 처방 → 하위 조율자 지렛대 셋(TRAIN-MANAGER land-repair-lane · REVIEW-LOOP reviewer-swap · RUN-DOCTOR relaunch) →
// verify (TC-RX-LEVERS 조각 2 · 내부 문서 `TC-SUPER-ELAN` §4.9 · 대표 12-17 «시뮬레이션 월드에서 엣지 시나리오까지»). No shadow mode.
// The REAL path on a temp universe: the shipped TC organ tick (observeCoordinatorOrgan · shipped tc-stage-jam.yaml) writes the row →
// the shipped hook (subRxTick · shipped rx-levers.yaml ⊕ coordinator-authority.yaml) → the shipped live lever (rx-levers-live liveLevers →
// rx-levers-bodies) pulls the sub's own door on its own files (land ledger ⊕ repair-wake.json · review-loop.json · the trigger registry)
// → the TC sweep verifies on the row's KPI. Fakes: the doctor's stage numbers · the sub ticks (subcoord) · the clock · TC's mail port.
// Literal expectations (OPS-RULES 11).
//   LAND        land jam → TRAIN-MANAGER → the churn-refused heads of the hour on their current head re-woken in repair-wake.json
//               (oldest first · an excluded head and a landed PR skipped) → done → lands recover → verified
//   LAND-HELD   r1 m0: a dropped head (newest verdict a hold) · a security-finding head never woken · a woken head held since pruned
//   LAND-FAIL   only non-churn refusals in the hour → the lever fails with the top refusal classes → TC
//   REVIEW      review held → REVIEW-LOOP → the reviewer with the most no-result runs out for overload_cool_min (the other half next)
//               → done → held drops → verified · no reviewer failure → TC
//   CANARY      12-17 live edge: RAIL-CANARY (event beat · install.json) silent past its promise → the row to the reviver RUN-DOCTOR
//               (the deputy RELEASE-ROCKET holds the stage) → relaunch = a registry re-fire of rail-canary-agent → the canary answers
//               → verified · an unregistered trigger → the lever fails → TC · r1 m1: RUN-DOCTOR silent on the same tick → the row
//               goes to the canary's deputy (RELEASE-ROCKET) instead
//   BY-DESIGN   GATE-DESK pregate row → its room-request lever (GUARDIAN request rows · 12-18) · an off-phase row → handed to TC with the table's declared reason
//   NO-AUTH     a table that maps relaunch to a decision RUN-DOCTOR does not own → TC · registry untouched
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath, type OrganMailPort } from '../../../kit/elan-organ/coordinator-observe.js';
import { liveLevers } from '../../../kit/elan-organ/rx-levers-live.js';
import { gateRoomRequestLever } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { loadRxLeverPolicy, subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import type { SubTick } from '../../../kit/elan-organ/subcoord-watch.js';
import { overloadedNow, readReviewLoopState, reviewLoopPolicy } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { reviewFacts } from './REVIEWER-SWAP-BLAMES-ITS-OWN-FAILURES.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-17T05:00:00.000Z'); // 14:00 KST
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const iso = (min: number) => at(min).toISOString();
const T = { lands_per_hour: 30, greens_per_hour: 10 };
const OKJ = { greens_per_hour: 10, judge_queue_median_wait: 100 };
const LAND_JAM = { ...OKJ, lands_per_hour: 9, land_queue_depth: 12 };
const LAND_OK = { ...OKJ, lands_per_hour: 31, land_queue_depth: 4 };
const REVIEW_JAM = { ...OKJ, review_held_prs: 14, review_tick_health: 0 };
const REVIEW_OK = { ...OKJ, review_held_prs: 6, review_tick_health: 0 };
const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

function universe(ctx: SimWorldScenarioContext, name: string) {
  const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
  const mail: OrganMailPort = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: c => c };
  let subs: Record<string, SubTick | null> = {};
  const tc = (min: number, facts: Record<string, number>, ticks?: Record<string, SubTick | null>) => {
    if (ticks) subs = ticks;
    return observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: at(min), actPort: false, mail,
      stageFacts: () => ({ facts, ageMin: 1 }), stageTargets: () => T, subTicks: () => subs });
  };
  const rows = (part: string) => readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.includes(part));
  const hook = (actor: string, min: number) => subRxTick({ stateRoot: root, actor, now: at(min), levers: liveLevers(actor, root, undefined, reviewFacts(at(min).getTime())) });
  return { root, tc, rows, hook };
}

// the land ledger the land graph writes (land-graph/ledger.jsonl) — refusals of the hour on current heads ⊕ one landed PR
function seedLand(root: string, rows: readonly Record<string, unknown>[], repairs: readonly Record<string, unknown>[] = []) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), rows.map(r => JSON.stringify({ mode: 'live', ...r })).join('\n') + '\n');
  if (repairs.length) writeFileSync(join(root, 'land-graph', 'repair-lane.jsonl'), repairs.map(r => JSON.stringify(r)).join('\n') + '\n');
  // the lane's wake as the land graph left it (appendLedger wakes each new churn head once — the lane never took #101)
  writeFileSync(join(root, 'land-graph', 'repair-wake.json'), JSON.stringify({ at: iso(-50), prs: [{ pr: 101, head: 'h101', at: iso(-50) }] }));
}

async function land(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'land');
  seedLand(u.root, [
    { at: iso(-50), pr: 101, head: 'h101', event: 'refused', cls: 'merge-conflict' },        // woken at -50 · never taken → again
    { at: iso(-40), pr: 102, head: 'h102', event: 'refused', cls: 'stale-base-revert' },     // never woken → new
    { at: iso(-30), pr: 103, head: 'h103', event: 'refused', cls: 'main-moved-overlap' },    // the lane took it after → skipped
    { at: iso(-20), pr: 104, head: 'h104a', event: 'refused', cls: 'merge-conflict' },       // an old head (a new push since) → skipped
    { at: iso(-10), pr: 104, head: 'h104b', event: 'decision' },
    { at: iso(-25), pr: 105, head: 'h105', event: 'refused', cls: 'merge-conflict' },        // landed since → skipped
    { at: iso(-5), pr: 105, head: 'h105', event: 'landed' },
    { at: iso(-15), pr: 106, head: 'h106', event: 'refused', cls: 'review-required' },       // not the lane's class
    { at: iso(-200), pr: 107, head: 'h107', event: 'refused', cls: 'merge-conflict' },       // outside the hour
  ], [{ at: iso(-20), pr: 103, head: 'h103', result: 'transient', why: 'host busy' }]);
  const o = await u.tc(0, LAND_JAM);
  const row = u.rows(':stage-jam:land:')[0];
  if (o.stageJam?.result !== 'written' || row?.actor !== 'TRAIN-MANAGER') return fail('LAND: TC writes one land row to TRAIN-MANAGER', { sj: o.stageJam, row });
  const h = u.hook('TRAIN-MANAGER', 1);
  if (h.pulled.length !== 1 || h.pulled[0]!.lever !== 'land-repair-lane' || h.handedUp.length) return fail('LAND: TRAIN-MANAGER pulls land-repair-lane once', h);
  const wake = readRepairWake(u.root)?.prs.map(p => `${p.pr}@${p.head}@${p.at === iso(1) ? 'now' : 'old'}`);
  if (JSON.stringify(wake) !== JSON.stringify(['101@h101@now', '102@h102@now'])) return fail('LAND: the wake = #101 again ⊕ #102 new, oldest first, at the pull', wake);
  if (!h.pulled[0]!.why.includes('#101 again, #102') || !h.pulled[0]!.why.includes('refusals in the hour: merge-conflict 3 · main-moved-overlap 1 · review-required 1')) return fail('LAND: the why names the heads and the hour\'s classes', h.pulled[0]);
  if (u.rows(':stage-jam:land:')[0]?.status !== 'done') return fail('LAND: done', u.rows(':stage-jam:land:')[0]);
  await u.tc(20, LAND_OK);
  if (u.rows(':stage-jam:land:')[0]?.status !== 'verified') return fail('LAND: verified when lands recover', u.rows(':stage-jam:land:')[0]);
  ctx.recorder.event('rx-lever-land', { why: h.pulled[0]!.why, wake });
  return null;
}

async function landFail(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'land-fail');
  seedLand(u.root, [
    { at: iso(-30), pr: 201, head: 'h201', event: 'refused', cls: 'review-required' },
    { at: iso(-20), pr: 202, head: 'h202', event: 'refused', cls: 'review-required' },
    { at: iso(-10), pr: 203, head: 'h203', event: 'refused', cls: 'pregate-red' },
  ]);
  const before = readFileSync(join(u.root, 'land-graph', 'repair-wake.json'), 'utf8');
  await u.tc(0, LAND_JAM);
  const h = u.hook('TRAIN-MANAGER', 1);
  if (h.pulled.length || h.handedUp.length !== 1 || h.handedUp[0]!.to !== 'TC' || !h.handedUp[0]!.why.includes('review-required 2 · pregate-red 1'))
    return fail('LAND-FAIL: nothing for the lane → TC with the hour\'s top classes', h);
  if (readFileSync(join(u.root, 'land-graph', 'repair-wake.json'), 'utf8') !== before) return fail('LAND-FAIL: the wake file untouched', null);
  ctx.recorder.event('rx-lever-land-fail', { why: h.handedUp[0]!.why });
  return null;
}

// r1 m0: a head the land line dropped / held is never (re)woken by the lever — and a woken head held since leaves the wake
async function landHeld(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'land-held');
  seedLand(u.root, [
    { at: iso(-30), pr: 401, head: 'h401', event: 'refused', cls: 'merge-conflict' },
    { at: iso(-20), pr: 401, head: 'h401', event: 'decision', action: 'hold', cls: 'held', why: 'held: queue drop of this head h401 by OP' },   // dropped → never woken
    { at: iso(-25), pr: 402, head: 'h402', event: 'refused', cls: 'merge-conflict' },                                                        // woken
    { at: iso(-40), pr: 403, head: 'h403', event: 'refused', cls: 'stale-base-revert' },
    { at: iso(-10), pr: 403, head: 'h403', event: 'decision', action: 'hold', cls: 'held', why: 'held: draft (GitHub)' },                     // in the wake → pruned
    { at: iso(-35), pr: 404, head: 'h404', event: 'refused', cls: 'merge-conflict' },
    { at: iso(-15), pr: 404, head: 'h404', event: 'refused', cls: 'security-finding' },                                                      // security-held → never woken
  ]);
  writeFileSync(join(u.root, 'land-graph', 'repair-wake.json'), JSON.stringify({ at: iso(-35), prs: [{ pr: 101, head: 'h101', at: iso(-50) }, { pr: 403, head: 'h403', at: iso(-35) }] }));
  await u.tc(0, LAND_JAM);
  const h = u.hook('TRAIN-MANAGER', 1);
  if (h.pulled.length !== 1 || h.pulled[0]!.lever !== 'land-repair-lane') return fail('LAND-HELD: TRAIN-MANAGER pulls land-repair-lane once (#402 only)', h);
  const wake = readRepairWake(u.root)?.prs.map(p => `${p.pr}@${p.head}@${p.at === iso(1) ? 'now' : 'old'}`);
  if (JSON.stringify(wake) !== JSON.stringify(['101@h101@old', '402@h402@now'])) return fail('LAND-HELD: dropped #401 · security-held #404 not woken · held #403 pruned from the wake', wake);
  if (!h.pulled[0]!.why.includes('(#402)') || !h.pulled[0]!.why.includes('pruned from the wake #403')) return fail('LAND-HELD: the why names the woken head and the pruned one', h.pulled[0]);
  ctx.recorder.event('rx-lever-land-held', { why: h.pulled[0]!.why, wake });
  return null;
}

function seedReview(root: string, headRuns: Record<string, { n: number; at: string }>, picks: Array<{ at: string; pr: number; reviewer: string }>) {
  const home = join(root, 'loop-agents', 'review-loop'); mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'review-loop.json'), JSON.stringify({ v: 1, runs: [], overload: {}, retries: {}, settled: {}, incidents: [], waived: [], picks, headRuns }));
  return home;
}

async function review(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'review');
  const home = seedReview(u.root,
    { '301@aaaaaaaaaaaa': { n: 3, at: iso(-10) }, '302@bbbbbbbbbbbb': { n: 1, at: iso(-20) }, '303@cccccccccccc': { n: 5, at: iso(-300) } },
    [{ at: iso(-70), pr: 301, reviewer: 'terra' }, { at: iso(-40), pr: 302, reviewer: 'claude-acp' }, { at: iso(-400), pr: 303, reviewer: 'claude-acp' }]);
  // The two reviewers the mix gives work to here: one answered today, the other's provider answered twice with an overload.
  const [busy, fine] = ['terra', 'claude-acp'] as const;
  const io = { store: fileReviewLedgerStore(u.root), policy: loadReviewStagePolicy().policy! };
  for (const [i, [reviewer, min, reviewed]] of ([[fine, -40, true], [busy, -30, false], [busy, -10, false]] as const).entries()) {
    const run = { pr: 320 + i, head: 'a'.repeat(40), actor: 'REVIEW-LOOP', via: 'review-loop' as const };
    requestReview(io, run, at(min));
    recordReviewResult(io, { ...run, reviewer, reviewed, verdict: reviewed ? 'warn' : null, overload: !reviewed, failed: !reviewed, failureReason: reviewed ? null : 'at capacity' }, at(min));
  }
  await u.tc(0, REVIEW_JAM);
  const row = u.rows(':stage-jam:review:')[0];
  if (row?.actor !== 'REVIEW-LOOP' || !row.id.includes(':review-held@')) return fail('REVIEW: TC writes the review-held row to REVIEW-LOOP', row);
  const h = u.hook('REVIEW-LOOP', 1);
  if (h.pulled.length !== 1 || h.pulled[0]!.lever !== 'reviewer-swap' || !h.pulled[0]!.why.startsWith(`${busy} out for`)) return fail('REVIEW: the overloaded reviewer is swapped out', h);
  const pol = (() => { const p = (parseYaml(readFileSync(join(REPO, 'graphs/loop-agents/review-loop/agent.yaml'), 'utf8')) as { policies: Record<string, number> }).policies; return reviewLoopPolicy(k => p[k]!); })();
  const out = [...overloadedNow(readReviewLoopState(home), pol, at(2))];
  if (JSON.stringify(out) !== JSON.stringify([busy])) return fail('REVIEW: the loop\'s own overload rule now excludes it', out);
  await u.tc(20, REVIEW_OK);
  if (u.rows(':stage-jam:review:')[0]?.status !== 'verified') return fail('REVIEW: verified when held drops', u.rows(':stage-jam:review:')[0]);
  // no reviewer failure in the hour → the lever fails → TC
  const v = universe(ctx, 'review-none');
  seedReview(v.root, { '311@dddddddddddd': { n: 2, at: iso(-200) } }, [{ at: iso(-210), pr: 311, reviewer: 'terra' }]);
  await v.tc(0, REVIEW_JAM);
  const hv = v.hook('REVIEW-LOOP', 1);
  if (hv.pulled.length || hv.handedUp[0]?.to !== 'TC' || !hv.handedUp[0]!.why.includes('no reviewer failed in the hour')) return fail('REVIEW: no failure → TC', hv);
  ctx.recorder.event('rx-lever-review', { why: h.pulled[0]!.why, overloaded: out });
  return null;
}

const canaryTick = (over: Partial<SubTick>): SubTick => ({ ageMin: 87, kpiOk: true, kpiLine: 'canary_fail_to_rollback_minutes 0 분 (목표 ≤ 10) 충족', acted: 0, cadence: 'event', unansweredEventAgeMin: 14, answerByMin: 6, ...over });

async function canary(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'canary');
  const db = openTriggerRegistry(u.root);
  try { registerTrigger(db, readTriggerDecl(join(REPO, 'graphs/triggers/rail-canary-agent.yaml'), REPO), { now: at(-600) }); } finally { db.close(); }
  // 12-17 13:2x live: last tick 12:13 · installs 12:17 · 12:54 · 13:22 unanswered (the scene's clock: 14 min past the first new one)
  await u.tc(0, OKJ, { 'RAIL-CANARY': canaryTick({}) });
  const row = u.rows(':subcoord:stalled:RAIL-CANARY')[0];
  if (row?.actor !== 'RUN-DOCTOR' || !row.symptom.includes('RELEASE-ROCKET holds its stage') || row.door !== 'relaunch RAIL-CANARY') return fail('CANARY: the stalled row goes to the reviver RUN-DOCTOR (deputy holds the stage)', row);
  const h = u.hook('RUN-DOCTOR', 1);
  if (h.pulled.length !== 1 || h.pulled[0]!.lever !== 'relaunch' || !h.pulled[0]!.why.startsWith('RAIL-CANARY loop re-fired (rail-canary-agent')) return fail('CANARY: RUN-DOCTOR re-fires the canary loop', h);
  const db2 = openTriggerRegistry(u.root);
  let fires: Array<{ status: string; reason: string }> = [];
  try { fires = db2.query('SELECT status, reason FROM graph_trigger_fires WHERE graph_id = ?').all('rail-canary-agent') as typeof fires; } finally { db2.close(); }
  if (fires.length !== 1 || fires[0]!.status !== 'retry-wait' || !fires[0]!.reason.includes('RAIL-CANARY silent')) return fail('CANARY: one registry fire row (retry-wait) for the next registry tick', fires);
  if (u.rows(':subcoord:stalled:RAIL-CANARY')[0]?.status !== 'done') return fail('CANARY: done', null);
  // the canary answers (ticked 1 min ago · no unanswered input) → the TC sweep verifies on subcoord_silent:RAIL-CANARY <= 0
  await u.tc(10, OKJ, { 'RAIL-CANARY': canaryTick({ ageMin: 1, acted: 1, unansweredEventAgeMin: null }) });
  if (u.rows(':subcoord:stalled:RAIL-CANARY')[0]?.status !== 'verified') return fail('CANARY: verified when the canary answers', u.rows(':subcoord:stalled:RAIL-CANARY')[0]);
  // an unregistered trigger (a fresh universe, empty registry) → the lever fails → the subject's super first (superFirstSuccession:
  // RAIL-CANARY's liaison up = OP — the canary is an OP-direct organ, not a TC flow organ · ORG-SUPPLY-UNDER-TC)
  const v = universe(ctx, 'canary-unregistered');
  await v.tc(0, OKJ, { 'RAIL-CANARY': canaryTick({}) });
  const hv = v.hook('RUN-DOCTOR', 1);
  if (hv.pulled.length || hv.handedUp[0]?.to !== 'OP' || !hv.handedUp[0]!.why.includes('re-fire refused')) return fail('CANARY: an unregistered loop → its super OP', hv);
  // r1 m1: the reviver RUN-DOCTOR silent on the same tick is no owner — the canary row goes to the canary's deputy (RELEASE-ROCKET)
  const w = universe(ctx, 'canary-reviver-silent');
  await w.tc(0, OKJ, { 'RAIL-CANARY': canaryTick({}), 'RUN-DOCTOR': { ageMin: 300, kpiOk: true, kpiLine: null, acted: 0, live: false } });
  const wr = w.rows(':subcoord:stalled:RAIL-CANARY')[0];
  if (wr?.actor !== 'RELEASE-ROCKET' || wr.door !== 'deputy hold ⊕ revive RAIL-CANARY') return fail('CANARY: a silent reviver → the row skips it (deputy RELEASE-ROCKET)', wr);
  if (w.rows(':subcoord:stalled:RUN-DOCTOR')[0]?.actor === 'RUN-DOCTOR') return fail('CANARY: the silent reviver never owns its own stall row', w.rows(':subcoord:stalled:RUN-DOCTOR')[0]);
  ctx.recorder.event('rx-lever-canary', { why: h.pulled[0]!.why, fires });
  return null;
}

async function byDesign(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'by-design');
  await u.tc(0, { ...OKJ, pregate_waiting: 9, pregate_desk_steady: 0 }, { 'TRAIN-MANAGER': { ageMin: 2, kpiOk: false, kpiLine: 'lands_per_hour 31 /h (target ≥ 50)', acted: 1 } });
  // ORG-SUPPLY-UNDER-TC (OP 12-18 ⑥): GATE-DESK has its room-request lever now — the desk's demand → GUARDIAN request rows, once
  const g = subRxTick({ stateRoot: u.root, actor: 'GATE-DESK', now: at(1), levers: { 'gate-room-request': gateRoomRequestLever({ scaleTick: () => ({ requested: [{ lane: 'pregate', slots: 2 }], pending: 1 }) }) } });
  if (g.pulled.length !== 1 || g.pulled[0]!.lever !== 'gate-room-request' || !g.pulled[0]!.why.includes('pregate +2')) return fail('ROOM: GATE-DESK asks GUARDIAN for room once', g);
  const t = u.hook('TRAIN-MANAGER', 1);
  const off = u.rows(':subcoord:off-phase:TRAIN-MANAGER@')[0];
  if (off?.status !== 'carded' || !off.no_act_door?.includes('code defect')) return fail('BY-DESIGN: off-phase structural card', { t, off });
  ctx.recorder.event('rx-lever-by-design', { gate: g.pulled[0]!.why, off: off.why });
  return null;
}

async function noAuthority(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'no-auth');
  await u.tc(0, OKJ, { 'RAIL-CANARY': canaryTick({}) });
  const shipped = loadRxLeverPolicy();
  const policy = { ...shipped, levers: { ...shipped.levers, 'RUN-DOCTOR': { 'subcoord-stalled': { lever: 'relaunch', authority: 'brain-swap' } } } };
  const h = subRxTick({ stateRoot: u.root, actor: 'RUN-DOCTOR', now: at(1), levers: liveLevers('RUN-DOCTOR', u.root), policy });
  if (h.pulled.length || h.handedUp[0]?.to !== 'OP' || !h.handedUp[0]!.why.includes('no authority')) return fail('NO-AUTH: → the canary super OP · lever 0', h);
  const db = openTriggerRegistry(u.root);
  try { const n = (db.query('SELECT COUNT(*) AS n FROM graph_trigger_fires').get() as { n: number }).n; if (n) return fail('NO-AUTH: registry untouched', n); } finally { db.close(); }
  ctx.recorder.event('rx-lever-no-auth', { why: h.handedUp[0]!.why });
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const s of [land, landFail, landHeld, review, canary, byDesign, noAuthority]) { const r = await s(ctx); if (r) return r; }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TC-RX-LEVERS', title: 'TC 처방 → 지렛대 셋(착지 수리 레인 · 리뷰어 교체 · 루프 재기동) → verify — 기본 · 실패 → 상향 · 설계상 지렛대 없음 · 권한 없음 · RAIL-CANARY 실측 엣지', run: scene },
];
