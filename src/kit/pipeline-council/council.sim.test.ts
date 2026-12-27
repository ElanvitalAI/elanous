// COS-PIPELINE-COUNCIL scenes — the six defects a Claude OP subagent found by hand on 12-10, replayed as synthetic source readings.
// Each scene: one meeting (the real graph graphs/triggers/pipeline-council.yaml through the graph runner · readings file = the sim
// seam) → minutes names the expected stage and its liaison-map owner · plus the ladder (owner → COS → OP) and the fold rules.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import { MINUTE as MIN, chairDecision, evalSignal, foldTable, frontRed, minutesLine, parseCouncilPolicy, prescribe, redLineOf, reviewRx, type CouncilState, type PriorMeeting, type Readings } from './index.js';
import { councilHome, loadCouncil, runCouncilNode, type Io } from './node.js';

const loaded = loadCouncil();
const { policy, owners, deputies } = loaded;
const iso = (now: number, agoMin: number) => new Date(now - agoMin * MIN).toISOString();

function base(now: number): Readings {
  return {
    doctor: { ok: true, value: { metrics: { ready_to_claim_per_hour: 60, 'target:lands_per_hour': 50, review_tick_health: 0, pregate_waiting: 0,
      greens_per_hour: 12, 'target:greens_per_hour': 10, lands_per_hour: 55 } } },
    doctor_state: { ok: true, value: { episodes: [] } },
    fed_kpi: { ok: true, value: { aux: { workNext: 50, claims: 30 }, idleWithWorkHands: 0, stalledHolders: [] } },
    hand_reap: { ok: true, value: { stuck_hands_open: 0, stuck_hand_reap_minutes: 0, heal_success_ratio: 1 } },
    dsp: { ok: true, value: { at: iso(now, 5), kpi: 0 } },
    hand_leases: { ok: true, rows: [] },
    job_capacity: { ok: true, value: { last: { at: iso(now, 5), lanes: [{ lane: 'pregate', oldestAgeMin: 2, room: 20, empty: false }, { lane: 'test-run', oldestAgeMin: 90, room: 24, empty: false }, { lane: 'ta-launch', room: 0, empty: true }] } } },
    situation: { ok: true, value: { at: iso(now, 5), targets: { lands_per_hour: 50, greens_per_hour: 10 }, fleetGoalsDonePerHour: 60, opsInstallLagMin: 10,
      lastInstall: { outcome: 'ok' }, openPrInventory: 80, prAgeP90H: 12, draftStale24h: 0, redFailUntouched4h: 0, pipelineSupplyLagMaxMin: 0 } },
    fleet_lead: { ok: true, value: { at: now - 5 * MIN, fleet_fail_ratio: 0.1 } },
    fleet_ready: { ok: true, value: { at: iso(now, 5), ready: [{ cell: 'C-1' }] } },
    // 출처: 내부 문서 `CONDUCTOR` — fixture shape of guardian stage-slots.json (nonzero caps = green)
    stage_slots: { ok: true, value: { at: iso(now, 5), stages: { review: { cap: 8 }, land: { cap: 9 } } } },
    judge: { ok: true, value: { door: {} } },
    train: { ok: true, rows: [{ at: iso(now, 10), event: 'train.done', landed: [1] }] },
    hq_receipts: { ok: true, ageMin: 5 },
  };
}

