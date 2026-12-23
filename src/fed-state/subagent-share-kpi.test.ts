import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetEffectiveInstanceRoot } from '../instance/resolve.js';
import { runFedKpiCli } from './fed-cli.js';
import { computeSubagentSharePromotionKpi, readSubagentSharePromotionKpi } from './subagent-share-kpi.js';

test('computeSubagentSharePromotionKpi computes share, per-level promotion, and over-isolation', () => {
  const k = computeSubagentSharePromotionKpi([
    { level: 'L0', body: 'subagent', escalated: false, usedL3: null },
    { level: 'L0', body: 'subagent', escalated: false, usedL3: null },
    { level: 'L1', body: 'subagent', escalated: true, usedL3: null },
    { level: 'L2b', body: 'subagent', escalated: false, usedL3: null },
    { level: 'L3', body: 'capsule', escalated: false, usedL3: false },
  ]);
  expect(k.subagentSharePct).toBe(80);
  expect(k.subagentShareWarn).toBe(false);
  expect(k.promotionPct).toBe(20);
  expect(k.promotionByLevel.L1).toEqual({ total: 1, measured: 1, unknown: 0, promoted: 1, rate: 1, pct: 100 });
  expect(k.overIsolationPct).toBe(100);
  expect(k.rows).toEqual([
    'subagent share: 80% (4/5 · target >=70% · OK)',
    'promotion rate: 20% (1/5) · L0 0% (0/2) · L1 100% (1/1) · L2b 0% (0/1) · L3 0% (0/1)',
    'over-isolation rate: 100% (1/1 L3)',
  ]);
});

test('readSubagentSharePromotionKpi separates missing, corrupt, no-L3, and below-target states', () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-share-kpi-'));
  try {
    expect(readSubagentSharePromotionKpi(root).rows).toEqual([
      'subagent share: UNMEASURED (0 jobs · target >=70%)',
      'promotion rate: UNMEASURED (0 jobs)',
      'over-isolation rate: n/a (0 L3 jobs)',
    ]);

    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'scheduler-ledger.json'), '{bad json');
    expect(readSubagentSharePromotionKpi(root).rows).toEqual([
      'subagent share: UNMEASURED (scheduler ledger unreadable · target >=70%)',
      'promotion rate: UNMEASURED (scheduler ledger unreadable)',
      'over-isolation rate: UNMEASURED (scheduler ledger unreadable)',
    ]);

    writeFileSync(join(dir, 'scheduler-ledger.json'), JSON.stringify({
      samples: {
        a: { level: 'L0', body: 'subagent', escalated: false, usedL3: null },
        b: { level: 'L2b', body: 'capsule', escalated: false, usedL3: null },
      },
    }));
    expect(readSubagentSharePromotionKpi(root).rows).toEqual([
      'subagent share: 50% (1/2 · target >=70% · WARN below target)',
      'promotion rate: 0% (0/2) · L0 0% (0/1) · L2b 0% (0/1)',
      'over-isolation rate: n/a (0 L3 jobs)',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runFedKpiCli emits the three subagent KPI rows in text and JSON', async () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    expect(await runFedKpiCli({ window: '1h' }, { observeIdle: async () => null })).toBe(0);
    const text = String(log.mock.calls.at(-1)?.[0]);
    expect(text).toContain('subagent share:');
    expect(text).toContain('promotion rate:');
    expect(text).toContain('over-isolation rate:');

    expect(await runFedKpiCli({ window: '1h', json: true }, { observeIdle: async () => null })).toBe(0);
    const parsed = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    expect(parsed.subagentSharePromotion.rows.length).toBe(3);
  } finally {
    log.mockRestore();
  }
});

