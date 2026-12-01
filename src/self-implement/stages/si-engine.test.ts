// TA-GRAPH-1124 PR-3 (SI-ENGINE-GRAPH-DRIVER) — selfImplement.engine 선택 · runGraph(si-pipeline) 드라이버 ·
// 결과 JSON engine/graphRunId · legacy 기준선 대비 parity 12/12 (+ 보조 2 = 14/14).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setLaunchGrokQuotaReaderForTesting } from '../../self-dev/dev-cli.js';
import { disableLandingFreeze, enableLandingFreeze } from '../../release-loop/landing-freeze.js';
import { reloadUserConfig, resetUserConfig } from '../../user-config.js';
import { runSelfImplement } from '../orchestrator.js';
import { seams as baseSeams } from '../test-seams.js';
import { compareEngines, diffWalks, runScenario, type SiWalk } from './parity.js';
import { SI_PARITY_SCENARIOS } from './parity-scenarios.js';
import { resolveSelfImplementEngine } from './si-engine.js';

const PRIOR = {
  ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
  ELANOUS_POD_NAME: process.env.ELANOUS_POD_NAME,
  ELANOUS_SUBSTRATE: process.env.ELANOUS_SUBSTRATE,
};
const stateDir = mkdtempSync(join(tmpdir(), 'si-engine-graph-test-'));

beforeAll(async () => {
  await Promise.all([
    import('../graph-stage-units.js'),
    import('../../task-orchestrator/surfaces/self-implement.js'),
    import('../../task-orchestrator/surfaces/pod-failure-reason.js'),
  ]);
  process.env.ELANOUS_STATE_DIR = stateDir;
  delete process.env.ELANOUS_POD_NAME;
  delete process.env.ELANOUS_SUBSTRATE;
}, 120_000); // Source: R-TST36 — si-parity.test.ts 와 같은 사전 import 예산(차가운 모듈 그래프 로드).