type Scene = { name: string; stage: string; owner: string; signal: string; edit: (r: Readings, now: number) => void };
const scenes: Scene[] = [
  { name: '배정 굶주림', stage: 'claim', owner: 'DSP', signal: 'assign_starvation',
    edit: r => { (r.fed_kpi!.value as { aux: unknown }).aux = { workNext: 500, claims: 4 }; } },
  { name: '판정 재의뢰 누락', stage: 'judge', owner: 'REVIEW-LOOP', signal: 'judge_rerequest_missing',
    edit: (r, now) => { (r.judge!.value as { door: unknown }).door = Object.fromEntries([1, 2, 3, 4].map(i => [`CELL-${i}`, { reason: 'no-receipt', at: iso(now, 120) }])); } },
  { name: 'impl 동결', stage: 'impl', owner: 'RUN-DOCTOR', signal: 'impl_freeze',
    edit: (r, now) => { r.hand_leases = { ok: true, rows: [{ cell: 'CELL-1', version: '0.4.24', seat: 'HAND-X', endedAt: null, claimAt: iso(now, 60) }] }; } },
  { name: '손 영수 미도착', stage: 'pregate', owner: 'GATE-DESK', signal: 'hand_receipt_missing',
    edit: r => { r.hq_receipts = { ok: true, ageMin: 240 }; } },
  { name: '빈 열차', stage: 'land', owner: 'TRAIN-MANAGER', signal: 'empty_train',
    edit: (r, now) => { r.train = { ok: true, rows: [5, 15, 25, 35].map(m => ({ at: iso(now, m), event: 'train.done', landed: [], culprits: [], sentBack: [] })) }; } },
  { name: '열차 업그레이드 정지', stage: 'land', owner: 'TRAIN-MANAGER', signal: 'train_upgrade_stall',
    edit: (r, now) => { r.train = { ok: true, rows: [{ at: iso(now, 50), event: 'train.done', landed: [1] }, { at: iso(now, 40), event: 'train.upgrade-drain' }, { at: iso(now, 39), event: 'train.upgrade-handoff' }] }; } },
];

// COUNCIL-STAGES-FLEET-RAIL-CAPACITY (대표 12-21 08:5x) — the four stages the council did not read: fleet · PR inventory · rail · capacity.
type Sit = Record<string, unknown>;
const sit = (r: Readings) => r.situation!.value as Sit;
const stageScenes: Scene[] = [
  { name: '함대 산출 미달', stage: 'fleet', owner: 'FLEET-LEAD', signal: 'fleet_goals_done_per_hour', edit: r => { sit(r).fleetGoalsDonePerHour = 4; } },
  { name: '함대 실패율', stage: 'fleet', owner: 'FLEET-LEAD', signal: 'fleet_fail_ratio', edit: r => { (r.fleet_lead!.value as Sit).fleet_fail_ratio = 0.8; } },
  { name: 'PR 재고 초과', stage: 'inventory', owner: 'TC', signal: 'open_pr_inventory', edit: r => { sit(r).openPrInventory = 312; } },
  { name: 'RED 방치', stage: 'inventory', owner: 'TC', signal: 'red_fail_untouched_4h', edit: r => { sit(r).redFailUntouched4h = 116; } },
  { name: '레일 설치 지연', stage: 'rail', owner: 'RELEASE-ROCKET', signal: 'ops_install_lag_min', edit: r => { sit(r).opsInstallLagMin = 240; } },
  { name: '레일 설치 실패', stage: 'rail', owner: 'RELEASE-ROCKET', signal: 'rail_install_failed', edit: r => { sit(r).lastInstall = { outcome: 'failed' }; } },
  { name: '게이트 room 0', stage: 'capacity', owner: 'TC', signal: 'pool_room_zero',
    edit: r => { ((r.job_capacity!.value as { last: { lanes: Sit[] } }).last.lanes[0]!).room = 0; } },
  { name: '단계 슬롯 0', stage: 'capacity', owner: 'TC', signal: 'stage_slot_zero', edit: r => { (r.stage_slots!.value as { stages: Record<string, Sit> }).stages.review!.cap = 0; } },
];

const verdictsOf = (r: Readings, now: number) => policy.signals.map(s => evalSignal(s, r, now));

describe('pipeline council — policy', () => {
  test('every signal domain is a liaison-map rnr domain (owner = its A · no literal owner in the policy)', () => {
    for (const s of policy.signals) expect(owners[s.domain]).toBeTruthy();
  });
  test('the table lists every declared stage in order; all-green readings → no red stage', () => {
    const now = Date.now();
    const table = foldTable(policy, verdictsOf(base(now), now), owners);
    expect(table.map(r => r.id)).toEqual(['ready', 'claim', 'fleet', 'impl', 'pr', 'inventory', 'review', 'pregate', 'judge', 'land', 'rail', 'capacity']);
    expect(table.filter(r => r.state === 'red')).toEqual([]);
  });
});

