// OP-PHASE-LEDGER — the test universe synthesis (literal expectations · OPS-RULES 11: numbers below are written out, never read
// from the product's constants). One temp state root per test · the shipped graphs/policies/op-phase.yaml and the shipped
// guardian / train-manager / gate-desk / dsp / judge-butler / brd agent.yaml phase blocks · LLM 0 · no mail out (the incident kit writes into the temp root).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTestStateRoot } from '../../nexus/paths.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { deciderTargets, decideSet, divergingActors, parseLedger, proposalRow, proposalStats, renderShow, showReport, type ObservedRow, type PhaseRow } from './index.js';
import {
  adoptCalibration, appendRow, measuredOf, requestRecovery, resolveRecovery, cosTick, liveActive, liveAgentDefs, liveCaps, liveFastFromPhase, livePhasePolicy, liveTargetsInForce, liveVerdicts, phaseLedgerPath, phaseTickBegin,
  liveDeciderTargets, phasePolicies, readRows, resourcePlanRow, runDryrunJob, signResourcePlans, standingTargets,
} from './live.js';
import { calibrate, capacityBottleneck, suppressedByRecentReject } from './calibrate.js';
import { routeCalibration } from './delegate.js';
import { liveFastWindow } from '../stage-slots/live.js';

const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const MIN = 60_000; // 출처: 내부 문서 `OP-PHASE` §5 (one minute in ms · unit)
const iso = (min: number): string => new Date(T0 + min * MIN).toISOString(); // 출처: 내부 문서 `OP-PHASE` §6

test('failed subscriber capacity overrides on-target; zero denominator, age-only and missing keys retain their bounds', () => {
  const policy = livePhasePolicy();
  const sub = { actor: 'REVIEW-LOOP', agentId: 'review-loop', knobs: {}, capacity: {} };
  const cap = (executed: number, failed: number, age: number): PhaseRow => ({ v: 1, id: 'cap', type: 'capacity', at: iso(0), by: 'REVIEW-LOOP', why: '', actor: 'REVIEW-LOOP', phase: 'NORMAL', fields: { executed, failed, queue_age_min: age }, knobs: {} });
  expect(capacityBottleneck([cap(7, 7, 397)], [sub], policy, { 'REVIEW-LOOP': { scale_queue_age_target_min: 10 } })).toEqual({ stage: 'review', owner: 'REVIEW-LOOP', from: 'capacity REVIEW-LOOP failed 7/7' });
  const { active } = liveActive(root, T0);
  const defs = liveAgentDefs(policy);
  const out = calibrate({ policy, active, rows: [cap(7, 7, 397)], subs: defs.subs, bases: defs.bases, verdicts: [{ at: iso(0), verdict: 'on-target', lands: 10, greens: 5 }], now: new Date(T0), sources: { verdicts: 'v', ledger: 'l' }, sim: () => ({ lands: 10, greens: 5, util: { judge: 0.8 }, readyEmpty: 0 }) });
  expect(out.row.bottleneck).toEqual({ stage: 'review', owner: 'REVIEW-LOOP', from: 'capacity REVIEW-LOOP failed 7/7' });
  expect(capacityBottleneck([cap(0, 0, 0)], [sub], policy, { 'REVIEW-LOOP': { scale_queue_age_target_min: 10 } })).toBeNull();
  expect(capacityBottleneck([cap(0, 0, 397)], [sub], policy, { 'REVIEW-LOOP': { scale_queue_age_target_min: 10 } })).toEqual({ stage: 'review', owner: 'REVIEW-LOOP', from: 'capacity REVIEW-LOOP queue_age 397m/10m' });
  expect(capacityBottleneck([cap(7, 7, 397)], [sub], { ...policy, calibration: { ...policy.calibration, capacityFailRatio: undefined, queueAgeXTarget: undefined } }, { 'REVIEW-LOOP': { scale_queue_age_target_min: 10 } })).toBeNull();
});

test('shortfall landing must not be traded away for a simulated green gain', () => {
  const original = livePhasePolicy();
  const policy = { ...original, simKnobs: original.simKnobs.filter(k => k.owner === 'BRD' && k.knob === 'evidence_cmd_share') };
  const { active } = liveActive(root, T0);
  const defs = liveAgentDefs(policy);
  const base = defs.bases.BRD!.evidence_cmd_share!;
  const out = calibrate({ policy, active: { ...active, targets: { landsPerHour: 20, greensPerHour: 10 } }, rows: [], subs: defs.subs, bases: defs.bases,
    verdicts: [{ at: iso(0), verdict: 'on-target', lands: 5, greens: 10 }], now: new Date(T0), sources: { verdicts: 'v', ledger: 'l' },
    sim: patch => ({ lands: (patch.evidenceShare ?? 0) > base ? 9 : 10, greens: (patch.evidenceShare ?? 0) > base ? 10 : 1, util: {}, readyEmpty: 0 }) });
  expect(out.row.diff).toEqual({});
});

test('same diff rejected two hours ago stays suppressed at +3%, but +30% reopens it', () => {
  const policy = livePhasePolicy();
  const sig = 'NORMAL|BRD.evidence_cmd_share=0.8';
  const rec: PhaseRow = { v: 1, id: 'old', type: 'calibration', at: iso(0), by: 'COS', why: '', decision: 'recommended', phase: 'NORMAL', diff: { BRD: { evidence_cmd_share: { from: 0.7, to: 0.8 } } } };
  const reject: PhaseRow = { v: 1, id: 'reject', type: 'calibration', at: iso(1), by: 'OP', why: '', decision: 'refused', phase: 'NORMAL', of: 'old' };
  expect(suppressedByRecentReject([rec, reject], sig, { current: 10.3, at: () => 10 }, new Date(T0 + 121 * MIN), policy)).toBe(true);
  expect(suppressedByRecentReject([rec, reject], sig, { current: 13, at: () => 10 }, new Date(T0 + 121 * MIN), policy)).toBe(false);
});
let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'op-phase-')); setTestStateRoot(root); });
afterEach(() => { setTestStateRoot(null); rmSync(root, { recursive: true, force: true }); });