afterAll(() => {
  for (const [key, value] of Object.entries(PRIOR)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(stateDir, { recursive: true, force: true });
});

const BASELINE_PATH = join(import.meta.dir, '__fixtures__', 'si-parity-legacy-baseline.json');

const runGraphEngine = (opts: Parameters<typeof runSelfImplement>[0]) =>
  runSelfImplement({ ...opts, engine: 'graph' });

describe('selfImplement.engine 선택 및 user-config 파싱', () => {
  test('explicit > userConfig > legacy 기본 우선순위', () => {
    expect(resolveSelfImplementEngine(undefined, undefined)).toBe('legacy');
    expect(resolveSelfImplementEngine(undefined, 'graph')).toBe('graph');
    expect(resolveSelfImplementEngine('legacy', 'graph')).toBe('legacy');
    expect(resolveSelfImplementEngine('graph', 'legacy')).toBe('graph');
  });

  test('tools.selfImplement.engine 은 legacy|graph 를 파싱하고 알 수 없는 값은 legacy 기본으로 떨어뜨린다', () => {
    const readEngine = (engine: string) => {
      const cfgPath = join(stateDir, `user-config-${engine}.json`);
      writeFileSync(cfgPath, JSON.stringify({ tools: { selfImplement: { engine } } }), 'utf8');
      return reloadUserConfig(cfgPath).tools.selfImplement.engine;
    };
    try {
      expect(readEngine('graph')).toBe('graph');
      expect(readEngine('legacy')).toBe('legacy');
      expect(readEngine('bogus')).toBeUndefined();
    } finally {
      resetUserConfig();
    }
  });
});

describe('결과 JSON engine / graphRunId 및 si-pipeline 런 원장 영속화', () => {
  const makeHappySeams = () => baseSeams({
    stdinIsInteractive: () => false,
    inspectCodexRotation: () => ({ reason: 'no-candidate', candidateCount: 0, knownAccountCount: 0 }) as never,
    implement: async () => ({ ok: true, summary: 'ok' }),
    gate: async () => ({ passed: true, log: 'ok' }),
    reviewDiff: async () => ({
      verdict: 'pass', mustFix: [], shouldFix: [], summary: 'ok', reviewed: true,
      diffTruncated: false, diffShownChars: 50, diffTotalChars: 50, diffOmittedFiles: 0,
    }),
    openPr: async () => ({ url: 'https://example.test/pull/7', number: 7 }) as never,
    mergePr: async () => ({ merged: true }),
    approvePr: async () => true,
    readPrFiles: async () => ['src/ordinary.ts'],
    readPrDiff: async () => '',
    readPrCommitShas: async () => ({ baseCommit: 'b'.repeat(40), headCommit: 'c'.repeat(40) }),
  });

  test('engine=graph 결과 JSON 에 engine:"graph" 와 graphRunId 가 실리고 si-pipeline 런 파일이 남는다', async () => {
    const res = await runSelfImplement({
      feature: 'si-engine graph result json',
      engine: 'graph',
      autoMerge: true,
      seams: makeHappySeams(),
    });
    const json = JSON.parse(JSON.stringify(res)) as { engine?: string; graphRunId?: string; stage: string; ok: boolean };
    expect(json.ok).toBe(true);
    expect(json.stage).toBe('merged');
    expect(json.engine).toBe('graph');
    expect(json.graphRunId).toMatch(/^si-/);
    const ledgerPath = join(stateDir, 'graph-runs', 'si-pipeline', `${json.graphRunId}.json`);
    expect(existsSync(ledgerPath)).toBe(true);
    const persisted = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { graphId: string; runId: string; path: string[] };
    expect(persisted.graphId).toBe('si-pipeline');
    expect(persisted.runId).toBe(json.graphRunId!);
    expect(persisted.path).toEqual(['implement', 'gate', 'review', 'open-pr', 'merge', 'merged']);
  }, 60_000); // Source: R-TST36 — runSelfImplement 가짜 seam 1회 실행 여유.

  test('engine=legacy 결과 JSON 은 engine:"legacy" 이고 graphRunId 를 싣지 않는다', async () => {
    const res = await runSelfImplement({
      feature: 'si-engine legacy result json',
      engine: 'legacy',
      autoMerge: true,
      seams: makeHappySeams(),
    });
    const json = JSON.parse(JSON.stringify(res)) as { engine?: string; graphRunId?: string; stage: string; ok: boolean };
    expect(json.ok).toBe(true);
    expect(json.stage).toBe('merged');
    expect(json.engine).toBe('legacy');
    expect(json.graphRunId).toBeUndefined();
  }, 60_000); // Source: R-TST36 — runSelfImplement 가짜 seam 1회 실행 여유.

  test('engine=graph 에서 implement 시간초과(StepTimeoutError)에도 engine 과 graphRunId 가 결과에 남는다', async () => {
    const res = await runSelfImplement({
      feature: 'si-engine graph timeout',
      engine: 'graph',
      stepTimeouts: { implement: 100 },
      seams: baseSeams({
        stdinIsInteractive: () => false,
        inspectCodexRotation: () => ({ reason: 'no-candidate', candidateCount: 0, knownAccountCount: 0 }) as never,
        implement: () => new Promise(() => {}),
      }),
    });
    expect(res.stage).toBe('timed-out');
    expect(res.node).toBe('implement');
    expect(res.engine).toBe('graph');
    expect(res.graphRunId).toMatch(/^si-/);
  }, 60_000); // Source: R-TST36 — implement timeout 100ms 시나리오 여유.
});

describe('graph 엔진 parity 12/12 (+ 보조 2 = 14/14) — legacy 기준선과 동일', () => {
  const graphWalks: Record<string, SiWalk> = {};

  for (const scenario of SI_PARITY_SCENARIOS) {
    test(`[graph] ${scenario.id} — ${scenario.title}`, async () => {
      const actual = await runScenario(scenario.plan, runGraphEngine, {
        setFreeze: (on) => {
          if (on) enableLandingFreeze({ reason: 'si-engine-test', by: 'si-engine.test' });
          else disableLandingFreeze();
        },
        setGrokQuota: (quota) => setLaunchGrokQuotaReaderForTesting(quota ? () => quota : undefined),
      });
      graphWalks[scenario.id] = actual;
      expect(diffWalks(scenario.expected, actual)).toEqual([]);
      expect(actual).toEqual(scenario.expected);
    }, 60_000); // Source: R-TST36 — si-parity.test.ts 와 같은 시나리오 1회 실행 여유.
  }

  test('compareEngines(legacy baseline, graph) 전 14개(12+2) 시나리오 차이 0', () => {
    const legacyBaseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Record<string, SiWalk>;
    const comparison = compareEngines(legacyBaseline, graphWalks);
    expect(comparison).toHaveLength(SI_PARITY_SCENARIOS.length);
    for (const row of comparison) {
      expect(row.diffs).toEqual([]);
    }
  });
});