describe('pipeline council — fleet · inventory · rail · capacity stages (12-21)', () => {
  for (const sc of stageScenes) {
    test(`${sc.name} → ${sc.stage} red → ${sc.owner}`, () => {
      const now = Date.now();
      const r = base(now); sc.edit(r, now);
      const front = frontRed(foldTable(policy, verdictsOf(r, now), owners))!;
      expect(front.id).toBe(sc.stage);
      expect(front.owner).toBe(sc.owner);
      expect(front.red).toContain(sc.signal);
    });
  }
  test('thresholds come from the KPI owner, not literals — kpi_tree wants and agent.yaml rows resolve at load', () => {
    const want = (id: string) => policy.signals.find(s => s.id === id)!.all[0]!.red;
    expect(want('fleet_goals_done_per_hour').wantResolved).toEqual({ at_least: '$targets.lands_per_hour' });
    expect(want('open_pr_inventory').wantResolved).toEqual({ at_most: 150 });
    expect(typeof (want('ops_install_lag_min').wantResolved as { at_most: unknown }).at_most).toBe('number');
    expect(typeof (want('fleet_fail_ratio').wantResolved as { at_most: unknown }).at_most).toBe('number');
  });
  test('the fleet target follows the live targets row of the same source (50 → 3 turns 4 goals/h green)', () => {
    const now = Date.now();
    const r = base(now); sit(r).fleetGoalsDonePerHour = 4; (sit(r).targets as Sit).lands_per_hour = 3;
    expect(evalSignal(policy.signals.find(s => s.id === 'fleet_goals_done_per_hour')!, r, now).red).toBe(false);
  });
  test('unreadable or stale situation → fleet · inventory · rail read unmeasured (never green, never red)', () => {
    const now = Date.now();
    const gone = base(now); gone.situation = { ok: false, error: 'missing' };
    const stale = base(now); sit(stale).at = iso(now, 600); sit(stale).openPrInventory = 999;
    for (const r of [gone, stale]) {
      const table = foldTable(policy, verdictsOf(r, now), owners);
      expect(table.find(x => x.id === 'inventory')!.state).toBe('unmeasured');
      expect(table.find(x => x.id === 'rail')!.state).toBe('unmeasured');
      expect(table.find(x => x.id === 'fleet')!.state).toBe('unmeasured');
      expect(frontRed(table)).toBeNull();
    }
  });
  test('an unresolved want reads unmeasured, not a default', () => {
    const now = Date.now();
    const sig = policy.signals.find(s => s.id === 'open_pr_inventory')!;
    const blind = { ...sig, all: [{ ...sig.all[0]!, red: { want: 'open_pr_inventory', wantResolved: null } }] };
    const r = base(now); sit(r).openPrInventory = 999;
    expect(evalSignal(blind, r, now).red).toBeNull();
  });
  test('a malformed want is refused at parse', () => {
    const doc = { schema: 'pipeline-council@1', meeting: policy.meeting, ladder: policy.ladder, stages: policy.stages, sources: policy.sources,
      signals: [{ id: 'x', stage: 'fleet', domain: '구현-공급', action: 'a', all: [{ measure: { source: 'situation', path: 'a' }, red: { want: 'Bad Ref!' } }] }],
      doctor_stage_map: {} };
    expect(parseCouncilPolicy(doc).errors).toContain('signal x: want must be <kpi> or <agent>/<kpi>');
  });
});

