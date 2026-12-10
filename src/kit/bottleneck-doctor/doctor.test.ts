import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, draft, type Facts } from './index.js';
import { cycle, verify, type Episode, type Ports } from './cycle.js';
import { livePorts, loadDoctor } from './live.js';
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