test('computeSubagentSharePromotionKpi preserves unknown escalated states in overall and per-level output', () => {
  const allUnknown = computeSubagentSharePromotionKpi([
    { level: 'L0', body: 'subagent' },
    { level: 'L1', body: 'subagent', escalated: 'yes' },
    { level: 'L2b', body: 'subagent', escalated: null },
  ]);
  expect(allUnknown.promotionRate).toBeNull();
  expect(allUnknown.promotionPct).toBeNull();
  expect(allUnknown.measuredPromotionJobs).toBe(0);
  expect(allUnknown.unknownPromotionJobs).toBe(3);
  expect(allUnknown.promotionByLevel.L0).toEqual({ total: 1, measured: 0, unknown: 1, promoted: 0, rate: null, pct: null });
  expect(allUnknown.rows[1]).toBe(
    'promotion rate: UNMEASURED (0/3 measured) · L0 UNMEASURED (0/1 measured) · L1 UNMEASURED (0/1 measured) · L2b UNMEASURED (0/1 measured)',
  );

  const mixed = computeSubagentSharePromotionKpi([
    { level: 'L0', body: 'subagent', escalated: true },
    { level: 'L0', body: 'subagent', escalated: false },
    { level: 'L0', body: 'subagent' },
    { level: 'L1', body: 'subagent', escalated: 'invalid' },
    { level: 'L2b', body: 'subagent', escalated: false },
  ]);
  expect(mixed.levelJobs).toBe(5);
  expect(mixed.measuredPromotionJobs).toBe(3);
  expect(mixed.unknownPromotionJobs).toBe(2);
  expect(mixed.promotedJobs).toBe(1);
  expect(mixed.promotionPct).toBe(33.3);
  expect(mixed.promotionByLevel.L0).toEqual({ total: 3, measured: 2, unknown: 1, promoted: 1, rate: 0.5, pct: 50 });
  expect(mixed.promotionByLevel.L1).toEqual({ total: 1, measured: 0, unknown: 1, promoted: 0, rate: null, pct: null });
  expect(mixed.promotionByLevel.L2b).toEqual({ total: 1, measured: 1, unknown: 0, promoted: 0, rate: 0, pct: 0 });
  expect(mixed.rows[1]).toBe(
    'promotion rate: 33.3% (1/3 · 2 unknown) · L0 50% (1/2 · 1 unknown) · L1 UNMEASURED (0/1 measured) · L2b 0% (0/1)',
  );
});

test('runFedKpiCli excludes finished batches without executionPath from subagent share denominator and flags incompleteness', async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-share-cli-'));
  const savedStateDir = process.env.ELANOUS_STATE_DIR;
  const savedStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  resetEffectiveInstanceRoot();
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      goals: {},
      batches: {
        bSub: {
          finishedAt: '2026-12-22T01:00:00.000Z',
          executionPath: 'subagent',
          scheduler: {
            g1: { level: 'L0', escalated: false },
            g2: { level: 'L1', escalated: true },
          },
        },
        bMissing: {
          finishedAt: '2026-12-22T02:00:00.000Z',
          scheduler: {
            g3: { level: 'L2b', escalated: false },
            g4: { level: 'L0' },
          },
        },
      },
      pregates: {},
    }));

    expect(await runFedKpiCli({ window: '1h' }, { observeIdle: async () => null })).toBe(0);
    const text = String(log.mock.calls.at(-1)?.[0]);
    expect(text).toContain('subagent share: 100% (2/2 · 2 unknown · target >=70% · OK)');
    expect(text).toContain('promotion rate: 33.3% (1/3 · 1 unknown) · L0 0% (0/1 · 1 unknown) · L1 100% (1/1) · L2b 0% (0/1)');

    expect(await runFedKpiCli({ window: '1h', json: true }, { observeIdle: async () => null })).toBe(0);
    const parsed = JSON.parse(String(log.mock.calls.at(-1)?.[0])).subagentSharePromotion;
    expect(parsed.totalJobs).toBe(2);
    expect(parsed.subagentJobs).toBe(2);
    expect(parsed.unknownBodyJobs).toBe(2);
    expect(parsed.subagentSharePct).toBe(100);
    expect(parsed.subagentShareWarn).toBe(false);
    expect(parsed.unknownPromotionJobs).toBe(1);
  } finally {
    log.mockRestore();
    if (savedStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = savedStateDir;
    if (savedStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = savedStateSource;
    resetEffectiveInstanceRoot();
    rmSync(root, { recursive: true, force: true });
  }
});
