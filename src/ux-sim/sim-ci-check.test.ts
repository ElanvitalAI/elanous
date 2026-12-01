// SIM-CI-CHECK (0.4.9 P1):
// Verifies the reusable GitHub Action `.github/actions/elanous-sim-check/action.yml` and
// simulates external-repository pull requests:
//   - Clean PR -> Markdown scene table + PR comment + step summary + exitCode 0 (PASS)
//   - Regressed PR -> BLOCK MERGE row + PR comment + step summary + exitCode 1 (FAIL)
//   - Engine parity mismatch -> ENGINE MISMATCH + exitCode 1 (FAIL)
//   - Tracked xfail -> non-blocking; unexpected pass flagged; empty suite fails closed

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  evaluateSimCiGate,
  runSimCiCheck,
  SIM_CI_COMMENT_MARKER,
  type SimCiSceneRow,
} from './sim-ci-check.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('SIM-CI-CHECK (0.4.9 P1): reusable GitHub Action & external-repo PR table/blocking gate', () => {
  test('reusable GitHub Action action.yml declares composite runner, inputs, outputs, and scripts/sim-ci-check.ts', () => {
    const actionPath = join(REPO_ROOT, '.github/actions/elanous-sim-check/action.yml');
    const doc = parseYaml(readFileSync(actionPath, 'utf8')) as {
      name: string;
      description: string;
      inputs: Record<string, unknown>;
      outputs: Record<string, unknown>;
      runs: { using: string; steps: Array<{ run?: string }> };
    };
    expect(doc.name).toBe('Elanous Sim CI Check');
    expect(doc.runs.using).toBe('composite');
    expect(Object.keys(doc.inputs)).toContain('suite');
    expect(Object.keys(doc.inputs)).toContain('seed');
    expect(Object.keys(doc.inputs)).toContain('engine');
    expect(Object.keys(doc.inputs)).toContain('fail-on-regression');
    expect(Object.keys(doc.outputs)).toContain('verdict');
    expect(Object.keys(doc.outputs)).toContain('fail-count');
    expect(doc.runs.steps[0]?.run).toContain('scripts/sim-ci-check.ts');
  });

  test('external-repo clean PR publishes Markdown scene table, writes step summary, and passes (exitCode 0)', async () => {
    const dir = makeTempDir('sim-ci-pass-');
    const summaryPath = join(dir, 'step-summary.md');
    const markdownOut = join(dir, 'scene-table.md');
    const comments: string[] = [];

    const rows: SimCiSceneRow[] = [
      { scene: 'EXT-SCENE-LOCK', engine: 'legacy', seed: 1, expected: 'green', actual: 'pass' },
      { scene: 'EXT-SCENE-LOCK', engine: 'graph', seed: 1, expected: 'green', actual: 'pass' },
      { scene: 'EXT-KNOWN-GAP', engine: 'graph', seed: 1, expected: 'xfail', actual: 'fail' },
    ];

    const receipt = await runSimCiCheck({
      rows,
      meta: { suite: 'external-agent-suite', repository: 'acme/agent-app', prNumber: 42, headSha: 'abcdef1234567890' },
      stepSummaryPath: summaryPath,
      markdownOutPath: markdownOut,
      postPrComment: (body) => { comments.push(body); },
    });

    expect(receipt.verdict).toBe('PASS');
    expect(receipt.exitCode).toBe(0);
    expect(receipt.counts).toEqual({ total: 3, pass: 2, blocking: 0, xfail: 1, unexpectedPass: 0 });
    expect(receipt.prCommentPosted).toBe(true);
    expect(receipt.stepSummaryWritten).toBe(true);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain(SIM_CI_COMMENT_MARKER);
    expect(comments[0]).toContain('| Scene | Engine | Seed | Expected | Actual | Gate Verdict |');
    expect(comments[0]).toContain('`EXT-SCENE-LOCK`');
    expect(comments[0]).toContain('acme/agent-app');
    expect(readFileSync(summaryPath, 'utf8')).toContain('Elanous Sim Check — **PASS**');
    expect(readFileSync(markdownOut, 'utf8')).toBe(receipt.markdown);
  });

  test('external-repo regressed PR renders BLOCK MERGE table and fails with exitCode 1 to block landing', async () => {
    const dir = makeTempDir('sim-ci-fail-');
    const summaryPath = join(dir, 'step-summary.md');
    const comments: string[] = [];

    const rows: SimCiSceneRow[] = [
      { scene: 'EXT-SCENE-OK', engine: 'graph', seed: 1, expected: 'green', actual: 'pass' },
      { scene: 'EXT-SCENE-BROKEN', engine: 'graph', seed: 1, expected: 'green', actual: 'fail' },
    ];

    const receipt = await runSimCiCheck({
      rows,
      meta: { suite: 'external-agent-suite', repository: 'acme/agent-app', prNumber: 43, headSha: 'deadbeef00001111' },
      stepSummaryPath: summaryPath,
      postPrComment: (body) => { comments.push(body); },
    });

    expect(receipt.verdict).toBe('FAIL');
    expect(receipt.exitCode).toBe(1);
    expect(receipt.counts.blocking).toBe(1);
    expect(comments[0]).toContain('**BLOCK MERGE**');
    expect(readFileSync(summaryPath, 'utf8')).toContain('Elanous Sim Check — **FAIL**');
  });

  test('detects engine parity mismatch, tracks unexpected pass, and fails closed on empty suite', () => {
    const mismatch = evaluateSimCiGate([
      { scene: 'PARITY-SCENE', engine: 'legacy', seed: 1, expected: 'green', actual: 'pass' },
      { scene: 'PARITY-SCENE', engine: 'graph', seed: 1, expected: 'green', actual: 'fail' },
    ], { suite: 'parity' });
    expect(mismatch.verdict).toBe('FAIL');
    expect(mismatch.exitCode).toBe(1);
    expect(mismatch.blockingRows).toHaveLength(2);
    expect(mismatch.markdown).toContain('**ENGINE MISMATCH**');

    const promoted = evaluateSimCiGate([
      { scene: 'NOW-FIXED', engine: 'graph', seed: 1, expected: 'xfail', actual: 'pass' },
    ], { suite: 'xfail-promo' });
    expect(promoted.verdict).toBe('PASS');
    expect(promoted.counts.unexpectedPass).toBe(1);
    expect(promoted.markdown).toContain('UNEXPECTED PASS');

    const empty = evaluateSimCiGate([], { suite: 'empty' });
    expect(empty.verdict).toBe('FAIL');
    expect(empty.exitCode).toBe(1);
    expect(empty.summaryLine).toContain('0 scenes executed (fail-closed)');
  });
});
