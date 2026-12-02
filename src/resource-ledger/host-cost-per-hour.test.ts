import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendHostCostEvent,
  loadHostCostPolicy,
  readHostCostEvents,
  summarizeHostCosts,
} from './host-cost-per-hour.js';

describe('HOST-COST-PER-HOUR', () => {
  test('loads policy YAML with idle duration, idle burn, and unknown-rate fail-closed flags', () => {
    const policy = loadHostCostPolicy();
    expect(policy.cellId).toBe('HOST-COST-PER-HOUR');
    expect(policy.idleAlertDurationMs).toBe(1_800_000);
    expect(policy.failClosedOnUnknownRate).toBe(true);
  });

  test('computes uptime * hourly rate, detects idle cost burn, and persists append-only JSONL ledger', () => {
    const policy = loadHostCostPolicy();
    const dir = mkdtempSync(join(tmpdir(), 'host-cost-per-hour-'));
    const ledgerPath = join(dir, 'host-cost.jsonl');
    const t0 = 1_780_000_000_000;
    const HOUR = 3_600_000; // 출처: SI ms per hour
    try {
      // vm-worker-1: runs 2 hours at $1.20/h (1h busy, 1h idle -> $2.40 total, $1.20 idle -> idle alerts!)
      appendHostCostEvent(ledgerPath, {
        type: 'start',
        hostId: 'vm-worker-1',
        kind: 'vm',
        rateUsdPerHour: 1.2,
        atMs: t0,
      });
      appendHostCostEvent(ledgerPath, {
        type: 'activity',
        hostId: 'vm-worker-1',
        busy: false,
        atMs: t0 + HOUR,
      });

      // vm-worker-2: runs 1 hour busy at $0.50/h then stops cleanly -> $0.50 total, $0 idle, 0 alerts.
      appendHostCostEvent(ledgerPath, {
        type: 'start',
        hostId: 'vm-worker-2',
        kind: 'vm',
        rateUsdPerHour: 0.5,
        atMs: t0,
      });
      appendHostCostEvent(ledgerPath, {
        type: 'stop',
        hostId: 'vm-worker-2',
        atMs: t0 + HOUR,
      });

      const events = readHostCostEvents(ledgerPath);
      const summary = summarizeHostCosts(events, t0 + HOUR * 2, policy);

      const vm1 = summary.rows.find((r) => r.hostId === 'vm-worker-1')!;
      const vm2 = summary.rows.find((r) => r.hostId === 'vm-worker-2')!;

      expect(vm1.uptimeHours).toBe(2);
      expect(vm1.totalCostUsd).toBe(2.4);
      expect(vm1.idleCostUsd).toBe(1.2);
      expect(vm1.alerts.map((a) => a.code)).toContain('idle_duration_exceeded');
      expect(vm1.alerts.map((a) => a.code)).toContain('idle_cost_exceeded');

      expect(vm2.running).toBe(false);
      expect(vm2.totalCostUsd).toBe(0.5);
      expect(vm2.idleCostUsd).toBe(0);
      expect(vm2.alerts).toHaveLength(0);

      expect(summary.totalFleetCostUsd).toBe(2.9);
      expect(summary.totalIdleCostUsd).toBe(1.2);
      expect(summary.hostsWithAlerts).toEqual(['vm-worker-1']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('fails closed on negative rates and flags running hosts with unknown hourly rate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-cost-unknown-'));
    const ledgerPath = join(dir, 'host-cost.jsonl');
    const t0 = 1_785_000_000_000;
    try {
      expect(() =>
        appendHostCostEvent(ledgerPath, {
          type: 'start',
          hostId: 'vm-bad',
          kind: 'vm',
          rateUsdPerHour: -1,
          atMs: t0,
        }),
      ).toThrow('negative');

      appendHostCostEvent(ledgerPath, {
        type: 'start',
        hostId: 'vm-unpriced',
        kind: 'vm',
        rateUsdPerHour: null,
        atMs: t0,
      });
      const summary = summarizeHostCosts(readHostCostEvents(ledgerPath), t0 + 600_000);
      const row = summary.rows[0]!;
      expect(row.rateStatus).toBe('unknown');
      expect(row.totalCostUsd).toBeNull();
      expect(row.alerts.map((a) => a.code)).toEqual(['unknown_rate_running']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
