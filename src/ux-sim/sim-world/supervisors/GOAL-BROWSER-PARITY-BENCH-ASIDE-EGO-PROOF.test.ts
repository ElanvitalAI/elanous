import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { benchmarkPolicy, browserParityReport, type BenchmarkInput } from '../../../../scripts/browser-parity-bench.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
test('benchmark public entry passes the pinned SimKit scene on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'browser-parity-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'GOAL-BROWSER-PARITY-BENCH-ASIDE-EGO-PROOF', seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors/browser-parity-bench.json'), expectBaseFile: null });
    expect(result.rows.map(r => `${r.actual}:${r.verdict}`)).toEqual(['pass:pass', 'pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

test('rejects duplicate, unknown, invalid and evidence-free observations', () => {
  const p = benchmarkPolicy();
  const r = { arm: p.arms[0]!, task: p.tasks[0]!.id, completed: true, elapsedMs: 1000, tokens: 0, evidence: 'fixture receipt' };
  const input: BenchmarkInput = { source: 'synthetic', context: 'fixed fixture', receipts: [r] };
  expect(browserParityReport(input)).toContain('100%; 1000; 0');
  expect(() => browserParityReport({ ...input, receipts: [r, r] })).toThrow('Duplicate');
  for (const patch of [{ task: 'absent' }, { arm: 'absent' }, { tokens: -1 }, { tokens: NaN },
    { elapsedMs: Infinity }, { elapsedMs: -1 }, { evidence: '' }, { completed: 'yes' },
    { unmeasuredReason: '' }, { model: '' }, { fallbackFrom: 'primary-brain' },
    { model: 'same-brain', fallbackFrom: 'same-brain' }]) {
    expect(() => browserParityReport({ ...input, receipts: [{ ...r, ...patch }] } as BenchmarkInput)).toThrow('Invalid');
  }
});

test('complete cohort has a measured completion rate; deadline is inclusive', () => {
  const p = benchmarkPolicy();
  const report = browserParityReport({ source: 'synthetic', context: 'fixed fixture', receipts:
    p.tasks.map(t => ({ arm: p.arms[0]!, task: t.id, completed: true, elapsedMs: p.timeoutMs, tokens: null, evidence: t.id })) });
  expect(report).toContain('completion 100%; coverage 10/10');
  expect(p.tasks).toHaveLength(10); // Board done criterion: ten shared task rows.
});
