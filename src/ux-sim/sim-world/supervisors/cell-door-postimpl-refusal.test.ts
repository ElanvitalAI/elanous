import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runReviewUnit } from '../../../kit/dev-review/live.js';
import { defaultDevReviewPolicy, type DevReviewLedgerRow } from '../../../kit/dev-review/index.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simCli } from '../../in-process-cli.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('post-impl refuses missing contract scene before land', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-door-review-'));
  const rows: DevReviewLedgerRow[] = [];
  const result = await runReviewUnit('post-impl', {
    cell: 'TEST-CELL', pr: 1, head: 'test-head', facts: {},
    contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'proof', security4: 'none', proof: { kind: 'sim', ref: 'judge/MISSING-SCENE', status: 'new' } }], edges: [] },
    sceneRoot: root,
  }, { root, policy: defaultDevReviewPolicy, ports: { write: true, now: () => new Date(0), writeCriterion: () => false, commentPr: () => true, appendEvidence: () => true, record: row => rows.push(row) } });
  expect(result.exit).toBe('rejected');
  expect(rows[0]?.why).toContain('judge/MISSING-SCENE');
});

test('real git head is checked and a missing head fails closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-door-head-test-'));
  const rows: DevReviewLedgerRow[] = [];
  const ports = { write: true, now: () => new Date(0), writeCriterion: () => false, commentPr: () => true, appendEvidence: () => true, record: (row: DevReviewLedgerRow) => rows.push(row) };
  const contract = { contract: 'goal-contract@1', core: [
    { id: 'C1', claim: 'missing proof', security4: 'none', proof: { kind: 'sim', ref: 'judge/MISSING-SCENE', status: 'new' } },
    { id: 'C2', claim: 'red proof', security4: 'none', proof: { kind: 'sim', ref: 'judge/REVIEW-SCALE-OUT-WIRE', status: 'exists' } },
    { id: 'C3', claim: 'another red proof', security4: 'none', proof: { kind: 'sim', ref: 'judge/REVIEW-REQUIRED-AUTO-WAIVER', status: 'exists' } },
    { id: 'C4', claim: 'green proof', security4: 'none', proof: { kind: 'sim', ref: 'judge/SUPERSEDE-44660', status: 'exists' } },
  ], edges: [] };
  const repo = resolve(import.meta.dir, '../../../..');
  const result = await runReviewUnit('post-impl', { cell: 'TEST-CELL', pr: 1, head: 'HEAD', facts: {}, contract }, { root, repo, policy: defaultDevReviewPolicy, ports });
  expect(result.exit).toBe('rejected');
  expect(rows[0]?.why).toContain('judge/MISSING-SCENE');
  expect(rows[0]?.why).toContain('scene still red: judge/REVIEW-SCALE-OUT-WIRE, judge/REVIEW-REQUIRED-AUTO-WAIVER');
  expect(rows[0]?.why).not.toContain('judge/SUPERSEDE-44660');
  rows.length = 0;
  await runReviewUnit('post-impl', { cell: 'TEST-CELL', pr: 1, head: 'invalid-head', facts: {}, contract }, { root, repo, policy: defaultDevReviewPolicy, ports });
  expect(rows[0]?.why).toContain('PR head scene registry unavailable');
  expect(rows[0]?.incomplete).toBe(true);
  rows.length = 0;
  const greenContract = { ...contract, core: [{ ...contract.core[0]!, proof: { kind: 'sim', ref: 'judge/SUPERSEDE-44660', status: 'exists' } }] };
  const green = await runReviewUnit('post-impl', { cell: 'TEST-CELL', pr: 1, head: 'HEAD', facts: {}, contract: greenContract }, { root, repo, policy: defaultDevReviewPolicy, ports });
  expect(green.exit).toBe('untrusted');
  expect(rows[0]?.outcome).toBe('untrusted');
}, 120_000);

test('without a contract the preexisting review outcome is preserved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-door-edge-'));
  const rows: DevReviewLedgerRow[] = [];
  const ports = { write: true, now: () => new Date(0), writeCriterion: () => false, commentPr: () => true, appendEvidence: () => true, record: (row: DevReviewLedgerRow) => rows.push(row) };
  const result = await runReviewUnit('post-impl', { cell: 'TEST-CELL', pr: 1, head: 'test-head', facts: {} }, { root, policy: defaultDevReviewPolicy, ports });
  expect(result.exit).toBe('untrusted');
  expect(rows[0]?.outcome).toBe('untrusted');
});

test('registered scene runs across seeds and both engines', async () => {
  const repo = resolve(import.meta.dir, '../../../..');
  const packRoot = join(repo, 'src/ux-sim/worlds');
  const root = mkdtempSync(join(tmpdir(), 'cell-door-scene-'));
  for (const seed of [1, 2, 3]) {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', only: 'CELL-DOOR-POSTIMPL-REFUSAL', seed, engine: 'both', packRoot,
      expectFile: join(packRoot, 'expect/supervisors/cell-door-postimpl-refusal.json'), expectBaseFile: null, runDir: join(root, String(seed)) });
    expect(out.rows.map(row => `${row.actual}:${row.verdict}`)).toEqual(['pass:pass', 'pass:pass']);
  }
}, 120_000);

test('tree CLI runs the registered scene in a test universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-door-cli-'));
  const runId = 'cell-door-postimpl';
  const result = await simCli([`--test=${root}`, '--config-dir', root, 'sim', 'world', 'run', 'supervisors', '--only', 'CELL-DOOR-POSTIMPL-REFUSAL', '--engine', 'both', '--seed', '1', '--run-id', runId],
    { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']] });
  expect(result.exitCode, result.stderr + result.stdout).toBe(0);
  const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
  expect(summary.ok).toBe(true);
}, 120_000);