describe('pipeline council — the six 12-10 scenes (pure fold)', () => {
  for (const sc of scenes) {
    test(`${sc.name} → ${sc.stage} red → ${sc.owner}`, () => {
      const now = Date.now();
      const r = base(now); sc.edit(r, now);
      const table = foldTable(policy, verdictsOf(r, now), owners);
      const front = frontRed(table)!;
      expect(front.id).toBe(sc.stage);
      expect(front.owner).toBe(sc.owner);
      expect(front.red[0]).toBe(sc.signal);
    });
  }
  test('two scenes at once → the front-most stage is prescribed (claim before land)', () => {
    const now = Date.now();
    const r = base(now); scenes[4]!.edit(r, now); scenes[0]!.edit(r, now);
    expect(frontRed(foldTable(policy, verdictsOf(r, now), owners))!.id).toBe('claim');
  });
  test('E7 an unreadable source → its stages read unmeasured (never green, never red)', () => {
    const now = Date.now();
    const r = base(now); r.fed_kpi = { ok: false, error: 'timeout' };
    const table = foldTable(policy, verdictsOf(r, now), owners);
    expect(table.find(x => x.id === 'claim')!.state).toBe('unmeasured');
    expect(table.find(x => x.id === 'impl')!.state).toBe('green');
    r.dsp = { ok: false, error: 'missing' };
    r.hand_leases = { ok: false, error: 'missing' };
    const blind = foldTable(policy, verdictsOf(r, now), owners);
    expect(blind.find(x => x.id === 'claim')!.state).toBe('unmeasured');
    expect(blind.find(x => x.id === 'impl')!.state).toBe('unmeasured');
  });
});

describe('pipeline council — ladder and fold', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const red = base(now); scenes[0]!.edit(red, now);
  const v0 = verdictsOf(red, now);
  const front = frontRed(foldTable(policy, v0, owners))!;
  test('C3 not down → owner → COS (nudge owner ⊕ deputy) → OP → DIRECTOR (joint P0) · autopsy once · green → verified', () => {
    let { state } = prescribe({ rx: [], notices: {} }, policy, front, front.red[0]!, v0, [], now);
    expect(state.rx[0]!.holder).toBe('DSP');
    const steps: string[] = [];
    let autopsies = 0;
    for (let h = 1; h <= 4; h++) {
      const t = now + h * policy.meeting.due_min * MIN;
      const out = reviewRx(state, policy, verdictsOf(red, t), t, deputies);
      state = out.state; autopsies += out.autopsy.length;
      steps.push(...out.actions.map(a => `${a.kind}:${a.to}`));
    }
    expect(steps).toEqual(['mail:COS', 'nudge:DSP', 'nudge:BRD', 'op-card:OP', 'joint-p0:DIRECTOR']);
    expect(state.rx[0]!.status).toBe('escalated');
    expect(autopsies).toBe(1);
    const t = now + 5 * policy.meeting.due_min * MIN;
    const ok = base(t);
    state = reviewRx(state, policy, verdictsOf(ok, t), t, deputies).state;
    expect(state.rx[0]!.status).toBe('verified');
  });
  test('unmeasured ×2 climbs the ladder (first unmeasured holds, second climbs)', () => {
    let { state } = prescribe({ rx: [], notices: {} }, policy, front, front.red[0]!, v0, [], now);
    const blind: Readings = { ...base(now), fed_kpi: { ok: false, error: 'missing' } };
    const t1 = now + policy.meeting.due_min * MIN;
    const r1 = reviewRx(state, policy, verdictsOf(blind, t1), t1, deputies);
    expect(r1.actions).toEqual([]);
    expect(r1.state.rx[0]!.step).toBe(0);
    const t2 = now + 2 * policy.meeting.due_min * MIN;
    const r2 = reviewRx(r1.state, policy, verdictsOf(blind, t2), t2, deputies);
    expect(r2.actions.map(a => `${a.kind}:${a.to}`)).toEqual(['mail:COS', 'nudge:DSP', 'nudge:BRD']);
    expect(r2.state.rx[0]!.step).toBe(1);
  });
  test('improving but red → held one meeting on the same step', () => {
    let { state } = prescribe({ rx: [], notices: {} }, policy, front, front.red[0]!, v0, [], now);
    const t = now + policy.meeting.due_min * MIN;
    const better = base(t); (better.fed_kpi!.value as { aux: unknown }).aux = { workNext: 200, claims: 4 };
    const out = reviewRx(state, policy, verdictsOf(better, t), t);
    expect(out.actions).toEqual([]);
    expect(out.state.rx[0]!.history.at(-1)!.event).toBe('hold');
    state = out.state;
  });
  test('E8 an open doctor episode on the mapped stage → fold (no second prescription) · an open council Rx → fold', () => {
    const land = base(now); scenes[4]!.edit(land, now);
    const vl = verdictsOf(land, now);
    const fl = frontRed(foldTable(policy, vl, owners))!;
    expect(prescribe({ rx: [], notices: {} }, policy, fl, fl.red[0]!, vl, ['land'], now).folded).toBe('doctor:land');
    const first = prescribe({ rx: [], notices: {} } as CouncilState, policy, front, front.red[0]!, v0, [], now);
    expect(prescribe(first.state, policy, front, front.red[0]!, v0, [], now).opened).toBeNull();
  });
});

