import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, draft, MINUTE, type Facts } from './index.js';
import { cycle, doctorHome, verify, type Episode, type Ports } from './cycle.js';
import { livePorts, loadDoctor, observe } from './live.js';
import { loadElanLedgerPolicy, readRx, sweepRx } from '../elan-ledger/index.js';

const config = loadDoctor();
const now = Date.parse('2026-12-07T00:36:00Z');
const facts: Facts = { at: now, throughputAt: null, overloadedHosts: [],
  risk: { at: new Date(now).toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} },
  metrics: { idle_with_work: 2, lands_per_hour: 3 } };
const pick = (observation = facts) => decide(observation, config.policy, config.risk, config.targets, config.owners);

test('frontmost red stage wins, using the risk policy owner for idle hands', () => {
  const candidate = pick().candidates[0];
  expect(draft(candidate, now, config.policy)).toMatchObject({
    stage: 'supply', owner: 'DSP', due_at: '2026-12-07T01:06:00.000Z', verify: 'idle_with_work==0', cause_key: 'idle-hands',
  });
  const changed = { ...config.risk, bottlenecks: config.risk.bottlenecks.map(row => row.id === 'idle-hands' ? { ...row, owner: 'FIXTURE' } : row) };
  expect(decide(facts, config.policy, changed, config.targets, config.owners).candidates[0]?.owner).toBe('FIXTURE');
});

test('rank only within the frontmost red stage, using refusal share', () => {
  const observation = { ...facts, metrics: { lands_per_hour: 3 }, risk: { ...facts.risk, sources: {
    land: { ok: true, error: null, raw: null, fields: {}, dists: { refusals: { 'ratchet-preflight': 3, 'merge-conflict': 8 } } },
  } } };
  expect(pick(observation)).toMatchObject({ ignite: false, candidates: [{ cause_key: 'land-merge-conflict', score: 8 / 11 }] });
});