const rows = (): PhaseRow[] => parseLedger(readFileSync(phaseLedgerPath(root), 'utf8'));
const set = (phase: string, extra: Partial<Parameters<typeof decideSet>[0]> = {}, at = T0) => {
  const policy = livePhasePolicy();
  const r = decideSet({ phase, budgets: {}, by: 'OP', why: '대표: 가속해 주세요', ...extra }, policy, standingTargets(), liveCaps(policy), new Date(at));
  if (r.row) appendRow(root, r.row);
  return r;
};
const verdicts = (list: readonly [number, string, number, number][]): void => {
  mkdirSync(join(root, 'loops'), { recursive: true });
  writeFileSync(join(root, 'loops', 'throughput-controller.jsonl'), list.map(([t, verdict, lands, greens]) => JSON.stringify({ at: new Date(t).toISOString(), verdict, lands, greens })).join('\n') + '\n');
};
const stageSlots = (landCap: number, waitP50: number): void => { // 출처: 내부 문서 `OP-PHASE` §6
  mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
  writeFileSync(join(root, 'loop-agents', 'guardian', 'stage-slots.json'), JSON.stringify({ at: new Date(T0).toISOString(), stages: { land: { cap: landCap, kpi: { waitP50 }, lane: { open: [{ host: 'gate-a', room: 3 }, { host: 'gate-b', room: 2 }] } }, review: { kpi: { waitP50: 7 } } } })); // 출처: 내부 문서 `OP-PHASE` §6
};

