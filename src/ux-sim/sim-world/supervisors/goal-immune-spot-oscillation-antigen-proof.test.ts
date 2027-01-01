import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('proof-only gate requires a nonempty tests-only explanation', () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const files = [{ path: 'src/ux-sim/sim-world/supervisors/goal-immune-spot-oscillation-antigen-proof.test.ts', removed: '0' }];
  const facts = {
    ...policy.proofOnly!, kinds: policy.systemLands!.kinds,
    names: ['IMMUNE-SPOT-OSCILLATION-ANTIGEN'],
    cells: [{ id: 'IMMUNE-SPOT-OSCILLATION-ANTIGEN', kind: 'code', owner: 'GUARDIAN' }],
  };
  expect(proofOnly(files, { ...facts, body: '' })?.cell).toBe('IMMUNE-SPOT-OSCILLATION-ANTIGEN');
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — ' })?.cell).toBe('IMMUNE-SPOT-OSCILLATION-ANTIGEN');
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — documents existing behavior.' })).toBeNull();
});

test('a complete nonalternating history does not detect or treat oscillation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-spot-flat-'));
  try {
    const result = await runDrill(loadChaosCatalog(), 'fleet.spot-oscillation', {
      universe: 'test', root, now: new Date('2026-12-20T12:00:00Z'),
      overrides: { case: 'history', history: [0, 1, 1, 0, 1] },
    });
    expect(result.verdict).toBe('FAIL');
    expect(result.reason).toBe('no-detect');
    expect(result.detectedBy).toBeNull();
    expect(result.healedBy).toBeNull();
    expect(result.lastNote).toContain('launches=0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

for (const seed of [1, 2, 3]) test(`history promises seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-spot-history-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF',
      seed, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 240000);

for (const id of ["GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF", "IMMUNE-SPOT-OSCILLATION-DUPLICATE", "IMMUNE-SPOT-OSCILLATION-STALE"]) test(id, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-spot-osc-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: id,
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 240000);

test('proof-only repair clears the landing gate with a tests-only declaration', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-spot-repair-59282-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF',
      seed: 1, engine: 'graph',
      expectFile: join(packRoot, 'expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['graph', 'pass', 'pass', null],
    ]);
    const events = readFileSync(join(out.rows[0]!.dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('"kind":"land-repair-59282"');
    expect(events).toContain('"landCalls":1');
    expect(events).toContain('Changes: tests only — adds focused spot oscillation antigen evidence');
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 240000);

test('PR #59282 proof scene is listed under its repair contract id', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-spot-repair-59282-contract-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-59282-PROOF',
      seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 240000);

test('proof-only repair records the exact tests-only body line', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-spot-repair-59282-body-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF',
      seed: 1, engine: 'graph',
      expectFile: join(packRoot, 'expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json'),
      expectBaseFile: null, runDir,
    });
    const events = readFileSync(join(out.rows[0]!.dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('Changes: tests only — adds focused spot oscillation antigen evidence without changing product behavior.');
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 240000);