test('an open cause folds into ongoing across fresh cycles without another delivery', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-fold-'));
  try {
    const deliveries: Episode[] = [];
    const ports: Ports = { prescribe: row => { deliveries.push(row); }, settle() {}, notice() {} };
    const candidate = pick().candidates[0];
    const prescription = draft(candidate, now, config.policy);
    expect(cycle(root, facts, candidate, prescription, config.policy, ports).outcome).toBe('prescribed');
    expect(cycle(root, { ...facts, at: now + 60_000 }, candidate, prescription, config.policy, ports).outcome).toBe('ongoing');
    expect(deliveries.map(row => row.owner)).toEqual(['DSP']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unowned red throughput eventually opens one missed-drop card at COS', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-missed-'));
  try {
    const notices: string[] = [];
    const ports: Ports = { prescribe() { throw new Error('unexpected prescription'); }, settle() {},
      notice: (key, to) => { notices.push(`${to}:${key}`); } };
    const observation = { ...facts, throughputAt: 'sample', metrics: { lands_per_hour: 3, 'target:lands_per_hour': 50 } };
    cycle(root, observation, undefined, null, config.policy, ports);
    const next = cycle(root, { ...observation, at: now + 5 * 60_000 }, undefined, null, config.policy, ports);
    const later = cycle(root, { ...observation, at: now + 10 * 60_000 }, undefined, null, config.policy, ports);
    expect(next.kpi.missed_kpi_drops).toBe(1);
    expect(later.kpi.missed_kpi_drops).toBe(1);
    expect(notices).toEqual(['COS:doctor:missed:sample']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('owner storm pauses only that owner and expires without losing future prescriptions', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-storm-'));
  try {
    const deliveries: string[] = [];
    const notices: string[] = [];
    const ports: Ports = { prescribe: row => { deliveries.push(row.cause_key); }, settle() {},
      notice: (_key, to) => { notices.push(to); } };
    const candidate = pick().candidates[0]!;
    const tick = (offset: number, cause: string, owner = 'DSP') => {
      const at = now + offset * 60_000;
      const option = { ...candidate, cause_key: cause, owner };
      return cycle(root, { ...facts, at }, option, draft(option, at, config.policy), config.policy, ports).outcome;
    };
    expect(tick(0, 'first')).toBe('prescribed');
    expect(tick(5, 'second')).toBe('narrowed');
    expect(tick(10, 'second')).toBe('narrowed');
    expect(tick(15, 'second')).toBe('stopped');
    expect(tick(20, 'other-owner', 'BRD')).toBe('prescribed');
    expect(tick(30, 'second')).toBe('stopped');
    expect(tick(35, 'second')).toBe('prescribed');
    expect(deliveries).toEqual(['first', 'other-owner', 'second']);
    expect(notices).toEqual(['COS']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the COS ledger can appear mid-episode without moving an existing commitment', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-ledger-'));
  try {
    const candidate = pick().candidates[0]!;
    cycle(root, facts, candidate, draft(candidate, now, config.policy), config.policy, livePorts(root, now));
    mkdirSync(join(root, 'cos'));
    const path = join(root, 'cos', 'prescriptions.jsonl');
    writeFileSync(path, '');
    const at = now + 31 * 60_000;
    const green = { ...facts, at, metrics: { idle_with_work: 0 } };
    verify(root, green, config.policy, livePorts(root, at));
    expect(readFileSync(path, 'utf8')).toBe('');
    cycle(root, { ...facts, at }, candidate, draft(candidate, at, config.policy), config.policy, livePorts(root, at));
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      issued_by: 'BOTTLENECK-DOCTOR', owner: 'DSP', state: 'open', reminders: 0,
      verify: 'kpi:idle_with_work==0', history: [{ event: 'open', to: 'DSP' }],
      // ELAN-V2 RX-LEDGER: the same line is one kit/elan-ledger Rx
      kind: 'rx', elan: 'BOTTLENECK-DOCTOR', kpi: 'idle_with_work', actor: 'DSP', status: 'open', step: 0,
    });
    expect(readRx(path).map(r => [r.actor, r.kpi, r.status, r.succession.at(-1)])).toEqual([['DSP', 'idle_with_work', 'open', 'DIRECTOR']]);
    expect(sweepRx(readRx(path), new Date(at + 60_000), k => (k === 'idle_with_work' ? 0 : null), loadElanLedgerPolicy()).map(x => x.to)).toEqual(['verified']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed review hold issues a fresh prescription when the same red remains', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-escalate-'));
  try {
    const observation = { ...facts, metrics: { review_held_prs: 27 } };
    const candidate = pick(observation).candidates[0]!;
    const prescription = draft(candidate, now, config.policy)!;
    expect(prescription.cause_key).toBe('review-hold');
    mkdirSync(doctorHome(root), { recursive: true });
    writeFileSync(join(doctorHome(root), 'state.json'), JSON.stringify({
      episodes: [{ ...prescription, id: 'review-hold@fixture', opened: now, checked: now, notified: true,
        hosts: [], state: 'failed', failures: 2 }], sample: null, missed: 0,
    }));
    const deliveries: Episode[] = [];
    const notices: string[] = [];
    const settled: Episode[] = [];
    // ORG-SUPPLY-UNDER-TC: the TC rung fires the stage lever BEFORE its mail (order of the port calls)
    const calls: string[] = [];
    const levers: Array<{ row: Episode; lever: { actor: string; cause: string } }> = [];
    const ports: Ports = { prescribe: row => { deliveries.push(row); calls.push(`mail:${row.owner}`); }, settle: row => { settled.push(row); },
      notice: (key, to) => { notices.push(`${to}:${key}`); },
      tcLever: (row, lever) => { levers.push({ row, lever }); calls.push(`lever:${lever.actor}`); return { ok: true, id: `tc:stage-jam:${row.stage}:${lever.cause}@x` }; } };
    const tick = (at: number) => cycle(root, { ...observation, at }, candidate, prescription, config.policy, ports);
    const at = Date.parse('2026-12-07T01:36:00Z');
    expect(tick(now + MINUTE).outcome).toBe('ongoing');
    expect(deliveries).toHaveLength(0);
    const other = pick().candidates[0]!;
    expect(cycle(root, facts, other, draft(other, now, config.policy), config.policy, ports).outcome).toBe('prescribed');
    expect(tick(at)).toMatchObject({
      outcome: 'escalated', rung: 2, previous_owner: 'REVIEW-LOOP', new_owner: 'REVIEW-LOOP',
      rx: { action: 'Launch a manual repair round for R1 core FAIL PRs and smart-merge clear PRs blocked only by merge conflicts.',
        owner: 'REVIEW-LOOP', deadline_at: '2026-12-07T02:06:00.000Z', signal: 'review_held_prs' },
    });

    const failRung = (opened: number) => {
      const failAt = opened + config.policy.ongoing_min * MINUTE;
      verify(root, { ...observation, at: opened + config.policy.due_min * MINUTE }, config.policy, ports);
      expect(verify(root, { ...observation, at: failAt }, config.policy, ports)).toEqual([]);
      expect(settled.at(-1)).toMatchObject({ state: 'failed', failures: 2 });
      return failAt;
    };
    const third = failRung(at);
    expect(tick(third)).toMatchObject({ outcome: 'escalated', rung: 3, previous_owner: 'REVIEW-LOOP', new_owner: 'TRAIN-MANAGER' });
    const fourth = failRung(third);
    // ORG-SUPPLY-UNDER-TC (지시 12-18 13:3x): rung 4 = TC — the review lever (REVIEW-LOOP reviewer-swap row) fires first, then the mail
    expect(tick(fourth)).toMatchObject({ outcome: 'escalated', rung: 4, previous_owner: 'TRAIN-MANAGER', new_owner: 'TC',
      tc_lever: 'tc:stage-jam:review:review-held@x' });
    expect(levers.map(l => l.lever)).toEqual([{ actor: 'REVIEW-LOOP', cause: 'review-held' }]);
    expect(calls.slice(-2)).toEqual(['lever:REVIEW-LOOP', 'mail:TC']);
    const exhausted = failRung(fourth);
    expect(tick(exhausted)).toMatchObject({ outcome: 'ladder-exhausted', rung: 4 });
    expect(tick(exhausted + MINUTE)).not.toHaveProperty('rx');
    expect(tick(Date.parse('2026-12-08T00:00:00Z')).outcome).toBe('ladder-exhausted');
    // BD-LADDER-EXHAUSTED-ESCALATES: review_held_prs has no primary_kpi owner, so the one request goes to TC (not OP · not an
    // op_causes cause) and the next day adds nothing (the old daily COS ladder-exhausted card is gone).
    expect(notices).toEqual(['TC:doctor:exhausted:review-hold:TC']);
    expect(deliveries.map(row => row.owner)).toEqual(['DSP', 'REVIEW-LOOP', 'TRAIN-MANAGER', 'TC']);
    expect(levers).toHaveLength(1);
    expect(new Set(deliveries.map(row => row.id)).size).toBe(4);
    verify(root, { ...observation, at: exhausted + MINUTE, metrics: { review_held_prs: 0 } }, config.policy, ports);
    expect(settled.at(-1)).toMatchObject({ state: 'verified', rung: 4 });
    expect(tick(Date.parse('2026-12-08T00:01:00Z')).outcome).toBe('prescribed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('receiver tick age outranks review load after main, and missing ticks raise a measurement notice', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-organ-stall-'));
  try {
    const writeTick = (tick: string, age: number) => {
      const path = join(root, 'loop-agents', tick);
      mkdirSync(join(path, '..'), { recursive: true });
      const at = new Date(now - age * MINUTE);
      writeFileSync(path, JSON.stringify({ at: at.toISOString() }));
      utimesSync(path, at, at);
      return path;
    };
    for (const receiver of Object.values(config.policy.receivers ?? {})) writeTick(receiver.tick, 0);
    const judge = config.policy.receivers!['JUDGE-BUTLER']!;
    const metric = 'organ_stalled:JUDGE-BUTLER';
    const read = async (): Promise<Facts> => {
      const observed = await observe(root, now, config, {
        idle: async () => ({ idleWithWork: [], stalledHolders: [] }), env: { ...process.env, LAND_TRAIN_QUEUE: '' },
      });
      return { ...observed, metrics: { ...observed.metrics, review_tick_health: 0, review_held_prs: 22 } };
    };
    expect(pick(await read()).candidates[0]?.cause_key).toBe('review-hold');
    writeTick(judge.tick, 90);
    expect(pick(await read()).candidates[0]?.cause_key).toBe('review-hold');
    const judgePath = writeTick(judge.tick, 180);
    const stalled = await read();
    expect(draft(pick(stalled).candidates[0], now, config.policy)).toMatchObject({
      stage: 'judge', metric, cause_key: metric, owner: 'JUDGE-BUTLER', due_at: '2026-12-07T01:06:00.000Z',
      action: expect.stringContaining('tick-progress'), verify: 'organ_stalled:JUDGE-BUTLER<=90',
    });
    expect(pick({ ...stalled, metrics: { ...stalled.metrics, main_red_not_car: 4 } }).candidates[0]?.metric).toBe('main_red_not_car');
    rmSync(judgePath);
    const missing = await read();
    const candidate = pick(missing).candidates[0];
    expect(candidate?.cause_key).toBe('review-hold');
    expect(missing.metrics[metric]).toBeNull();
    const notices: string[] = [];
    cycle(root, missing, candidate, draft(candidate, now, config.policy), config.policy, {
      prescribe() {}, settle() {}, notice: (key, to) => { notices.push(`${to}:${key}`); },
    });
    expect(notices).toContain('COS:doctor:unobserved:organ_stalled:JUDGE-BUTLER:2026-12-07');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
