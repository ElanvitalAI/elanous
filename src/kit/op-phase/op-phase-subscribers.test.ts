// OP-PHASE 구독 확장 (대표 12-01 «가속·숫자 → 국면 · OP 조율 · COS 보정») — the test universe synthesis for the five new subscribers
// (JUDGE-BUTLER · DSP · BRD · REVIEW-LOOP · GATE-DESK kind order): ACCEL set → each ticks with its ACCEL knobs and leaves an
// observed ⊕ capacity row · RECOVERY enters → DSP stops assigning the cause's cells · the butler holds their signs · the desk holds
// the cause's jobs → resolved → all three resume. Literal expectations (OPS-RULES 11: numbers written out, never read from the
// product's constants) · one temp state root per test · no real host names · LLM 0 · no mail out.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTestStateRoot } from '../../nexus/paths.js';
import { decideSet, parseLedger, recoveryCovers, type PhaseRow } from './index.js';
import { appendRow, liveAgentDefs, liveCaps, liveRecoveryHold, livePhasePolicy, phaseLedgerPath, phasePolicies, phaseTickBegin, requestRecovery, resolveRecovery, standingTargets } from './live.js';
import { phaseCard } from '../../loop-agent/v3/supervisor.js';
import { phaseScale } from '../../loop-agent/v3/scale-dispatch.js';
import { dispatchOnce, fileDeskStore, submit, type DeskDeps } from '../gate-desk/index.js';
import { deskKindsShifted, liveDeskPhase, loadJobKinds } from '../gate-desk/live.js';
import { createBody as dspBody, type Cell, type DspDeps, type Hand } from '../../loop-agent/bodies/hand-steward.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import { runTick, type ButlerPorts } from '../../judge-butler/body.js';
import { fileMemory } from '../../judge-butler/memory.js';
import type { PrFacts, ReceiptFacts } from '../../judge-butler/done-when.js';
import type { AgentCard } from '../../loop-agent/card.js';

const T0 = Date.parse('2026-12-02T03:00:00.000Z');
const MIN = 60_000; // 출처: 내부 문서 `OP-PHASE` §5 (one minute in ms · unit)
let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'op-phase-subs-')); setTestStateRoot(root); });
afterEach(() => { setTestStateRoot(null); rmSync(root, { recursive: true, force: true }); });

const rows = (): PhaseRow[] => parseLedger(readFileSync(phaseLedgerPath(root), 'utf8'));
const setPhase = (phase: string, at = T0): void => {
  const policy = livePhasePolicy();
  const r = decideSet({ phase, budgets: {}, by: 'OP', why: '대표: 가속해 주세요' }, policy, standingTargets(), liveCaps(policy), new Date(at));
  if (!r.row) throw new Error(`국면 ${phase} 행 없음`);
  appendRow(root, r.row);
};
const put = (rel: string, body: unknown): void => { const p = join(root, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, JSON.stringify(body)); };

// the shipped base policies (agent.yaml policies:) written out — the overlay starts from these
const BASE: Record<string, Record<string, number>> = {
  'JUDGE-BUTLER': { desk_submit_per_tick: 40, sign_every_min: 0, e4_runs_per_tick: 3 },
  DSP: { max_per_tick: 7, claim_after_hint_min: 10, idle_floor_hands: 3, idle_floor_min: 30, cooldown_min: 45 }, // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
  BRD: { ready_cells_min: 20, turn_every_min: 30, max_per_tick: 1 }, // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
  'REVIEW-LOOP': { max_per_tick: 8, scale_max_parallel: 8, scale_per_host: 4 }, // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
  'GATE-DESK': { scale_slots_max: 8, tick_budget_sec: 30, prio_shift_e4_evidence: 0, prio_shift_sim_scene: 0, prio_shift_phase_dryrun: 0 },
};

