import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveDetectionKpi } from './immune-detect-latency-kpi.js';
import { detectionKpi } from '../../../kit/immune/detection-kpi.js';

// Mutation proof: replacing detect − inject with zero makes this real-door scene RED.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd):
// n/a — this change reads evidence; it adds no process lifecycle or recovery action.
test('GOAL-IMMUNE-DETECT-LATENCY-KPI-PROOF: real injection/detection ledger reaches CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-kpi-'));
  try { expect((await proveDetectionKpi(root)).ok).toBe(true); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);

const row = (phase: string, ms: number, extra: Record<string, unknown> = {}) => ({
  phase, at: new Date(ms).toISOString(), drill: 'episode', monkey: 'fault', universe: 'test', ...extra,
});
test('first detection, reinjection, missing detection, invalid clocks and universe separation', () => {
  const report = detectionKpi([
    row('inject', 1000), row('detect', 3500), row('detect', 9000),
    row('inject', 10000), row('detect', 11000), row('inject', 10000),
    row('inject', 20000), row('heal', 22000),
    row('inject', 30000, { drill: 'skew' }), row('detect', 29000, { drill: 'skew' }),
    row('inject', 1000, { universe: 'live' }), row('detect', 1000, { universe: 'live' }),
    row('detect', 1000, { drill: 'orphan' }),
    row('inject', 0, { drill: 'invalid', at: 'bad-time' }),
  ]);
  expect(report.universes.find(r => r.universe === 'test')).toEqual({ universe: 'test', injections: 5,
    // 출처: 내부 문서 `GOAL-IMMUNE-DETECT-LATENCY-KPI` — synthetic arithmetic fixture, not an SLA.
    detected: 2, undetected: 1, invalid: 2, meanMs: 1750, p50Ms: 1000, p95Ms: 2500, maxMs: 2500 });
  expect(report.universes.find(r => r.universe === 'live')?.p50Ms).toBe(0);
  expect(report.universes.find(r => r.universe === 'sim')?.p50Ms).toBeNull();
  expect(report.orphanDetections).toBe(1);
  expect(report.samples[0]?.latencyMs).toBe(2500);
  expect(report.samples[2]?.status).toBe('undetected');
  expect(detectionKpi([]).universes.every(r => r.meanMs === null)).toBe(true);
  expect(() => detectionKpi([{ phase: 'inject' }])).toThrow('Invalid chaos detection evidence');
});