describe('pipeline council — one meeting through the real graph (U1)', () => {
  const roots: string[] = [];
  afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
  for (const sc of scenes) {
    test(`graph run · ${sc.name} → minutes names ${sc.stage} → ${sc.owner}`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'council-'));
      roots.push(root);
      const history = join(root, 'loop-agents', 'bottleneck-doctor');
      mkdirSync(history, { recursive: true });
      writeFileSync(join(history, 'state.json'), JSON.stringify({ episodes: [{ stage: sc.stage, state: 'open' }] }));
      const now = Date.now();
      const r = base(now); sc.edit(r, now);
      r.doctor_state = { ok: true, value: { episodes: [{ stage: sc.stage, state: 'open' }] } };
      const file = join(root, 'readings.json');
      writeFileSync(file, JSON.stringify(r));
      const result = await runGraph(resolve(import.meta.dir, '../../../graphs/triggers/pipeline-council.yaml'), {
        input: { vars: { stateRoot: root, readingsFile: file } }, deps: { root }, pinChildUniverse: true, quiet: true,
      } as never);
      expect((result as { status: string }).status).toBe('done');
      const rows = readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      expect(rows).toHaveLength(1);
      expect(rows[0].signal).toBe(sc.signal);
      expect(rows[0].owner).toBe(sc.owner);
      const rx = readFileSync(join(councilHome(root), 'rx.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      expect(rx[0]).toMatchObject({ kind: 'rx', actor: sc.owner, stage: sc.stage, status: 'open' });
    }, 60_000);
  }
});

