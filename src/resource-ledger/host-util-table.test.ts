import { describe, expect, test } from 'bun:test';
import {
  buildHostUtilTable,
  loadHostUtilTablePolicy,
  renderHostUtilMarkdownTable,
  renderHostUtilTsvTable,
} from './host-util-table.js';

const BASE_NOW_MS = 1_800_000_000_000;

describe('HOST-UTIL-TABLE-AUTO', () => {
  test('loads declarative YAML policy cleanly', () => {
    const policy = loadHostUtilTablePolicy();
    expect(policy.schema).toBe(1);
    expect(policy.idleLoadRatioThreshold).toBe(0.1);
    expect(policy.idleDurationThresholdMs).toBe(1_800_000);
    expect(policy.highLoadRatioWarn).toBe(0.85);
    expect(policy.podPressureRatioWarn).toBe(0.85);
    expect(policy.staleSampleMaxAgeMs).toBe(300_000);
    expect(policy.failClosedOnMissingMetrics).toBe(true);
  });

  test('classifies overloaded, busy, idle_short, idle_30m, stale, and unmeasured nodes fail-closed', () => {
    const policy = loadHostUtilTablePolicy();
    const report = buildHostUtilTable(
      [
        {
          hostId: 'node-overloaded',
          kind: 'host',
          ncpu: 8,
          load1: 7.5,
          load5: 7.2,
          load15: 7.2,
          podsRunning: 6,
          podsCapacity: 8,
          activeLeases: 4,
          continuousIdleMs: 0,
          measuredAtMs: BASE_NOW_MS - 10_000,
        },
        {
          hostId: 'node-busy-pods',
          kind: 'host',
          ncpu: 16,
          load15: 0.4,
          podsRunning: 2,
          podsCapacity: 8,
          activeLeases: 1,
          continuousIdleMs: 0,
          measuredAtMs: BASE_NOW_MS - 10_000,
        },
        {
          hostId: 'vm-idle-short',
          kind: 'vm',
          ncpu: 4,
          load15: 0.2,
          podsRunning: 0,
          podsCapacity: 4,
          activeLeases: 0,
          continuousIdleMs: policy.idleDurationThresholdMs - 60_000,
          measuredAtMs: BASE_NOW_MS - 10_000,
        },
        {
          hostId: 'vm-idle-30m',
          kind: 'vm',
          ncpu: 4,
          load15: 0.2,
          podsRunning: 0,
          podsCapacity: 4,
          activeLeases: 0,
          continuousIdleMs: policy.idleDurationThresholdMs + 120_000,
          measuredAtMs: BASE_NOW_MS - 10_000,
        },
        {
          hostId: 'vm-stale-sample',
          kind: 'vm',
          ncpu: 4,
          load15: 0.0,
          podsRunning: 0,
          podsCapacity: 4,
          activeLeases: 0,
          continuousIdleMs: policy.idleDurationThresholdMs * 2,
          measuredAtMs: BASE_NOW_MS - policy.staleSampleMaxAgeMs - 5_000,
        },
        {
          hostId: 'node-unmeasured',
          kind: 'host',
          ncpu: 8,
          load15: null,
          podsRunning: null,
          podsCapacity: 8,
          activeLeases: 0,
          continuousIdleMs: policy.idleDurationThresholdMs * 2,
          measuredAtMs: BASE_NOW_MS - 10_000,
        },
      ],
      BASE_NOW_MS,
      { policy },
    );

    const byId = new Map(report.rows.map((r) => [r.hostId, r]));
    expect(byId.get('node-overloaded')?.status).toBe('overloaded');
    expect(byId.get('node-overloaded')?.loadPerCpu).toBe(0.9);
    expect(byId.get('node-overloaded')?.idle30m).toBe(false);

    expect(byId.get('node-busy-pods')?.status).toBe('busy');
    expect(byId.get('node-busy-pods')?.podOccupancyRatio).toBe(0.25);
    expect(byId.get('node-busy-pods')?.idle30m).toBe(false);

    expect(byId.get('vm-idle-short')?.status).toBe('idle_short');
    expect(byId.get('vm-idle-short')?.idle30m).toBe(false);

    expect(byId.get('vm-idle-30m')?.status).toBe('idle_30m');
    expect(byId.get('vm-idle-30m')?.idle30m).toBe(true);

    // Stale telemetry MUST fail closed (never idle_30m)
    expect(byId.get('vm-stale-sample')?.status).toBe('stale');
    expect(byId.get('vm-stale-sample')?.stale).toBe(true);
    expect(byId.get('vm-stale-sample')?.idle30m).toBeNull();

    // Missing load15/podsRunning MUST fail closed (never fabricated 0 or idle_30m)
    expect(byId.get('node-unmeasured')?.status).toBe('unmeasured');
    expect(byId.get('node-unmeasured')?.loadPerCpu).toBeNull();
    expect(byId.get('node-unmeasured')?.idle30m).toBeNull();

    expect(report.summary.idle30mHostIds).toEqual(['vm-idle-30m']);
    expect(report.summary.overloadedHostIds).toEqual(['node-overloaded']);
    expect(report.summary.totalNodes).toBe(6);
    expect(report.summary.hostsCount).toBe(3);
    expect(report.summary.vmsCount).toBe(3);
  });

  test('deduplicates snapshots keeping newest timestamp and renders deterministic Markdown and TSV tables', () => {
    const policy = loadHostUtilTablePolicy();
    const reportA = buildHostUtilTable(
      [
        {
          hostId: 'vm-alpha',
          kind: 'vm',
          ncpu: 4,
          load15: 3.6,
          podsRunning: 4,
          podsCapacity: 4,
          activeLeases: 2,
          continuousIdleMs: 0,
          measuredAtMs: BASE_NOW_MS - 60_000,
        },
        {
          hostId: 'vm-alpha',
          kind: 'vm',
          ncpu: 4,
          load15: 0.2,
          podsRunning: 0,
          podsCapacity: 4,
          activeLeases: 0,
          continuousIdleMs: policy.idleDurationThresholdMs,
          measuredAtMs: BASE_NOW_MS - 5_000,
        },
        {
          hostId: 'node-beta',
          kind: 'host',
          ncpu: 8,
          load15: 4.0,
          podsRunning: 4,
          podsCapacity: 8,
          activeLeases: 3,
          continuousIdleMs: 0,
          measuredAtMs: BASE_NOW_MS - 5_000,
        },
      ],
      BASE_NOW_MS,
      { policy },
    );

    const reportB = buildHostUtilTable(
      [
        {
          hostId: 'node-beta',
          kind: 'host',
          ncpu: 8,
          load15: 4.0,
          podsRunning: 4,
          podsCapacity: 8,
          activeLeases: 3,
          continuousIdleMs: 0,
          measuredAtMs: BASE_NOW_MS - 5_000,
        },
        {
          hostId: 'vm-alpha',
          kind: 'vm',
          ncpu: 4,
          load15: 0.2,
          podsRunning: 0,
          podsCapacity: 4,
          activeLeases: 0,
          continuousIdleMs: policy.idleDurationThresholdMs,
          measuredAtMs: BASE_NOW_MS - 5_000,
        },
      ],
      BASE_NOW_MS,
      { policy },
    );

    expect(reportA.canonicalDigest).toBe(reportB.canonicalDigest);
    expect(reportA.rows.map((r) => r.hostId)).toEqual(['node-beta', 'vm-alpha']);
    expect(reportA.rows[1]?.status).toBe('idle_30m');

    const md = renderHostUtilMarkdownTable(reportA, { policy });
    expect(md).toContain('| host | kind | load15/ncpu | pods | leases | idle_min | idle_30m | status |');
    expect(md).toContain('| vm-alpha | vm | 0.20/4 (0.05) | 0/4 (0%) | 0 | 30m | YES | idle_30m |');
    expect(md).toContain('| node-beta | host | 4.00/8 (0.50) | 4/8 (50%) | 3 | 0m | NO | busy |');
    expect(md).toContain('Summary: nodes=2 (hosts=1, vms=1)');

    const tsv = renderHostUtilTsvTable(reportA, { policy });
    const tsvLines = tsv.split('\n');
    expect(tsvLines[0]).toBe(
      'host\tkind\tload15\tncpu\tload_per_cpu\tpods_running\tpods_capacity\tpod_occupancy\tactive_leases\tidle_min\tidle_30m\tstatus',
    );
    expect(tsvLines[2]).toContain('vm-alpha\tvm\t0.20\t4\t0.05\t0\t4\t0.00\t0\t30m\tYES\tidle_30m');
  });
});
