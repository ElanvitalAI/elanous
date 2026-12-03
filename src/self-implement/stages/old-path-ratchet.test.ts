// HARNESS-TO-GRAPH-COMPLETE — «old path = 0» ratchet. 3b made runGraph(si-pipeline) the default; 2c deleted the old stage
// chain, so the ratchet is now «legacy code absent»: no old driver, no engine selection, every run walks the graph.
// Expected values are literals (rule 11).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { runSelfImplement } from '../orchestrator.js';
import { seams as baseSeams } from '../test-seams.js';

const REPO = join(import.meta.dir, '..', '..', '..');
const PRIOR = { ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, ELANOUS_SELF_IMPLEMENT_ENGINE: process.env.ELANOUS_SELF_IMPLEMENT_ENGINE };
const stateDir = mkdtempSync(join(tmpdir(), 'old-path-ratchet-'));

beforeAll(async () => {
  await Promise.all([import('../graph-stage-units.js'), import('../../task-orchestrator/surfaces/self-implement.js')]);
  process.env.ELANOUS_STATE_DIR = stateDir;
  delete process.env.ELANOUS_SELF_IMPLEMENT_ENGINE;
}, 120_000); // Source: si-engine.test.ts 와 같은 사전 import 예산(차가운 모듈 그래프 로드).

afterAll(() => {
  for (const [key, value] of Object.entries(PRIOR)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  rmSync(stateDir, { recursive: true, force: true });
});

function productionSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' || name === '__fixtures__' ? [] : productionSources(path);
    return /\.(ts|mjs)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

describe('old path = 0 (legacy code absent)', () => {
  test('the old stage chain and the engine switch are gone from production sources', () => {
    const found = [...productionSources(join(REPO, 'src')), ...productionSources(join(REPO, 'scripts'))].flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      const names = ['runLegacyDriver', 'runLegacyLandLoop', 'resolveSelfImplementEngine', 'recordLegacyEngineShadow', 'legacy-delete-prep']
        .filter((name) => text.includes(name));
      const asks = [...text.matchAll(/\bengine:\s*['"]legacy['"]\s*[,}]/g)].length;
      return names.length || asks ? [`${relative(REPO, file)}: ${[...names, ...(asks ? [`engine:'legacy' ×${asks}`] : [])].join(' · ')}`] : [];
    });
    expect(found).toEqual([]);
  });

  const happy = () => baseSeams({
    stdinIsInteractive: () => false,
    inspectCodexRotation: () => ({ reason: 'no-candidate', candidateCount: 0, knownAccountCount: 0 }) as never,
    implement: async () => ({ ok: true, summary: 'ok' }),
    gate: async () => ({ passed: true, log: 'ok' }),
    reviewDiff: async () => ({ verdict: 'pass', mustFix: [], shouldFix: [], summary: 'ok', reviewed: true,
      diffTruncated: false, diffShownChars: 50, diffTotalChars: 50, diffOmittedFiles: 0 }),
    openPr: async () => ({ url: 'https://example.test/pull/9', number: 9 }) as never,
    mergePr: async () => ({ merged: true }),
    approvePr: async () => true,
    readPrFiles: async () => ['src/ordinary.ts'],
    readPrDiff: async () => '',
    readPrCommitShas: async () => ({ baseCommit: 'b'.repeat(40), headCommit: 'c'.repeat(40) }),
  });

  test('a run walks runGraph', async () => {
    const res = await runSelfImplement({ feature: 'old-path ratchet default run', autoMerge: true, seams: happy() });
    expect(res.stage).toBe('merged');
    expect(res.engine).toBe('graph');
    expect(res.graphRunId).toMatch(/^si-/);
  }, 60_000); // Source: R-TST36 — runSelfImplement 가짜 seam 1회 실행 여유.

  test('the same harness run id walked twice gets two ledgers, never «run id already exists»', async () => {
    const first = await runSelfImplement({ feature: 'same run id', runId: 'ratchet-same-id', autoMerge: true, seams: happy() });
    const second = await runSelfImplement({ feature: 'same run id', runId: 'ratchet-same-id', autoMerge: true, seams: happy() });
    expect([first.stage, second.stage]).toEqual(['merged', 'merged']);
    expect([first.graphRunId, second.graphRunId]).toEqual(['si-ratchet-same-id', 'si-ratchet-same-id-2']);
  }, 60_000); // Source: R-TST36 — runSelfImplement 가짜 seam 2회 실행 여유.
});