describe('pipeline council — the stage table through the real graph (COUNCIL-ACTS-NOT-WORDS)', () => {
  // The signals are all green in both runs: only the measured stage table differs.
  test.each([[true, 1], [false, 0]])('graph run · signals green, pregate red = %p → %i act', async (red, count) => {
    const root = mkdtempSync(join(tmpdir(), 'council-table-'));
    try {
      const now = Date.now(), file = join(root, 'readings.json');
      writeFileSync(file, JSON.stringify(base(now)));
      mkdirSync(join(root, 'stage-capacity'), { recursive: true });
      const row = (id: string, owner: string, lever: string, isRed: boolean) => ({ id, label: id, owner, lever, action: lever, red: isRed, below: isRed, value: 23, target: 50, queue: 21, queueNeed: 5, queueAgeMin: 30, starved: false, why: '23 of 50' });
      writeFileSync(join(root, 'stage-capacity/latest.json'), JSON.stringify({ at: new Date(now).toISOString(), verdict: { front: red ? 'pregate' : null }, organs: [], requests: [], rates: {}, aux: {},
        stages: [row('pregate', 'GATE-DESK', 'gate-room-request', red), row('land', 'TRAIN-MANAGER', 'land-repair-lane', false)] }));
      const result = await runGraph(resolve(import.meta.dir, '../../../graphs/triggers/pipeline-council.yaml'), {
        input: { vars: { stateRoot: root, readingsFile: file } }, deps: { root }, pinChildUniverse: true, quiet: true } as never);
      expect((result as { status: string }).status).toBe('done');
      const acts = existsSync(join(councilHome(root), 'acts.jsonl')) ? readFileSync(join(councilHome(root), 'acts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
      expect(acts).toHaveLength(count);
      if (red) expect(acts[0]).toMatchObject({ stage: 'pregate', owner: 'GATE-DESK', kind: 'door', act: 'gate-room-request' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
});

describe('pipeline council — node ops (in-process io)', () => {
  test('E7 an unreadable source → one notice to COS per day', async () => {
    const root = mkdtempSync(join(tmpdir(), 'council-io-'));
    try {
      const posts: string[] = [];
      const now = Date.now();
      const io: Io = { readSources: async () => ({ ...base(now), fed_kpi: { ok: false, error: 'timeout' } }), post: (_r, key, to) => { posts.push(`${to}:${key}`); },
        capacity: () => [], now: () => now };
      mkdirSync(join(root, 'cos'), { recursive: true });
      const ctx = { nodeInput: { operation: 'gather' }, input: { vars: { stateRoot: root } }, outputs: {} };
      await runCouncilNode(ctx, io, loaded);
      await runCouncilNode(ctx, io, loaded);
      expect(posts.filter(p => p.startsWith('COS:council:unreadable:fed_kpi'))).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('pipeline council — December throughput replays', () => {
  const now = Date.parse('2026-12-14T00:16:00Z');
  test('12-14 00:16Z: stopped review with no waiting entries outranks 1 land/h', () => {
    const r = base(now);
    Object.assign((r.doctor!.value as { metrics: object }).metrics, {
      review_tick_health: 43, review_waiting: 0, review_held_prs: 4, lands_per_hour: 1,
    });
    const metrics = (r.doctor!.value as { metrics: Record<string, number> }).metrics;
    metrics.review_tick_health = 0; // The historical observation misclassified the stopped loop.
    expect(frontRed(foldTable(policy, verdictsOf(r, now), owners))?.red[0]).toBe('lands_per_hour');
    metrics.review_tick_health = 43;
    expect(frontRed(foldTable(policy, verdictsOf(r, now), owners))?.red[0]).toBe('review_tick_health');
    scenes[0]!.edit(r, now); // A concurrent upstream red must not mask the corrected review signal.
    expect(frontRed(foldTable(policy, verdictsOf(r, now), owners))?.red[0]).toBe('review_tick_health');
  });

  test('12-13: always-red ready without demand yields to the stalled test-run queue', () => {
    const at = Date.parse('2026-12-13T16:30:00Z');
    const r = base(at);
    Object.assign((r.doctor!.value as { metrics: object }).metrics, {
      ready_to_claim_per_hour: 4, idle_with_work: 0, claim_requests_unanswered: 0,
      test_run_queued_not_running: 21, lands_per_hour: 1,
    });
    r.job_capacity = { ok: true, value: { last: { at: iso(at, 0), lanes: [{ lane: 'test-run', oldestAgeMin: 44, queued: 148, running: 0 }] } } };
    expect(frontRed(foldTable(policy, verdictsOf(r, at), owners))?.red[0]).toBe('test_run_oldest_wait');
  });

  test('binding ready stays eligible and the council skips a stage after the policy number of doctor follow-ups', () => {
    const r = base(now);
    Object.assign((r.doctor!.value as { metrics: object }).metrics, {
      ready_to_claim_per_hour: 4, idle_with_work: 1, lands_per_hour: 1,
    });
    const select = () => frontRed(foldTable(policy, verdictsOf(r, now), owners))?.red[0];
    const misses = policy.selection!.no_improvement_after;
    const episode = { id: 'ready-rx', metric: 'ready_to_claim_per_hour', state: 'ongoing' };
    const doctorState = (count: number) => ({ ok: true, value: {
      episodes: [episode], followUps: { ready_to_claim_per_hour: { episode: episode.id, misses: count } },
    } });
    r.doctor_state = doctorState(misses - 1);
    expect(select()).toBe('ready_to_claim_per_hour');
    r.doctor_state = doctorState(misses);
    expect(select()).toBe('lands_per_hour');
    (r.doctor!.value as { metrics: Record<string, number> }).metrics.lands_per_hour = 55;
    expect(select()).toBe('ready_to_claim_per_hour');
  });
});

describe('COUNCIL-MUST-DECIDE — the same front red twice is one chair line', () => {
  const now = Date.parse('2026-12-19T06:08:00Z');
  const starved = () => { const r = base(now); scenes[0]!.edit(r, now); return r; };
  const line = () => redLineOf(foldTable(policy, verdictsOf(starved(), now), owners));
  const prior = (red: string): PriorMeeting => ({ red });

  test('one meeting of a red decides nothing; the second same red names owner, action, and due', () => {
    const table = foldTable(policy, verdictsOf(starved(), now), owners);
    expect(chairDecision(policy, table, [], now)).toBeNull();
    const decided = chairDecision(policy, table, [prior(line())], now);
    expect(decided).toEqual({
      kind: 'decided', stage: 'claim', signal: 'assign_starvation', owner: 'DSP',
      action: 'Read why eln work next hands out nothing (claim filter · lease · WIP) and assign ready cells to the asking hands',
      due: '2026-12-19T07:08:00.000Z', streak: 2,
      line: 'TC: DSP | Read why eln work next hands out nothing (claim filter · lease · WIP) and assign ready cells to the asking hands | due 2026-12-19T07:08:00.000Z',
    });
    expect(minutesLine(table, decided)).toContain('TC: DSP | ');
    expect(minutesLine(table, decided)).toContain('due 2026-12-19T07:08:00.000Z');
  });

  test('COUNCIL-DECIDE-ACTING-BODY: an owner with no acting body hands the decision on its chain · nobody acting = cannot decide', () => {
    const table = foldTable(policy, verdictsOf(starved(), now), owners);
    const prev = [prior(line())];
    const self = chairDecision(policy, table, prev, now, o => ({ body: o, proxy: false, why: null }));
    expect(self).toMatchObject({ kind: 'decided', owner: 'DSP' });
    expect(self!.line.startsWith('TC: DSP | ')).toBe(true);
    const handed = chairDecision(policy, table, prev, now, () => ({ body: 'TC', proxy: false, why: 'DSP silent' }));
    expect(handed).toMatchObject({ kind: 'decided', owner: 'TC', stage: 'claim' });
    expect(handed!.line.startsWith('TC: TC (DSP → TC: DSP silent) | ')).toBe(true);
    const none = chairDecision(policy, table, prev, now, () => ({ body: 'PROXY', proxy: true, why: 'DSP silent · TC silent' }));
    expect(none).toMatchObject({ kind: 'blocked', owner: '', cardTo: 'OP', streak: 2 });
    expect(none!.line).toBe('cannot decide: no acting body for DSP (DSP silent · TC silent) (claim:assign_starvation x2) — card OP');
  });

  test('a different red in between resets the streak — the repeated line is not two in a row', () => {
    const table = foldTable(policy, verdictsOf(starved(), now), owners);
    expect(chairDecision(policy, table, [prior('land:empty_train'), prior(line())], now)?.streak).toBe(2);
    expect(chairDecision(policy, table, [prior(line()), prior('land:empty_train')], now)).toBeNull();
  });

  test('a green table never forces a decision, and a front red with no owner is one cannot-decide line to OP', () => {
    expect(chairDecision(policy, foldTable(policy, verdictsOf(base(now), now), owners), [prior(line()), prior(line())], now)).toBeNull();
    const table = foldTable(policy, verdictsOf(starved(), now), {});
    const blocked = chairDecision(policy, table, [prior(redLineOf(table))], now);
    expect(blocked).toMatchObject({ kind: 'blocked', stage: 'claim', owner: '', action: '', due: '', cardTo: 'OP', streak: 2 });
    expect(blocked!.line).toBe('cannot decide: no owner for stage claim (claim:assign_starvation x2) — card OP');
  });

  test('the rule is the policy number: three repeats are still one line, and a malformed threshold is refused', () => {
    const table = foldTable(policy, verdictsOf(starved(), now), owners);
    expect(chairDecision(policy, table, [prior(line()), prior(line()), prior(line())], now)?.streak).toBe(2);
    const strict = { ...policy, meeting: { ...policy.meeting, same_red_decide: 3 } };
    expect(chairDecision(strict, table, [prior(line())], now)).toBeNull();
    expect(chairDecision(strict, table, [prior(line()), prior(line())], now)?.streak).toBe(3);
    const { policy: refused, errors } = parseCouncilPolicy(
      { schema: 'pipeline-council@1', meeting: { ...policy.meeting, same_red_decide: 1 } },
    );
    expect(refused).toBeNull();
    expect(errors).toContain('meeting.same_red_decide must be an integer ≥ 2');
  });
});
