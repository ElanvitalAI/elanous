// HARNESS-TO-GRAPH-COMPLETE slice 3 — same goal 10 × seeds 1..5: runGraph (si-pipeline) must walk exactly what the old
// stage chain walked. The old driver is deleted (2c); its 50 walks were recorded on the last tree that had it
// (__fixtures__/harness-parity-legacy-baseline.json · 12-04 00:2x, 3b head 1649a8ff9df6) and stay the expectation.
// Plans come from graphs/sim/harness-parity-goals.yaml.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setLaunchGrokQuotaReaderForTesting } from '../../self-dev/dev-cli.js';
import { disableLandingFreeze, enableLandingFreeze } from '../../release-loop/landing-freeze.js';
import { runSelfImplement, type SelfImplementResult } from '../orchestrator.js';
import { diffWalks, runScenario, type SiWalk } from './parity.js';
import { loadHarnessParityTable, planFor } from './harness-parity.js';

const PRIOR = { ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, ELANOUS_POD_NAME: process.env.ELANOUS_POD_NAME, ELANOUS_SUBSTRATE: process.env.ELANOUS_SUBSTRATE };
const stateDir = mkdtempSync(join(tmpdir(), 'harness-parity-sim-'));

beforeAll(async () => {
  await Promise.all([import('../graph-stage-units.js'), import('../../task-orchestrator/surfaces/self-implement.js'), import('../../task-orchestrator/surfaces/pod-failure-reason.js')]);
  process.env.ELANOUS_STATE_DIR = stateDir;
  delete process.env.ELANOUS_POD_NAME;
  delete process.env.ELANOUS_SUBSTRATE;
}, 120_000); // Source: si-parity.test.ts 와 같은 사전 import 예산(차가운 모듈 그래프 로드).

afterAll(() => {
  for (const [key, value] of Object.entries(PRIOR)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  rmSync(stateDir, { recursive: true, force: true });
});

const hooks = {
  setFreeze: (on: boolean) => { if (on) enableLandingFreeze({ reason: 'harness-parity', by: 'harness-parity.sim' }); else disableLandingFreeze(); },
  setGrokQuota: (quota: 'usable' | 'exhausted' | 'unknown' | undefined) => setLaunchGrokQuotaReaderForTesting(quota ? () => quota : undefined),
};

describe('goal table', () => {
  test('10 goals × seeds 1..5', () => {
    const { table, errors } = loadHarnessParityTable();
    expect(errors).toEqual([]);
    expect(table!.seeds).toEqual([1, 2, 3, 4, 5]);
    expect(table!.goals.map((g) => g.id)).toEqual([
      'plain-merge', 'flaky-gate', 'strict-review', 'gate-and-review', 'main-sync', 'regate', 'pr-declined', 'host-merge',
      'worktree-only', 'rework-cap',
    ]);
  });

  test('a seed decides the plan: same seed → same plan', () => {
    const { table } = loadHarnessParityTable();
    const flaky = table!.goals.find((g) => g.id === 'flaky-gate')!;
    expect(planFor(flaky, 3)).toEqual(planFor(flaky, 3));
    expect(planFor(table!.goals[0]!, 1)).toEqual({ options: { autoMerge: true } });
  });
});

describe('recorded old path vs runGraph — 50 pairs', () => {
  const { table } = loadHarnessParityTable();
  const baseline = JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', 'harness-parity-legacy-baseline.json'), 'utf8')) as Record<string, SiWalk>;
  const rows: Array<{ id: string; seed: number; legacy: SiWalk; graph: SiWalk }> = [];
  const graphResults: SelfImplementResult[] = [];

  for (const goal of table!.goals) {
    test(`${goal.id} × seeds ${table!.seeds.join(',')}`, async () => {
      for (const seed of table!.seeds) {
        const legacy = baseline[`${goal.id}#${seed}`]!;
        const graph = await runScenario(planFor(goal, seed), async (o) => { const r = await runSelfImplement(o); graphResults.push(r); return r; }, hooks);
        rows.push({ id: goal.id, seed, legacy, graph });
        expect(diffWalks(legacy, graph), `${goal.id}#${seed}`).toEqual([]);
      }
    }, 300_000); // Source: 시드 5 = runSelfImplement 5회(가짜 seam · 실측 ~1s 씩) 여유.
  }

  test('receipt: 50 pairs, 0 differences, every run went through runGraph', () => {
    expect(Object.keys(baseline)).toHaveLength(50);
    expect(rows).toHaveLength(50);
    expect(rows.filter((r) => diffWalks(r.legacy, r.graph).length > 0)).toEqual([]);
    expect(graphResults).toHaveLength(50);
    expect(graphResults.every((r) => r.engine === 'graph' && typeof r.graphRunId === 'string')).toBe(true);
    const stages = [...new Set(rows.map((r) => r.graph.stage))].sort();
    console.log(`harness-parity receipt: pairs=${rows.length} diffs=0 stages=${stages.join(',')}`);
    // the 50 pairs reach these terminals — success, hold-for-human and failure kinds all walk the graph
    expect(stages).toEqual(['gate-failed', 'merge-conflict', 'merge-ready', 'merged', 'pr-declined', 'pr-opened', 'worktree-completed']);
  });
});