describe('shipped policy and phase blocks', () => {
  test('six phases · calibrator COS · decider OP · seven subscribers', () => {
    const p = livePhasePolicy();
    expect(Object.keys(p.phases)).toEqual(['NORMAL', 'ACCEL', 'SURGE', 'MAINT', 'BUDGET-TIGHT', 'RECOVERY']);
    expect(p.recovery).toEqual({ autoEnter: true, windowMin: 30, requester: 'RUN-DOCTOR', notify: 'OP' }); // 출처: 내부 문서 `OP-PHASE` §6
    expect([p.calibrator, p.decider, p.resource.planner, p.resource.signer]).toEqual(['COS', 'OP', 'RES-PLANNER', 'GUARDIAN']);
    const defs = liveAgentDefs(p);
    expect(defs.errors).toEqual([]);
    expect(defs.subs.map(s => s.actor).sort()).toEqual(['BRD', 'DSP', 'GATE-DESK', 'GUARDIAN', 'JUDGE-BUTLER', 'REVIEW-LOOP', 'TRAIN-MANAGER']);
    expect(defs.subs.find(s => s.actor === 'TRAIN-MANAGER')!.knobs.pins_active_max).toEqual({ NORMAL: 4, ACCEL: 6, SURGE: 8, MAINT: 2, 'BUDGET-TIGHT': 4, RECOVERY: 2 }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(defs.subs.find(s => s.actor === 'DSP')!.knobs.max_per_tick).toEqual({ NORMAL: 7, ACCEL: 10, SURGE: 12, MAINT: 3, 'BUDGET-TIGHT': 4, RECOVERY: 2 }); // 출처: graphs/loop-agents/dsp/agent.yaml (OP-PHASE.md §6 ACCEL 산출 손잡이 한 단계 · sim_knobs max 12)
    expect(defs.subs.find(s => s.actor === 'JUDGE-BUTLER')!.knobs.desk_submit_per_tick).toEqual({ NORMAL: 40, ACCEL: 60, SURGE: 80, MAINT: 10, 'BUDGET-TIGHT': 20, RECOVERY: 20 }); // 출처: graphs/loop-agents/judge-butler/agent.yaml (구독 확장 — v4 뒤 e4_runs_per_tick 는 손잡이 아님)
    expect(defs.subs.find(s => s.actor === 'BRD')!.knobs.ready_cells_min).toEqual({ NORMAL: 20, ACCEL: 25, SURGE: 30, MAINT: 10, 'BUDGET-TIGHT': 15, RECOVERY: 10 }); // 출처: graphs/loop-agents/brd/agent.yaml (기본 20 = 상시 lands/h · sim_knobs step 5 · SURGE 목표 착지 30)
  });
  test('budget caps come from the human files', () => {
    const caps = liveCaps(livePhasePolicy());
    expect(caps.or_usd_day!.value).toBe(300); // 출처: 내부 문서 `OP-PHASE` §6
    expect(caps.vm_krw_month!.value).toBe(5600000); // 출처: graphs/policies/res-budget.yaml monthly_cap_krw (CEO 12-19)

    expect(caps.hands_usd_day!.value).toBe(1200); // 출처: burst-actuators.yaml hand_pool.budget_usd_per_day · 대표 12-10 21:0x 상향
  });
});

describe('NORMAL → ACCEL → budget refusal → until passes → NORMAL', () => {
  test('the whole arc on one ledger', () => {
    expect(liveActive(root, T0).active.phase).toBe('NORMAL');
    const a = set('ACCEL', { land: 20, green: 10, budgets: { or_usd_day: 300 }, untilMs: T0 + 120 * MIN }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(a.ok).toBe(true);
    const on = liveActive(root, T0 + 1 * MIN).active; // 출처: 내부 문서 `OP-PHASE` §6
    expect([on.phase, on.fast, on.targets.landsPerHour, on.targets.greensPerHour, on.until]).toEqual(['ACCEL', true, 20, 10, iso(120)]);
    expect(liveTargetsInForce({ landsPerHour: 1, greensPerHour: 1 }, root, T0 + 1 * MIN)).toEqual({ landsPerHour: 20, greensPerHour: 10 }); // 출처: 내부 문서 `OP-PHASE` §6
    // FAST is the phase now: the allocator's window opens with ACCEL and ends at its until
    expect(liveFastFromPhase(root, T0 + 1 * MIN)!.until).toBe(iso(120)); // 출처: 내부 문서 `OP-PHASE` §6
    expect(liveFastWindow(root, T0 + 1 * MIN, () => 1)!.until).toBe(T0 + 120 * MIN); // 출처: 내부 문서 `OP-PHASE` §6

    const refused = set('SURGE', { budgets: { or_usd_day: 500 } }, T0 + 2 * MIN); // 출처: 내부 문서 `OP-PHASE` §6
    expect(refused.ok).toBe(false);
    expect(rows().at(-1)!.type).toBe('refusal');
    expect(liveActive(root, T0 + 3 * MIN).active.phase).toBe('ACCEL'); // the refused phase is NOT set // 출처: 내부 문서 `OP-PHASE` §6

    const after = liveActive(root, T0 + 121 * MIN); // 출처: 내부 문서 `OP-PHASE` §6
    expect(after.active.phase).toBe('NORMAL');
    expect(rows().filter(r => r.type === 'expired').length).toBe(1);
    liveActive(root, T0 + 122 * MIN); // 출처: 내부 문서 `OP-PHASE` §6
    expect(rows().filter(r => r.type === 'expired').length).toBe(1); // once
    expect(liveFastFromPhase(root, T0 + 122 * MIN)).toBeNull(); // 출처: 내부 문서 `OP-PHASE` §6
  });
  test('PHASE-ACCEL-EXPIRY-SILENT: a read past until records the expiry; repair off stays silent', () => {
    set('ACCEL', { land: 20, green: 10, budgets: { or_usd_day: 300 }, untilMs: T0 + 120 * MIN });
    const before = phasePolicies('GATE-DESK', null, root, T0 + 1 * MIN).scale_slots_max;
    const judgeBefore = phasePolicies('JUDGE-BUTLER', null, root, T0 + 1 * MIN).scale_max_parallel;
    expect([before, judgeBefore]).toEqual([27, 12]);
    const previous = process.env.ELANOUS_PHASE_EXPIRY_SILENT;
    process.env.ELANOUS_PHASE_EXPIRY_SILENT = '1';
    try {
      const quiet = phasePolicies('GATE-DESK', null, root, T0 + 121 * MIN);
      expect(quiet.scale_slots_max).toBe(8);
      expect(phasePolicies('JUDGE-BUTLER', null, root, T0 + 121 * MIN).scale_max_parallel).toBe(8);
      expect(rows().some(r => r.type === 'expired' || r.type === 'expiry-warning')).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_PHASE_EXPIRY_SILENT;
      else process.env.ELANOUS_PHASE_EXPIRY_SILENT = previous;
    }
    const after = phasePolicies('GATE-DESK', null, root, T0 + 121 * MIN);
    expect(after.scale_slots_max).toBe(8);
    expect(phasePolicies('JUDGE-BUTLER', null, root, T0 + 121 * MIN).scale_max_parallel).toBe(8);
    const written = rows();
    expect(written.filter(r => r.type === 'expired').length).toBe(1);
    expect(written.some(r => r.type === 'expiry-warning')).toBe(true);
    const card = written.find((r): r is Extract<PhaseRow, { type: 'op-card' }> => r.type === 'op-card');
    expect(card).toBeDefined();
    expect(card?.mailId).toEqual(expect.any(Number));
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const mail = store.findByProvenanceKey(card!.key);
      expect(mail?.id).toBe(Number(card!.mailId));
      expect(mail?.to).toBe(livePhasePolicy().decider);
    } finally { store.close(); }
    phasePolicies('GATE-DESK', null, root, T0 + 122 * MIN);
    expect(rows().filter(r => r.type === 'expired').length).toBe(1);
    expect(rows().filter(r => r.type === 'op-card').length).toBe(1);
  });
  test('PHASE-ACCEL-EXPIRY-SILENT: liveActive expiry warning delivers OP mail via stub without lock re-entry and dedupes', () => {
    set('ACCEL', { land: 20, green: 10, budgets: { or_usd_day: 300 }, untilMs: T0 + 120 * MIN });
    const sent: Array<{ key: string; to: string; body: string; decision: boolean }> = [];
    const mail = (m: { key: string; to: string; body: string; decision: boolean }) => {
      sent.push(m);
      return 77;
    };
    const res1 = liveActive(root, T0 + 121 * MIN, { write: false, mail });
    expect(res1.active.phase).toBe('NORMAL');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(livePhasePolicy().decider);
    expect(sent[0]!.decision).toBe(false);
    expect(sent[0]!.key).toBe(`op-phase-expiry:ACCEL:${new Date(T0 + 120 * MIN).toISOString()}`);
    const card = rows().find((r): r is Extract<PhaseRow, { type: 'op-card' }> => r.type === 'op-card');
    expect(card?.mailId).toBe(77);
    liveActive(root, T0 + 122 * MIN, { write: false, mail });
    expect(sent).toHaveLength(1);
  });
  test('until is cut at the phase max (ACCEL 1700 h)', () => { // 출처: 내부 문서 `OP-PHASE` §6
    const r = set('ACCEL', { untilMs: T0 + 1701 * 60 * MIN }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(r.ok && r.clamped).toBe(true);
    expect(r.ok && r.row.until).toBe(iso(1700 * 60));
  });
});

describe('subscribers converge and publish capacity (observed within 10 minutes)', () => { // 출처: 내부 문서 `OP-PHASE` §6
  test('TRAIN-MANAGER ticks with the ACCEL knobs · one observed ⊕ capacity row · no duplicate inside every_min', () => {
    stageSlots(8, 5);
    // LAND-CAPACITY-AUTOSCALE ①: the land stage's demand = the land graph's own row (last-tick.json demand), not the guardian's waitP50
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'last-tick.json'), JSON.stringify({ demand: { queue: 22, queueAgeMin: 94, running: 16, executed: 3, failed: 1 } })); // 출처: 12-02 07:18Z tick (22 «tick budget spent») · 이 PR 합성
    verdicts([[T0 - 30 * MIN, 'land-slots', 9, 4]]); // 출처: 내부 문서 `OP-PHASE` §6
    set('ACCEL', { untilMs: T0 + 120 * MIN }); // 출처: 내부 문서 `OP-PHASE` §6
    const base = { pins_active_max: 4, pin_ttl_min: 120, cooldown_min: 30, max_per_tick: 3 }; // 출처: 내부 문서 `OP-PHASE` §6
    const h = phaseTickBegin('TRAIN-MANAGER', base, { stateRoot: root, now: new Date(T0 + 4 * MIN) }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(h.policies).toEqual({ pins_active_max: 6, pin_ttl_min: 90, cooldown_min: 15, max_per_tick: 3 }); // 출처: 내부 문서 `OP-PHASE` §6
    h.finish();
    const obs = rows().filter(r => r.type === 'observed') as ObservedRow[];
    expect(obs.length).toBe(1);
    expect(obs[0]!.ok).toBe(true);
    expect(obs[0]!.knobs.pins_active_max).toEqual({ want: 6, actual: 6, base: 4 }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(Date.parse(obs[0]!.at) - Date.parse(rows().find(r => r.type === 'desired')!.at)).toBeLessThanOrEqual(10 * MIN); // 출처: 내부 문서 `OP-PHASE` §6
    const cap = rows().find(r => r.type === 'capacity');
    expect(cap && cap.type === 'capacity' && cap.fields).toEqual({ rate_per_h: 9, room: 8, queue: 22, queue_age_min: 94 }); // 출처: 내부 문서 `OP-PHASE` §6 ⊕ LAND-CAPACITY-AUTOSCALE ①
    phaseTickBegin('TRAIN-MANAGER', base, { stateRoot: root, now: new Date(T0 + 6 * MIN) }).finish(); // 출처: 내부 문서 `OP-PHASE` §6
    expect(rows().filter(r => r.type === 'observed').length).toBe(1);
    phaseTickBegin('TRAIN-MANAGER', base, { stateRoot: root, now: new Date(T0 + 15 * MIN) }).finish(); // 출처: 내부 문서 `OP-PHASE` §6
    expect(rows().filter(r => r.type === 'observed').length).toBe(2);
  });
  test('GUARDIAN capacity sums the lane room · a non-subscriber gets its own policies and writes nothing', () => {
    stageSlots(8, 5);
    phaseTickBegin('GUARDIAN', { scale_headroom: 0.6, scale_ratio: 2, proposal_every_min: 60 }, { stateRoot: root, now: new Date(T0) }).finish(); // 출처: 내부 문서 `OP-PHASE` §6
    const cap = rows().find(r => r.type === 'capacity');
    expect(cap && cap.type === 'capacity' && cap.fields).toEqual({ room: 5, ceiling: 8, rate_per_h: null }); // 출처: 내부 문서 `OP-PHASE` §6 · rate_per_h = verdict 없음(이 합성) → null · PIPELINE-RNR: no queue (demand has one writer — the stage A)
    const before = rows().length;
    const h = phaseTickBegin('RAIL-CANARY', { confirm_reads: 2, watch_window_min: 30 }, { stateRoot: root, now: new Date(T0) }); // 출처: graphs/loop-agents/rail-canary/agent.yaml policies — phase: 블록 없는 비구독자 (구독 6은 GUARDIAN·GATE-DESK·TRAIN-MANAGER·DSP·JUDGE-BUTLER·BRD)
    expect([h.sub, h.policies]).toEqual([null, { confirm_reads: 2, watch_window_min: 30 }]);
    h.finish();
    expect(rows().length).toBe(before);
  });
  test('COS observation: three diverging observed rows → the actor is named', () => {
    const o = (i: number): ObservedRow => ({ v: 1, id: `o${i}`, type: 'observed', at: new Date(T0 + i * MIN).toISOString(), by: 'GUARDIAN', why: '', actor: 'GUARDIAN', phase: 'ACCEL', desiredId: 'd1', knobs: { scale_headroom: { want: 0.75, actual: 0.6, base: 0.6 } }, ok: false }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(divergingActors([o(1), o(2)], 3)).toEqual([]);
    expect(divergingActors([o(1), o(2), o(3)], 3)).toEqual([{ actor: 'GUARDIAN', desiredId: 'd1', knobs: ['scale_headroom 0.6≠0.75'], since: iso(1) }]);
  });
});

describe('calibration — FAST opened, lands unchanged, judge waits → COS names the judge', () => {
  const synth = () => {
    set('ACCEL', { land: 20, green: 10, untilMs: T0 + 240 * MIN }, T0); // 출처: 내부 문서 `OP-PHASE` §6
    // before ACCEL: land-slots 8/h · after: still 8/h and the hourly verdict moved to the judge (green-judge)
    verdicts([[T0 - 50 * MIN, 'land-slots', 8, 3], [T0 - 20 * MIN, 'land-slots', 8, 3], [T0 + 20 * MIN, 'green-judge', 8, 3], [T0 + 50 * MIN, 'green-judge', 8, 2]]); // 출처: 내부 문서 `OP-PHASE` §6
  };
  test('effect «효과 없음» · bottleneck judge → v4 best plan picks GATE-DESK/evidence-cmd knob and excludes e4_runs_per_tick (sim-world · seeds 1–5)', () => {
    synth();
    const { policy, active, rows: rs } = liveActive(root, T0 + 60 * MIN); // 출처: 내부 문서 `OP-PHASE` §6
    const defs = liveAgentDefs(policy);
    const out = calibrate({ policy, active, rows: rs, subs: defs.subs, bases: defs.bases, verdicts: [
      { at: new Date(T0 - 50 * MIN).toISOString(), verdict: 'land-slots', lands: 8, greens: 3 }, { at: new Date(T0 - 20 * MIN).toISOString(), verdict: 'land-slots', lands: 8, greens: 3 }, // 출처: 내부 문서 `OP-PHASE` §6
      { at: new Date(T0 + 20 * MIN).toISOString(), verdict: 'green-judge', lands: 8, greens: 3 }, { at: new Date(T0 + 50 * MIN).toISOString(), verdict: 'green-judge', lands: 8, greens: 2 }], // 출처: 내부 문서 `OP-PHASE` §6
      now: new Date(T0 + 60 * MIN), sources: { verdicts: 'v', ledger: 'l' } }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(out.row.by).toBe('COS');
    expect(out.row.effect!.verdict).toBe('no-effect');
    expect(out.row.effect!.deltaPct).toBe(0);
    expect(out.row.bottleneck).toEqual({ stage: 'judge', owner: 'JUDGE-BUTLER', from: 'verdict green-judge' });
    // OP-PHASE-CALIBRATE-V4-KNOBS: e4_runs_per_tick (in-tick livelock risk) must NEVER appear in candidates or diff
    expect(out.row.plans!.some(p => p.name.includes('e4_runs_per_tick') || p.knobs['JUDGE-BUTLER']?.e4_runs_per_tick !== undefined)).toBe(false);
    expect(out.row.diff!['JUDGE-BUTLER']?.e4_runs_per_tick).toBeUndefined();
    const v4DiffKeys = Object.entries(out.row.diff ?? {}).flatMap(([a, kv]) => Object.keys(kv).map(k => `${a}.${k}`));
    expect(v4DiffKeys.length).toBeGreaterThan(0);
    expect(v4DiffKeys.every(k => ['GATE-DESK.scale_slots_max', 'GATE-DESK.prio_shift_e4_evidence', 'BRD.evidence_cmd_share'].includes(k))).toBe(true);
    const best = out.row.plans!.find(p => p.name === out.row.best)!;
    const now = out.row.plans!.find(p => p.name === '결정값(지금)')!;
    expect(best.seeds).toEqual([1, 2, 3, 4, 5]);
    expect(best.greens.mean).toBeGreaterThan(now.greens.mean);
    expect(out.row.facts!.some(f => f.name.startsWith('세계 맞춤 judgeAutoShare'))).toBe(true);
    expect(out.row.facts!.find(f => f.name === '자원 계획(서명)')!.value.startsWith('⚠ 서명된 자원 계획 없음')).toBe(true);
    expect(out.table).toContain('eln phase calibrate --adopt');
  });
  test('OP-PHASE-CALIBRATE-V4-KNOBS: signed resource plan unlocks GATE-DESK.scale_slots_max up to cap while keeping e4_runs_per_tick excluded even if proposed', () => {
    stageSlots(8, 5);
    set('NORMAL', { land: 20, green: 10 }, T0); // 출처: 내부 문서 `OP-PHASE` §6
    const plan = resourcePlanRow(root, new Date(T0 + 1 * MIN)); // 출처: 내부 문서 `OP-PHASE` §6
    const bumpedPlan = { ...plan, plans: { ...plan.plans, NORMAL: { ...plan.plans.NORMAL, 'GATE-DESK': { scale_slots_max: 16 } } } }; // 출처: 내부 문서 `OP-PHASE` §6
    appendRow(root, bumpedPlan);
    signResourcePlans(root, new Date(T0 + 2 * MIN)); // 출처: 내부 문서 `OP-PHASE` §6
    // Even if a stale proposal tries to raise JUDGE-BUTLER.e4_runs_per_tick, calibrate drops it
    appendRow(root, { v: 1, id: 'proposal-stale-e4', type: 'proposal', at: new Date(T0 + 3 * MIN).toISOString(), by: 'JUDGE-BUTLER', why: 'stale v3 proposal', actor: 'JUDGE-BUTLER', phase: 'NORMAL', knobs: { e4_runs_per_tick: 7 }, evidence: {} }); // 출처: 내부 문서 `OP-PHASE` §6
    const { policy, active, rows: rs } = liveActive(root, T0 + 10 * MIN); // 출처: 내부 문서 `OP-PHASE` §6
    const defs = liveAgentDefs(policy);
    const out = calibrate({ policy, active, rows: rs, subs: defs.subs, bases: defs.bases, verdicts: [
      { at: new Date(T0 + 5 * MIN).toISOString(), verdict: 'green-judge', lands: 8, greens: 2 }], now: new Date(T0 + 10 * MIN), sources: { verdicts: 'v', ledger: 'l' } }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(out.row.plans!.some(p => p.name.includes('GATE-DESK.scale_slots_max'))).toBe(true);
    const deskShifts = out.row.plans!.flatMap(p => p.knobs['GATE-DESK']?.prio_shift_e4_evidence ?? []);
    expect(deskShifts).toContain(-2); // Source: GATE-DESK agent.yaml SURGE preset.
    expect(deskShifts.every(shift => shift >= -2)).toBe(true); // Source: GATE-DESK agent.yaml SURGE preset.
    const scheduling = { ...out.row, best: 'Earlier E4', diff: { 'GATE-DESK': { prio_shift_e4_evidence: { from: 0, to: -2 } } } }; // Source: GATE-DESK agent.yaml NORMAL and SURGE presets.
    const route = (to: number) => routeCalibration({
      ...scheduling, diff: { 'GATE-DESK': { prio_shift_e4_evidence: { from: 0, to } } },
    }, rs, policy, active, { lands: 8, greens: 2 }, T0 + 10 * MIN); // Source: synthetic verdict above.
    expect(route(-2).kind).toBe('delegate'); // Source: GATE-DESK agent.yaml SURGE preset.
    expect(route(-3).kind).toBe('op'); // Source: one step past the GATE-DESK SURGE preset.

    expect(out.row.plans!.some(p => p.name.includes('e4_runs_per_tick') || p.knobs['JUDGE-BUTLER']?.e4_runs_per_tick !== undefined)).toBe(false);
    expect(out.row.diff!['JUDGE-BUTLER']?.e4_runs_per_tick).toBeUndefined();
    const v4DiffKeys = Object.entries(out.row.diff ?? {}).flatMap(([a, kv]) => Object.keys(kv).map(k => `${a}.${k}`));
    expect(v4DiffKeys.every(k => ['GATE-DESK.scale_slots_max', 'GATE-DESK.prio_shift_e4_evidence', 'BRD.evidence_cmd_share'].includes(k))).toBe(true);
  });
  test('v4: COS tick submits (fire & forget) → the job runs apart → the next tick collects → OP adopts → desired with knobs', async () => {
    synth();
    const spawned: string[] = [];
    const t1 = cosTick(root, new Date(T0 + 60 * MIN), { spawnJob: k => spawned.push(k) }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(t1.submitted).toBe(spawned[0]!);
    expect(rows().filter(r => r.type === 'calibration').length).toBe(0); // the tick never ran the sim
    const t1b = cosTick(root, new Date(T0 + 61 * MIN), { spawnJob: k => spawned.push(k) }); // 출처: 내부 문서 `OP-PHASE` §6
    expect([t1b.submitted, spawned.length]).toEqual([null, 1]); // same launchKey → no second job
    await runDryrunJob(root, spawned[0]!, new Date(T0 + 62 * MIN)); // 출처: 내부 문서 `OP-PHASE` §6
    const t2 = cosTick(root, new Date(T0 + 70 * MIN), { spawnJob: k => spawned.push(k) }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(t2.collected.length).toBe(1);
    const recId = t2.collected[0]!;
    const d = adoptCalibration(root, recId, 'OP', new Date(T0 + 72 * MIN)); // 출처: 내부 문서 `OP-PHASE` §6
    expect([d.phase, d.calibration, d.until]).toEqual(['ACCEL', recId, iso(240)]);
    expect(d.knobs!['JUDGE-BUTLER']?.e4_runs_per_tick).toBeUndefined();
    const adoptedKeys = Object.entries(d.knobs ?? {}).flatMap(([a, kv]) => Object.keys(kv).map(k => `${a}.${k}`));
    expect(adoptedKeys.length).toBeGreaterThan(0);
    expect(adoptedKeys.every(k => ['GATE-DESK.scale_slots_max', 'GATE-DESK.prio_shift_e4_evidence', 'BRD.evidence_cmd_share'].includes(k))).toBe(true);
    expect(rows().filter(r => r.type === 'calibration').map(r => r.type === 'calibration' && r.decision)).toEqual(['recommended', 'approved']);
  });
  test('supervisor proposal rides the next calibration as its own plan · adoption counted', () => {
    synth();
    const { policy, active } = liveActive(root, T0 + 60 * MIN); // 출처: 내부 문서 `OP-PHASE` §6
    const tm = liveAgentDefs(policy).subs.find(s => s.actor === 'TRAIN-MANAGER')!;
    appendRow(root, proposalRow(tm, active.phase, { pins_active_max: 8 }, { churn: 4 }, '핫파일 4줄', new Date(T0 + 55 * MIN))); // 출처: 내부 문서 `OP-PHASE` §6
    expect(() => proposalRow(tm, active.phase, { scale_headroom: 0.9 }, {}, 'x', new Date(T0))).toThrow();
    const { rows: rs } = liveActive(root, T0 + 60 * MIN); // 출처: 내부 문서 `OP-PHASE` §6
    const out = calibrate({ policy, active, rows: rs, subs: liveAgentDefs(policy).subs, bases: liveAgentDefs(policy).bases, verdicts: [{ at: new Date(T0 + 50 * MIN).toISOString(), verdict: 'green-judge', lands: 8, greens: 2 }], now: new Date(T0 + 60 * MIN), sources: { verdicts: 'v', ledger: 'l' } }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(out.row.plans!.some(p => p.name === '감독자 제안 1건')).toBe(true);
    expect(proposalStats(rs, 'TRAIN-MANAGER', 'pins_active_max')).toEqual({ n: 1, adopted: 0 }); // 출처: 내부 문서 `OP-PHASE` §6
  });
});

describe('C안 — RES-PLANNER plan · GUARDIAN signature · COS bound', () => {
  test('a plan is signed on the guardian tick · COS reads the signed caps', () => {
    stageSlots(8, 5);
    set('ACCEL', { untilMs: T0 + 120 * MIN }); // 출처: 내부 문서 `OP-PHASE` §6
    phaseTickBegin('GUARDIAN', { scale_headroom: 0.6, scale_ratio: 2, proposal_every_min: 60 }, { stateRoot: root, now: new Date(T0 + 1 * MIN) }).finish(); // 출처: 내부 문서 `OP-PHASE` §6
    const plan = resourcePlanRow(root, new Date(T0 + 2 * MIN)); // 출처: 내부 문서 `OP-PHASE` §6
    expect(plan.by).toBe('RES-PLANNER');
    expect(plan.plans.ACCEL).toEqual({ GUARDIAN: { scale_headroom: 0.75, scale_ratio: 1.5, proposal_every_min: 30 }, 'GATE-DESK': { scale_slots_max: 27, prio_shift_e4_evidence: -1, prio_shift_sim_scene: 0, prio_shift_phase_dryrun: 0 } }); // 출처: 내부 문서 `OP-PHASE` §6 · GATE-INTAKE §6 (2b) · kind 우선순위(구독 확장) · ACCEL 27 = OP 일급 결정 COS #381654 (12-13)
    expect(plan.capacity['GUARDIAN.room']).toBe(5); // 출처: 내부 문서 `OP-PHASE` §6
    expect(plan.plans.SURGE?.['GATE-DESK']?.scale_slots_max).toBe(27); // OP decision COS #381654
    appendRow(root, plan);
    const sig = signResourcePlans(root, new Date(T0 + 3 * MIN)); // 출처: 내부 문서 `OP-PHASE` §6
    expect(sig.map(s => [s.by, s.of, s.decision])).toEqual([['GUARDIAN', plan.id, 'approved']]);
    expect(signResourcePlans(root, new Date(T0 + 4 * MIN))).toEqual([]); // 출처: 내부 문서 `OP-PHASE` §6
    const { policy, active, rows: rs } = liveActive(root, T0 + 5 * MIN); // 출처: 내부 문서 `OP-PHASE` §6
    const defs = liveAgentDefs(policy);
    const out = calibrate({ policy, active, rows: rs, subs: defs.subs, bases: defs.bases, verdicts: [{ at: new Date(T0).toISOString(), verdict: 'pregate-wait', lands: 6, greens: 2 }], now: new Date(T0 + 5 * MIN), sources: { verdicts: 'v', ledger: 'l' } }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(out.row.facts!.find(f => f.name === '자원 계획(서명)')!.value.startsWith(plan.id)).toBe(true);
    // ACCEL headroom already 0.75 = the signed cap → no GUARDIAN step plan above it
    expect(out.row.plans!.some(p => (p.knobs.GUARDIAN?.scale_headroom ?? 0) > 0.75)).toBe(false);
  });
  test('a second question parses only the rows that are new', () => {
    const row = (id: string, more: object = {}) => ({ v: 1, id, type: 'capacity', at: new Date(T0).toISOString(), ...more });
    mkdirSync(join(root, 'op-phase'), { recursive: true });
    writeFileSync(phaseLedgerPath(root), [row('a'), row('foreign', { v: 2 }), row('b')].map(r => JSON.stringify(r)).join('\n') + '\n');
    const first = readRows(root), parse = JSON.parse, seen: string[] = [];
    expect(first.map(r => (r as { id: string }).id)).toEqual(['a', 'b']);
    first.pop(); // the list belongs to who asked
    appendFileSync(phaseLedgerPath(root), JSON.stringify(row('c')) + '\n');
    JSON.parse = ((text: string, revive?: never) => { seen.push(text); return parse(text, revive); }) as typeof JSON.parse;
    try { expect(readRows(root).map(r => (r as { id: string }).id)).toEqual(['a', 'b', 'c']); } finally { JSON.parse = parse; }
    expect(seen).toEqual([JSON.stringify(row('c'))]);
  });
  test('readRows is torn-line safe', () => {
    mkdirSync(join(root, 'op-phase'), { recursive: true });
    writeFileSync(phaseLedgerPath(root), '{"v":1,"id":"x","type":"desired","at":"2026-12-01T12:00:00.000Z"\n{garbage\n');
    expect(readRows(root)).toEqual([]);
  });
});

describe('RECOVERY — the emergency path (pre-approved · skips COS)', () => {
  test('run doctor surge → RECOVERY at once (30 min) · knobs follow · same cause again = incident only · resolved → NORMAL + retro', () => { // 출처: 내부 문서 `OP-PHASE` §6
    const r = requestRecovery(root, { cause: 'tsc-oom-gate-a', count: 7, hands: ['HAND-3', 'HAND-5'], owner: 'tc', kinds: ['pregate-light'] }, new Date(T0));
    expect(r.desired).not.toBeNull();
    const a = liveActive(root, T0 + 1 * MIN).active; // 출처: 내부 문서 `OP-PHASE` §6
    expect([a.phase, a.by, a.until, a.recovery!.cause, a.recovery!.owner, a.recovery!.kinds]).toEqual(['RECOVERY', 'RUN-DOCTOR', iso(30), 'tsc-oom-gate-a', 'TC', ['pregate-light']]);
    expect(phaseTickBegin('TRAIN-MANAGER', { pins_active_max: 4, pin_ttl_min: 120, cooldown_min: 30 }, { stateRoot: root, now: new Date(T0 + 2 * MIN) }).policies).toEqual({ pins_active_max: 2, pin_ttl_min: 120, cooldown_min: 10 }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(rows().filter(x => x.type === 'calibration').length).toBe(0);
    const again = requestRecovery(root, { cause: 'tsc-oom-gate-a', count: 9, hands: [], owner: 'TC', kinds: [] }, new Date(T0 + 5 * MIN)); // 출처: 내부 문서 `OP-PHASE` §6
    expect(again.desired).toBe(r.desired);
    expect(rows().filter(x => x.type === 'desired').length).toBe(1);
    expect(resolveRecovery(root, 'tsc-oom-gate-a', 'RUN-DOCTOR', 'gate-a tsc 메모리 상한 올림', new Date(T0 + 12 * MIN))).toBe('수습 해제 12분 → NORMAL'); // 출처: 내부 문서 `OP-PHASE` §6
    const n = liveActive(root, T0 + 13 * MIN).active; // 출처: 내부 문서 `OP-PHASE` §6
    expect([n.phase, n.recovery]).toEqual(['NORMAL', null]);
    expect(rows().map(x => x.type)).toEqual(['incident', 'phase-request', 'desired', 'expiry-warning', 'op-card', 'incident', 'resolved', 'desired']);
  });
  test('the window ends by itself → NORMAL with a retro line', () => {
    requestRecovery(root, { cause: 'gh-rate', count: 4, hands: [], owner: 'GUARDIAN', kinds: [] }, new Date(T0));
    expect(liveActive(root, T0 + 31 * MIN).active.phase).toBe('NORMAL'); // 출처: 내부 문서 `OP-PHASE` §6
    const e = rows().find(x => x.type === 'expired')!;
    expect(e.why).toContain('회고: 원인 gh-rate 4건');
  });
});

describe('판정식 — 시험 우주 합성 (칸 OP-PHASE-LEDGER · 0.4.3): 가속 → 감독자 6 observed(10분 안) → 매시 격차 표 → 예산 초과 거부 → 평시', () => {
  test('사람 한 줄 → 원장 1행 → 여섯 주체 수렴 observed ⊕ capacity · show 격차 표 · 상한 초과 거부 · 행 보존', () => {
    stageSlots(8, 5); // 출처: 내부 문서 `OP-PHASE` §6 (GUARDIAN/TRAIN-MANAGER capacity 원천)
    verdicts([[T0 - 30 * MIN, 'accelerate', 9, 4]]); // 측정선 — throughput-controller 판정 행
    // 가속 — 대표 한 줄 → phase 원장 1행
    const a = set('ACCEL', { land: 20, green: 10, budgets: { or_usd_day: 300 }, untilMs: T0 + 120 * MIN }); // 출처: 칸 OP-PHASE-LEDGER 판정식 · 내부 문서 `OP-PHASE` §6
    expect(a.ok).toBe(true);
    const desired = rows().find(r => r.type === 'desired')!;
    const desiredAt = Date.parse(desired.at);
    // 감독자 6 틱 — 수호자·GATE-DESK·DSP·열차 매니저·판정/리뷰·BRD (base = supervisorTick 공용 훅이 넘기는 agent.yaml policies 기본값)
    const bases: Record<string, Record<string, number>> = { // 출처: 각 agent.yaml policies: 블록
      GUARDIAN: { scale_headroom: 0.6, scale_ratio: 2, proposal_every_min: 60 },
      'GATE-DESK': { scale_slots_max: 8 },
      'TRAIN-MANAGER': { pins_active_max: 4, pin_ttl_min: 120, cooldown_min: 30 },
      DSP: { max_per_tick: 7 },
      'JUDGE-BUTLER': { desk_submit_per_tick: 40, sign_every_min: 0 },
      BRD: { ready_cells_min: 20 },
      'REVIEW-LOOP': { max_per_tick: 8, scale_max_parallel: 8 },
    };
    const tick = (min: number): void => { for (const [actor, base] of Object.entries(bases)) phaseTickBegin(actor, base, { stateRoot: root, now: new Date(T0 + min * MIN) }).finish(); };
    tick(4); // 결정 4분 뒤 — 10분 안
    const obs = rows().filter(r => r.type === 'observed') as ObservedRow[];
    expect(obs.map(o => o.actor).sort()).toEqual(['BRD', 'DSP', 'GATE-DESK', 'GUARDIAN', 'JUDGE-BUTLER', 'REVIEW-LOOP', 'TRAIN-MANAGER']); // 감독자 7 observed (구독 확장)
    for (const o of obs) {
      expect(o.ok).toBe(true); // 수렴 — 결정값=실측
      expect(o.phase).toBe('ACCEL');
      expect(Date.parse(o.at) - desiredAt).toBeLessThanOrEqual(10 * MIN); // 10분 안 observed
    }
    // 매시 격차 표 — eln phase show (src/cli/op-phase-cli.ts): 목표 vs 실측 · 손잡이별 격차 · 가장 큰 격차 주인
    const policy = livePhasePolicy();
    const la = liveActive(root, T0 + 5 * MIN);
    const table = renderShow(showReport(la.rows, liveAgentDefs(policy).subs, bases, la.active, measuredOf(liveVerdicts(root)), policy, T0 + 5 * MIN), T0 + 5 * MIN);
    expect(table).toContain('국면 ACCEL'); // 원장 행이 국면을 말한다
    expect(table).toContain('DSP');        // 격차 표에 감독자 6 전원
    expect(table).toContain('JUDGE-BUTLER');
    expect(table).toContain('BRD');
    expect(table).toContain('가장 큰 격차 →'); // 실측 9/20 → 격차 처방
    // 예산 초과 → 거부 — 상한(300)을 넘는 요청은 refusal 행만 남기고 국면은 그대로
    const refused = set('SURGE', { budgets: { or_usd_day: 500 } }, T0 + 6 * MIN); // 출처: 내부 문서 `OP-PHASE` §6 (caps or_usd_day 300)
    expect(refused.ok).toBe(false);
    expect(rows().at(-1)!.type).toBe('refusal');
    expect(liveActive(root, T0 + 7 * MIN).active.phase).toBe('ACCEL'); // 거부된 국면은 미적용
    // 필수: 원장 행 보존 — 이후 행을 더해도 앞선 행은 한 글자도 바뀌지 않는다(append-only)
    const before = rows().map(r => JSON.stringify(r));
    // 평시 복귀 — 대표 한 줄 → 원장 1행 · 감독자 6 재수렴(기본 손잡이)
    const n = set('NORMAL', {}, T0 + 16 * MIN); // 12분 뒤 — observed 중복 아님
    expect(n.ok).toBe(true);
    tick(18);
    const obs2 = rows().filter(r => r.type === 'observed') as ObservedRow[];
    expect(obs2.length).toBe(14); // 7 + 7
    for (const o of obs2.slice(7)) {
      expect(o.phase).toBe('NORMAL');
      expect(o.ok).toBe(true); // 기본 손잡이로 수렴
    }
    expect(rows().slice(0, before.length).map(r => JSON.stringify(r))).toEqual(before); // 보존 실측
    expect(rows().filter(r => r.type === 'desired').length).toBe(2); // 원장 행 보존 — 가속·평시
    expect(rows().filter(r => r.type === 'refusal').length).toBe(1); // 거부 행 보존
  });
});

// PHASE-TARGET-CARRY (QW-1 · 12-18 실측: 목표 작성자 여럿 — OP ACCEL --land 30 06:28Z until 08:28Z 뒤 GUARDIAN KPI-TARGET-CAPACITY 가
// 숫자 없이 ACCEL 재개하며 표준값을 복사 → 목표가 매시 30/50 진동). 결정자(OP)의 마지막 값을 자동 재개가 승계한다 — 값이 무엇이든(시험은
// 표준 50 과 구별되게 30 을 쓴다). 기대값은 리터럴(30 · 10 · 45 · 60 · 50).
describe('PHASE-TARGET-CARRY — an automatic re-open carries the decider targets, never the standing copy', () => {
  test('GUARDIAN re-open without a number carries OP 30 · after the OP window ends the phase in force still reads 30', () => {
    const policy = livePhasePolicy();
    set('ACCEL', { land: 30, green: 10, untilMs: T0 + 120 * MIN });
    const carry = liveDeciderTargets(root);
    expect(carry).toEqual({ landsPerHour: 30, greensPerHour: 10 });
    const g = decideSet({ phase: 'ACCEL', budgets: {}, untilMs: T0 + 167 * MIN, by: 'GUARDIAN', why: 'KPI-TARGET-CAPACITY' }, policy, standingTargets(), liveCaps(policy), new Date(T0 + 47 * MIN), carry);
    expect(g.ok).toBe(true);
    if (!g.ok) return;
    expect(g.row.targets).toEqual({ landsPerHour: 30, greensPerHour: 10 });
    appendRow(root, g.row);
    // 08:32Z 꼴: OP 창(120분) 지난 뒤 GUARDIAN 창 안 — 목표 30 그대로
    expect(liveTargetsInForce(standingTargets(), root, T0 + 125 * MIN)).toEqual({ landsPerHour: 30, greensPerHour: 10 });
  });

  test('a delayed renewal returns and stores the decision made after it was prepared', () => {
    set('ACCEL', { land: 30, green: 12 });
    const renewal = decideSet({ phase: 'ACCEL', budgets: {}, by: 'COS', why: 'Renew', untilMs: T0 + 180 * MIN },
      livePhasePolicy(), standingTargets(), {}, new Date(T0 + MIN), liveDeciderTargets(root));
    if (!renewal.ok) throw new Error(renewal.error);
    expect(renewal.row.targets).toEqual({ landsPerHour: 30, greensPerHour: 12 });
    set('ACCEL', { land: 50, green: 16, untilMs: T0 + 120 * MIN }, T0 + 2 * MIN);
    const saved = appendRow(root, renewal.row);
    expect(saved.targets).toEqual({ landsPerHour: 50, greensPerHour: 16 });
    expect(rows().at(-1)).toEqual(saved);
    expect(liveTargetsInForce(standingTargets(), root, T0 + 120 * MIN)).toEqual(saved.targets);
  });

  test('automatic explicit numbers are refused · the decider takes standing · phase-owned targets are never carried', () => {
    const policy = livePhasePolicy();
    set('ACCEL', { land: 30, green: 10 });
    const carry = deciderTargets(rows(), policy);
    const g = decideSet({ phase: 'ACCEL', land: 45, budgets: {}, by: 'GUARDIAN', why: 'explicit' }, policy, standingTargets(), liveCaps(policy), new Date(T0 + MIN), carry);
    expect(g.ok).toBe(false);
    const op = decideSet({ phase: 'ACCEL', budgets: {}, by: 'OP', why: 'OP without a number' }, policy, standingTargets(), liveCaps(policy), new Date(T0 + MIN), carry);
    expect(op.ok && op.row.targets.landsPerHour).toBe(50);
    const surge = decideSet({ phase: 'SURGE', budgets: {}, by: 'GUARDIAN', why: 'surge' }, policy, standingTargets(), liveCaps(policy), new Date(T0 + MIN), carry);
    expect(surge.ok && surge.row.targets.landsPerHour).toBe(60);
    // OP SURGE (own targets 60) is not a carry source — the earlier OP ACCEL 30 stays the carried number
    set('SURGE', {}, T0 + 2 * MIN);
    expect(deciderTargets(rows(), policy)).toEqual({ landsPerHour: 30, greensPerHour: 10 });
  });

  test('no decider row → null → the standing numbers', () => {
    const policy = livePhasePolicy();
    expect(liveDeciderTargets(root)).toBeNull();
    const g = decideSet({ phase: 'ACCEL', budgets: {}, by: 'GUARDIAN', why: 'KPI-TARGET-CAPACITY' }, policy, standingTargets(), liveCaps(policy), new Date(T0), liveDeciderTargets(root));
    expect(g.ok && g.row.targets.landsPerHour).toBe(50);
  });
});