describe('shipped phase blocks — seven subscribers', () => {
  test('the five new tables parse (no ⚠) · e4_runs_per_tick is not a butler knob', () => {
    const defs = liveAgentDefs(livePhasePolicy());
    expect(defs.errors).toEqual([]);
    expect(defs.subs.map(s => s.actor).sort()).toEqual(['BRD', 'DSP', 'GATE-DESK', 'GUARDIAN', 'JUDGE-BUTLER', 'REVIEW-LOOP', 'TRAIN-MANAGER']);
    const k = (a: string) => defs.subs.find(s => s.actor === a)!.knobs;
    expect(Object.keys(k('JUDGE-BUTLER')).sort()).toEqual(['desk_submit_per_tick', 'scale_max_parallel', 'sign_every_min']); // PIPELINE-RNR: the judge stage's capacity knob
    expect(k('JUDGE-BUTLER').desk_submit_per_tick).toEqual({ NORMAL: 40, ACCEL: 60, SURGE: 80, MAINT: 10, 'BUDGET-TIGHT': 20, RECOVERY: 20 }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(k('DSP').max_per_tick).toEqual({ NORMAL: 7, ACCEL: 10, SURGE: 12, MAINT: 3, 'BUDGET-TIGHT': 4, RECOVERY: 2 }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(k('BRD').ready_cells_min).toEqual({ NORMAL: 20, ACCEL: 25, SURGE: 30, MAINT: 10, 'BUDGET-TIGHT': 15, RECOVERY: 10 }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(k('REVIEW-LOOP').scale_max_parallel).toEqual({ NORMAL: 8, ACCEL: 12, SURGE: 16, MAINT: 4, 'BUDGET-TIGHT': 4, RECOVERY: 8 }); // 출처: 내부 문서 `OP-PHASE` §6
    expect(k('GATE-DESK').prio_shift_e4_evidence).toEqual({ NORMAL: 0, ACCEL: -1, SURGE: -2, MAINT: 0, 'BUDGET-TIGHT': 0, RECOVERY: 0 }); // 출처: 내부 문서 `OP-PHASE` §6
  });
});

describe('ACCEL → the five tick with ACCEL knobs · observed ⊕ capacity rows', () => {
  test('next tick of each: policies overlaid · one observed (ok) ⊕ one capacity row with the declared fields', () => {
    put('loop-agents/judge-butler/last-tick.json', { kpi: { greensLastHour: 6 } });
    put('loop-agents/judge-butler/last-scale.json', { queued: 26, oldestQueueAgeMin: 41.5, maxParallel: 8 }); // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
    put('loop-agents/dsp/blocked-hands.json', { kpi: { blocked_hands: 2 } });
    put('fed-state/snapshots/situation.json', { readyCells: 19 });
    put('loop-agents/review-loop/last-scale.json', { queued: 60, oldestQueueAgeMin: 12, maxParallel: 12 }); // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
    put('gate-desk/last-scale.json', { lanes: [{ lane: 'test-run', queued: 3, room: 2 }] });
    setPhase('ACCEL');
    const now = new Date(T0 + 2 * MIN);
    const want: Record<string, Record<string, number>> = {
      'JUDGE-BUTLER': { desk_submit_per_tick: 60, sign_every_min: 0, e4_runs_per_tick: 3 },
      DSP: { max_per_tick: 10, claim_after_hint_min: 5, idle_floor_hands: 2, idle_floor_min: 15, cooldown_min: 45 }, // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
      BRD: { ready_cells_min: 25, turn_every_min: 15, max_per_tick: 1 }, // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
      'REVIEW-LOOP': { max_per_tick: 12, scale_max_parallel: 12, scale_per_host: 4 }, // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
      'GATE-DESK': { scale_slots_max: 27, tick_budget_sec: 30, prio_shift_e4_evidence: -1, prio_shift_sim_scene: 0, prio_shift_phase_dryrun: 0 },
    };
    for (const actor of Object.keys(BASE)) {
      const h = phaseTickBegin(actor, BASE[actor]!, { stateRoot: root, now });
      expect([actor, h.policies]).toEqual([actor, want[actor]!]);
      h.finish();
    }
    const obs = rows().filter(r => r.type === 'observed');
    expect(obs.map(r => r.type === 'observed' && [r.actor, r.phase, r.ok]).sort()).toEqual([
      ['BRD', 'ACCEL', true], ['DSP', 'ACCEL', true], ['GATE-DESK', 'ACCEL', true], ['JUDGE-BUTLER', 'ACCEL', true], ['REVIEW-LOOP', 'ACCEL', true]]);
    const cap = Object.fromEntries(rows().filter(r => r.type === 'capacity').map(r => (r.type === 'capacity' ? [r.actor, r.fields] : ['', {}])));
    expect(cap).toEqual({
      'JUDGE-BUTLER': { rate_per_h: 6, queue: 26, queue_age_min: 41.5, ceiling: 8, running: null, executed: null, failed: null }, // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal) · PIPELINE-RNR running/executed/failed(이 합성 last-scale 에 없음 → null)
      DSP: { queue: 2 },
      BRD: { room: 19 },
      'REVIEW-LOOP': { queue: 60, queue_age_min: 12, ceiling: 12, running: null, executed: null, failed: null }, // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
      'GATE-DESK': { queue: 3, room: 2, rate_per_h: null, running: 0, executed: null, failed: null }, // rate_per_h · executed · failed: gate-desk/events.jsonl 없음(이 합성) → null · COS-CALIBRATE-AUTO-ADOPT ⑤ · PIPELINE-RNR
    });
  });
  test('BRD-SUPPLY-PULL-ACTS: ready_to_claim_per_hour_min follows the phase land target (ACCEL --land 30 → 30 · YAML 50 is only the base)', () => {
    const defs = liveAgentDefs(livePhasePolicy());
    expect(defs.subs.find(s => s.actor === 'BRD')!.targets).toEqual({ ready_to_claim_per_hour_min: 'lands_per_hour' });
    const policy = livePhasePolicy();
    const r = decideSet({ phase: 'ACCEL', land: 30, budgets: {}, by: 'OP', why: '대표: 착지 30/h' }, policy, standingTargets(), liveCaps(policy), new Date(T0));
    appendRow(root, r.row!);
    const h = phaseTickBegin('BRD', { ready_cells_min: 20, turn_every_min: 30, max_per_tick: 1, ready_to_claim_per_hour_min: 50 }, { stateRoot: root, now: new Date(T0 + 2 * MIN) });
    expect(h.policies.ready_to_claim_per_hour_min).toBe(30);
    expect(h.policies.ready_cells_min).toBe(25);
    const c = phaseCard({ id: 'brd', rights: { actions: [], maxPerTick: 1, cooldownMin: 30 }, kpi: { name: 'ready_to_claim_per_hour', target: 50, dir: 'at_least', unit: '칸/h' }, escalateAfterMin: 60 } as unknown as AgentCard,
      h.policies, 'ready_to_claim_per_hour_min');
    expect(c.kpi.target).toBe(30);
  });
  test('the runtime card follows too: max_per_tick · cooldown · the KPI target behind $policies', () => {
    const card = { id: 'brd', rights: { actions: [], maxPerTick: 1, cooldownMin: 30 }, kpi: { name: 'ready_cells', target: 20, dir: 'at_least', unit: '칸' }, escalateAfterMin: 60 } as unknown as AgentCard; // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
    const c = phaseCard(card, { max_per_tick: 1, cooldown_min: 30, escalate_after_min: 60, ready_cells_min: 30 }, 'ready_cells_min'); // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
    expect([c.rights.maxPerTick, c.rights.cooldownMin, c.kpi.target, c.escalateAfterMin]).toEqual([1, 30, 30, 60]);
    const d = phaseCard({ ...card, rights: { ...card.rights, maxPerTick: 8 } } as AgentCard, { max_per_tick: 12, cooldown_min: 1 }, null); // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
    expect([d.rights.maxPerTick, d.rights.cooldownMin, d.kpi.target]).toEqual([12, 1, 20]);
  });
  test('REVIEW-LOOP scale-out ceiling: ACCEL 12 · MAINT 4 (per_host never above) · a non-scale_max_parallel ref untouched', () => {
    const scale = { queueAgeTargetMin: 10, maxParallel: 8, perHost: 4, shardBy: 'pr+head' as const, leaseTtlMin: 2 }; // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
    setPhase('ACCEL');
    expect(phaseScale('REVIEW-LOOP', scale, BASE['REVIEW-LOOP']!, root, T0 + MIN)).toEqual({ ...scale, maxParallel: 12 }); // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
    setPhase('MAINT', T0 + 2 * MIN);
    expect(phaseScale('REVIEW-LOOP', { ...scale, perHost: 6 }, BASE['REVIEW-LOOP']!, root, T0 + 3 * MIN)).toEqual({ ...scale, maxParallel: 4, perHost: 4 }); // 출처: 내부 문서 `OP-PHASE` §6 (fixture literal)
    expect(phaseScale('REVIEW-LOOP', scale, { scale_max_parallel: 5 }, root, T0 + 3 * MIN)).toEqual(scale);
    // PIPELINE-RNR-ONE-STREAM: the judge stage's capacity knob is a phase knob now (graphs/contracts/pipeline.yaml judge) — MAINT 4
    expect(phaseScale('JUDGE-BUTLER', scale, { scale_max_parallel: 8 }, root, T0 + 3 * MIN)).toEqual({ ...scale, maxParallel: 4 }); // 출처: 내부 문서 `PIPELINE-RNR` §3
  });
  test('GATE-DESK kind order: ACCEL puts e4-evidence ahead · MAINT puts phase-dryrun first', () => {
    const kinds = loadJobKinds();
    const phaseKinds = new Set(['pregate-light', 'e4-evidence', 'phase-dryrun', 'sim-scene']);
    const order = (pol: Record<string, number>) => [...deskKindsShifted(kinds, pol).kinds.entries()]
      .filter(([id]) => phaseKinds.has(id))
      .sort((a, b) => a[1].priority - b[1].priority || a[0].localeCompare(b[0]))
      .map(([id, k]) => `${id}:${k.priority}`);
    expect(order({})).toEqual(['pregate-light:2', 'e4-evidence:3', 'phase-dryrun:3', 'sim-scene:4']);
    setPhase('ACCEL');
    expect(order(phasePolicies('GATE-DESK', BASE['GATE-DESK']!, root, T0 + MIN))).toEqual(['e4-evidence:2', 'pregate-light:2', 'phase-dryrun:3', 'sim-scene:4']);
    setPhase('MAINT', T0 + 2 * MIN);
    expect(order(phasePolicies('GATE-DESK', BASE['GATE-DESK']!, root, T0 + 3 * MIN))).toEqual(['phase-dryrun:1', 'pregate-light:2', 'e4-evidence:3', 'sim-scene:4']);
  });
});

const SLOW = 30_000; // the incident kit (OP card on RECOVERY entry) writes several files — the default 5 s is too tight on a busy host
describe('RECOVERY → DSP stops · the butler holds · the desk holds → resolved → all resume', () => {
  const enter = (): void => {
    requestRecovery(root, { cause: 'run:e4:oom', count: 6, hands: ['HAND-A', 'HAND-B'], owner: 'TC', kinds: ['sim-scene'], cells: ['CELL-HELD'], prs: [777] }, new Date(T0));
  };
  test('the payload carries the cluster cells · PRs · kinds · hold reads them · lifts on resolve', () => {
    enter();
    const hold = liveRecoveryHold(root, T0 + MIN);
    expect(hold && [hold.cause, hold.owner, [...hold.cells], [...hold.prs], [...hold.kinds]]).toEqual(['run:e4:oom', 'TC', ['CELL-HELD'], [777], ['sim-scene']]);
    expect(recoveryCovers(hold, 'cell-held')).toBe('수습 국면 — 원인 run:e4:oom 의 칸(주인 TC 수리 우선)');
    expect(recoveryCovers(hold, 'CELL-FREE', [777])).toBe('수습 국면 — 원인 run:e4:oom 의 PR #777(주인 TC 수리 우선)');
    expect(recoveryCovers(hold, 'CELL-FREE', [778])).toBe(null);
    expect(resolveRecovery(root, 'run:e4:oom', 'RUN-DOCTOR', 'e4 메모리 상한 올림', new Date(T0 + 9 * MIN))).toBe('수습 해제 9분 → NORMAL');
    expect(liveRecoveryHold(root, T0 + 10 * MIN)).toBe(null);
  }, SLOW);

  test('DSP: the cause\'s cell is not paired (nor assignable) · the other cell is · after resolve both pair', async () => {
    enter();
    const hands: Hand[] = [{ seat: 'HAND-A', state: 'idle', since: T0 - 30 * MIN }, { seat: 'HAND-B', state: 'idle', since: T0 - 20 * MIN }] as Hand[];
    const cells: Cell[] = [
      { id: 'CELL-HELD', title: 'held cell', status: 'yellow', priority: 'P0', paths: [] },
      { id: 'CELL-FREE', title: 'free cell', status: 'yellow', priority: 'P1', paths: [] },
      { id: 'CELL-PR', title: 'cell of the cause pr', status: 'yellow', priority: 'P1', paths: [], openPrs: [] },
    ] as Cell[];
    const deps: DspDeps = {
      readHands: () => hands, readCells: () => ({ version: '0.4.3', cells }), readHints: () => ({}), hint: () => undefined, unhint: () => false,
      modelFor: () => ({ line: 'model fixture', tier: 'mid' }), post: () => null, wake: () => 'no wake',
      readRecovery: (now) => liveRecoveryHold(root, now.getTime()),
    };
    const body = dspBody({ stateRoot: root, card: { id: 'dsp', address: 'DSP' } } as never, deps);
    const pol = { ...BASE.DSP!, claim_hold_min: 45, claim_start_min: 10, blocked_hands_incident_min: 30 };
    const pass = async (min: number) => withPolicies(pol, async () => {
      const ctx = { now: new Date(T0 + min * MIN), state: { acted: {} }, card: { id: 'dsp', address: 'DSP' } } as never;
      const obs = await body.observe(ctx);
      return { obs, plan: body.plan(obs, ctx).map(p => `${p.action} ${p.target}`), ctx };
    });
    const a = await pass(1);
    expect(a.plan).toEqual(['assign CELL-FREE@HAND-A', 'assign CELL-PR@HAND-B']);
    expect(a.obs.facts.filter((f: string) => f.startsWith('수습 국면'))).toEqual(['수습 국면 — 원인 run:e4:oom(주인 TC) 의 준비 칸 1 배정 중지']);
    const forced = await withPolicies(pol, async () => body.actions.assign!.run('CELL-HELD@HAND-B', a.ctx));
    expect(forced).toEqual({ ok: false, line: 'CELL-HELD: 수습 국면 — 원인 run:e4:oom 의 칸(주인 TC 수리 우선) — 배정 중지' });
    resolveRecovery(root, 'run:e4:oom', 'RUN-DOCTOR', '원인 해소', new Date(T0 + 5 * MIN));
    const b = await pass(6);
    expect(b.plan).toEqual(['assign CELL-HELD@HAND-A', 'assign CELL-FREE@HAND-B']);
  }, SLOW);

  test('JUDGE-BUTLER: a sign-ready cell of the cause is not signed (reason in the report) · signed once the hold lifts', async () => {
    enter();
    const H = 'b'.repeat(40);
    const receipt: ReceiptFacts = { head: H, dir: `PREGATE-GREEN/777-${H.slice(0, 12)}-gate-a`, focusedFiles: 1, focused: { pass: 3, fail: 0 }, focusedExit: 0 };
    const pf = new Map([[777, { pr: 777, merged: true, landedHead: H, files: ['src/x.ts', 'src/x.test.ts'], securityFindings: [], receipt,
      binding: { declared: ['CELL-HELD'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } satisfies PrFacts]]);
    let c: any = { id: 'CELL-HELD', status: 'yellow', evidence: '#777', title: 'held cell', updatedAt: '2026-12-02T02:00:00Z' };
    const ports: ButlerPorts = { memory: fileMemory(mkdtempSync(join(root, 'butler-'))), merged: new Set([777]), freshFacts: () => pf, readCell: id => (id === 'CELL-HELD' ? c : null),
      sign: (_id, evidence) => { c = { ...c, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
    const view = (min: number) => ({ now: new Date(T0 + min * MIN), version: '0.4.3', cells: [c], prFacts: pf, holds: [], blocks: [], hands: [], recovery: liveRecoveryHold(root, T0 + min * MIN) });
    const held = await runTick(view(1), ports);
    expect(held.signed).toEqual([]);
    expect(held.notSigned).toEqual([{ cell: 'CELL-HELD', why: '수습 국면 — 원인 run:e4:oom 의 칸(주인 TC 수리 우선) — 서명 보류' }]);
    expect(c.status).toBe('yellow');
    resolveRecovery(root, 'run:e4:oom', 'RUN-DOCTOR', '원인 해소', new Date(T0 + 5 * MIN));
    const after = await runTick(view(6), ports);
    expect(after.signed).toEqual(['CELL-HELD']);
    expect(c.status).toBe('green');
  }, SLOW);

  test('JUDGE-BUTLER sign_every_min (BUDGET-TIGHT 5): a second sign pass inside 5 min waits · after 5 min it signs', async () => {
    const H = 'c'.repeat(40);
    const receipt: ReceiptFacts = { head: H, dir: `PREGATE-GREEN/901-${H.slice(0, 12)}-gate-a`, focusedFiles: 1, focused: { pass: 2, fail: 0 }, focusedExit: 0 };
    const pf = (id: string) => new Map([[901, { pr: 901, merged: true, landedHead: H, files: ['src/y.ts', 'src/y.test.ts'], securityFindings: [], receipt,
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } satisfies PrFacts]]);
    const cells: Record<string, any> = { 'GAP-1': { id: 'GAP-1', status: 'yellow', evidence: '#901', title: 'gap one' }, 'GAP-2': { id: 'GAP-2', status: 'yellow', evidence: '#901', title: 'gap two' } };
    const ports: ButlerPorts = { memory: fileMemory(mkdtempSync(join(root, 'butler-gap-'))), merged: new Set([901]), freshFacts: (cl) => pf(cl.id), readCell: id => cells[id] ?? null,
      sign: (id, evidence) => { cells[id] = { ...cells[id], status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
    const tick = (min: number, ids: string[]) => withPolicies({ sign_every_min: 5 }, () => runTick({ now: new Date(T0 + min * MIN), version: '0.4.3', cells: ids.map(i => cells[i]), prFacts: pf(ids[0]!), holds: [], blocks: [], hands: [] }, ports));
    expect((await tick(0, ['GAP-1'])).signed).toEqual(['GAP-1']);
    const early = await tick(2, ['GAP-2']);
    expect([early.signed, early.notSigned]).toEqual([[], [{ cell: 'GAP-2', why: '서명 틱 간격 5분 안(국면 손잡이 · 마지막 03:00Z)' }]]);
    expect((await tick(5, ['GAP-2'])).signed).toEqual(['GAP-2']);
  }, SLOW);

  test('GATE-DESK: the cause\'s kind · cell · PR jobs stay queued (held count) · the rest launch · after resolve they launch', () => {
    enter();
    const kinds = loadJobKinds();
    const store = fileDeskStore(join(root, 'desk'), () => T0);
    const sub = (kind: string, params: Record<string, string>) => { const o = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, T0); expect(o).toMatchObject({ job: { status: 'queued' } }); };
    sub('e4-evidence', { cell: 'CELL-HELD', version: '0.4.3', build: 'b1' });
    sub('e4-evidence', { cell: 'CELL-FREE', version: '0.4.3', build: 'b1' });
    sub('e4-evidence', { cell: 'CELL-PR', version: '0.4.3', build: 'b1', pr: '777' });
    sub('sim-scene', { world: 'fed-org', scene: 'any-scene', pr: '500', head: 'd'.repeat(12) });
    let pid = 4000;
    const launched: string[] = [];
    const deps = (nowMs: number): DeskDeps => {
      const phase = liveDeskPhase(root, nowMs);
      return { nowMs, runnerHost: 'runner-a', alive: () => true, kill: () => undefined, room: () => [{ host: 'gate-a', free: 8, tags: ['capability:userns'] }],
        launch: (j) => { launched.push(j.params.cell ?? `${j.kind}:${j.params.pr}`); return ++pid; }, held: phase.held };
    };
    const r1 = dispatchOnce(store, kinds, deps(T0 + MIN));
    expect(launched).toEqual(['CELL-FREE']);
    expect(r1.held).toEqual({ 'e4-evidence': 2, 'sim-scene': 1 });
    resolveRecovery(root, 'run:e4:oom', 'RUN-DOCTOR', '원인 해소', new Date(T0 + 5 * MIN));
    const r2 = dispatchOnce(store, kinds, deps(T0 + 6 * MIN));
    expect(launched.slice(1).sort()).toEqual(['CELL-HELD', 'CELL-PR', 'sim-scene:500']);
    expect(r2.held).toBe(undefined);
  }, SLOW);
});
