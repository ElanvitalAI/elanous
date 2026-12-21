import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadVmBudgetPolicy } from '../kit/budget-meter/vm-monthly-cap.js';
import { loadLeases } from './burst.js';
import {
  applyGatePoolElastic, loadGatePoolElasticPolicy, parseGatePoolElasticPolicy,
  planGatePoolElastic, readGatePoolReceipts, type ElasticHostCandidate,
} from './gate-pool-elastic.js';

const candidates: ElasticHostCandidate[] = [
  { host: 'lan-node-a', kind: 'lan', provider: 'local', cpu: 18, load1: 3.0, freeSlots: 6, ready: true, ratePerHourUsd: 0 },
  { host: 'lan-node-b', kind: 'lan', provider: 'local', cpu: 16, load1: 2.0, freeSlots: 4, ready: true, ratePerHourUsd: 0 },
  { host: 'lan-overloaded', kind: 'lan', provider: 'local', cpu: 16, load1: 15.0, freeSlots: 2, ready: true, ratePerHourUsd: 0 },
  { host: 'cloud-aws-a', kind: 'cloud', provider: 'aws', cpu: 16, load1: 0, freeSlots: 8, ready: true, ratePerHourUsd: 1.14 },
  { host: 'cloud-gcp-a', kind: 'cloud', provider: 'gcp', cpu: 16, load1: 0, freeSlots: 8, ready: true, ratePerHourUsd: 1.35 },
];

describe('GATE-POOL-ELASTIC · policy, local-first -> cloud scaling, budget cap, and drain return', () => {
  test('graphs/policies/gate-pool-elastic.yaml parses cleanly and rejects invalid values', () => {
    const policy = loadGatePoolElasticPolicy();
    expect(policy.owner).toBe('GUARDIAN');
    expect(policy.monthlyBudget.capKrw).toBe(loadVmBudgetPolicy().monthlyCapKrw);
    expect(policy.tiers.local.kinds).toEqual(['local', 'lan']);
    expect(policy.tiers.cloud.providers).toEqual(['aws', 'gcp']);
    expect(() => parseGatePoolElasticPolicy('schema: 1\n')).toThrow('gate-pool-elastic policy');
  });

  test('scales up local surplus hosts first, then spills to cloud hosts within monthly KRW budget cap', () => {
    const policy = loadGatePoolElasticPolicy();
    const rec = planGatePoolElastic({
      policy,
      event: {
        at: '2026-12-01T06:00:00Z',
        queueLength: 76,
        waitMinutes: 25,
        inflight: 3,
        activeGateHosts: ['base-gate-a'],
      },
      candidates,
      activeLeases: [],
      budget: { monthKey: '2026-12', spentUsd: 100 },
    });

    expect(rec.decision).toBe('scale-up');
    expect(rec.withinBudget).toBe(true);
    const enrolled = rec.actions.filter(a => a.kind === 'lease-and-enroll');
    // Local hosts (lan-node-a, lan-node-b) come strictly before cloud hosts (cloud-aws-a, cloud-gcp-a); overloaded host skipped.
    expect(enrolled.map(a => a.host)).toEqual(['lan-node-a', 'lan-node-b', 'cloud-aws-a', 'cloud-gcp-a']);
    expect(enrolled.slice(0, 2).every(a => a.tier === 'local' && a.estUsd === 0)).toBe(true);
    expect(enrolled.slice(2).every(a => a.tier === 'cloud')).toBe(true);
    expect(rec.poolAfter).toContain('lan-node-a');
    expect(rec.poolAfter).toContain('cloud-aws-a');
    expect(rec.monthlySpendAfterUsd).toBeGreaterThan(rec.monthlySpendBeforeUsd);
  });

  test('monthly budget cap blocks cloud burst leases while still allowing free local hosts', () => {
    const policy = loadGatePoolElasticPolicy();
    const capUsd = policy.monthlyBudget.capKrw / policy.monthlyBudget.krwPerUsd;
    const rec = planGatePoolElastic({
      policy,
      event: {
        at: '2026-12-01T06:05:00Z',
        queueLength: 60,
        waitMinutes: 18,
        inflight: 2,
        activeGateHosts: ['base-gate-a'],
      },
      candidates,
      activeLeases: [],
      budget: { monthKey: '2026-12', spentUsd: capUsd - 0.5 },
    });

    expect(rec.withinBudget).toBe(true);
    const enrolled = rec.actions.filter(a => a.kind === 'lease-and-enroll');
    const blocked = rec.actions.filter(a => a.kind === 'budget-blocked');
    expect(enrolled.map(a => a.host)).toEqual(['lan-node-a', 'lan-node-b']);
    expect(blocked.map(a => a.host)).toEqual(['cloud-aws-a', 'cloud-gcp-a']);
    expect(rec.monthlySpendAfterUsd).toBe(rec.monthlySpendBeforeUsd);
  });

  test('applyGatePoolElastic records durable scale-up -> scale-down receipts and returns burst leases on queue=0', () => {
    const root = mkdtempSync(join(tmpdir(), 'gate-pool-elastic-'));
    try {
      const policy = loadGatePoolElasticPolicy();
      const up = applyGatePoolElastic({
        root,
        policy,
        monthKey: '2026-12',
        baseSpentUsd: 50,
        candidates,
        event: {
          at: '2026-12-01T06:00:00Z',
          queueLength: 76,
          waitMinutes: 20,
          inflight: 3,
          activeGateHosts: ['base-gate-a'],
        },
      });
      expect(up.receipt.decision).toBe('scale-up');
      expect(up.state.activeLeases).toHaveLength(4);
      expect(loadLeases(root).filter(l => l.state === 'requested')).toHaveLength(4);

      // Drain to queue=0 after grace window -> cloud leases returned first, then local, pool back to base-gate-a.
      const down = applyGatePoolElastic({
        root,
        policy,
        monthKey: '2026-12',
        candidates,
        event: {
          at: '2026-12-01T06:30:00Z',
          queueLength: 0,
          waitMinutes: 0,
          inflight: 0,
          activeGateHosts: up.state.pool,
          idleSince: '2026-12-01T06:15:00Z',
        },
      });
      expect(down.receipt.decision).toBe('scale-down');
      expect(down.receipt.actions.map(a => a.tier)).toEqual(['cloud', 'cloud', 'local', 'local']);
      expect(down.state.activeLeases).toHaveLength(0);
      expect(down.state.pool).toEqual(['base-gate-a']);
      expect(loadLeases(root).every(l => l.state === 'stopped' || l.state === 'draining')).toBe(true);

      const receipts = readGatePoolReceipts(root);
      expect(receipts).toHaveLength(2);
      expect(receipts.map(r => r.decision)).toEqual(['scale-up', 'scale-down']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
