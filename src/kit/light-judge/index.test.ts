import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import {
  evaluateLightJudgeBadge,
  executeLightJudgeAutoMerge,
  loadLightJudgePolicy,
  type LightJudgeInput,
} from './index.js';

const REPO = resolve(import.meta.dir, '../../..');
const POLICY_YAML = join(REPO, 'graphs/policies/light-judge-per-project.yaml');
const VALID_SHA256 = 'a'.repeat(64);

describe('LIGHT-JUDGE-PER-PROJECT — seat-free same-head receipt + sim verified badge & auto-merge', () => {
  test('issues verified badge and auto-merges when same-head test receipt + dual-engine sim pass', async () => {
    const policy = loadLightJudgePolicy(POLICY_YAML);
    const input: LightJudgeInput = {
      projectId: 'proj-alpha',
      prNumber: 42001,
      currentHeadSha: '111122223333',
      changedPaths: ['src/domains/feature.ts', 'src/domains/feature.test.ts'],
      receipt: {
        headSha: '111122223333',
        status: 'LIGHT_PASS_NOT_FULL_GATE',
        receiptSha256: VALID_SHA256,
        securityBlockers: [],
      },
      sim: {
        headSha: '111122223333',
        passedScenarios: 5,
        regressions: 0,
        malformed: 0,
        engines: ['legacy', 'graph'],
      },
    };

    const mergeCalls: Array<{ pr: number; head: string }> = [];
    const res = await executeLightJudgeAutoMerge(policy, input, {
      merge: async (pr, head) => {
        mergeCalls.push({ pr, head });
        return { receiptId: `merge:${pr}:${head}` };
      },
    });

    expect(res.verdict.judgeSeatRequired).toBe(false);
    expect(res.verdict.badge).toBe('verified');
    expect(res.verdict.badgeLabel).toBe('검증 완료');
    expect(res.verdict.autoMergeEligible).toBe(true);
    expect(res.verdict.reasons).toEqual([]);
    expect(res.merged).toBe(true);
    expect(res.mergeReceiptId).toBe('merge:42001:111122223333');
    expect(mergeCalls).toEqual([{ pr: 42001, head: '111122223333' }]);

    const repeat = evaluateLightJudgeBadge(policy, input);
    expect(repeat.canonicalHash).toBe(res.verdict.canonicalHash);
  });

  test('refuses badge and auto-merge on head drift, sim regression, or missing engine', async () => {
    const policy = loadLightJudgePolicy(POLICY_YAML);
    let mergeCalls = 0;
    const port = {
      merge: async () => {
        mergeCalls += 1;
        return { receiptId: 'should-not-run' };
      },
    };

    const headDrift = await executeLightJudgeAutoMerge(
      policy,
      {
        projectId: 'proj-alpha',
        prNumber: 42002,
        currentHeadSha: 'newhead999999',
        changedPaths: ['src/domains/feature.ts'],
        receipt: { headSha: 'oldhead111111', status: 'GREEN', receiptSha256: VALID_SHA256 },
        sim: { headSha: 'newhead999999', passedScenarios: 3, regressions: 0, malformed: 0, engines: ['legacy', 'graph'] },
      },
      port,
    );
    expect(headDrift.verdict.badge).toBe('unverified');
    expect(headDrift.merged).toBe(false);

    const simRegress = await executeLightJudgeAutoMerge(
      policy,
      {
        projectId: 'proj-alpha',
        prNumber: 42003,
        currentHeadSha: 'head333333',
        changedPaths: ['src/domains/feature.ts'],
        receipt: { headSha: 'head333333', status: 'GREEN', receiptSha256: VALID_SHA256 },
        sim: { headSha: 'head333333', passedScenarios: 2, regressions: 1, malformed: 0, engines: ['legacy'] },
      },
      port,
    );
    expect(simRegress.verdict.badge).toBe('unverified');
    expect(simRegress.verdict.reasons).toContain('sim_regressions:1');
    expect(simRegress.verdict.reasons).toContain('sim_missing_engine:graph');
    expect(simRegress.merged).toBe(false);
    expect(mergeCalls).toBe(0);
  });

  test('keeps verified badge but gates auto-merge to human review when sensitive paths are modified', async () => {
    const policy = loadLightJudgePolicy(POLICY_YAML);
    let mergeCalls = 0;
    const res = await executeLightJudgeAutoMerge(
      policy,
      {
        projectId: 'proj-alpha',
        prNumber: 42004,
        currentHeadSha: 'head444444',
        changedPaths: ['src/oauth/token.ts'],
        receipt: { headSha: 'head444444', status: 'GREEN', receiptSha256: VALID_SHA256 },
        sim: { headSha: 'head444444', passedScenarios: 2, regressions: 0, malformed: 0, engines: ['legacy', 'graph'] },
      },
      {
        merge: async () => {
          mergeCalls += 1;
          return { receiptId: 'nope' };
        },
      },
    );
    expect(res.verdict.badge).toBe('verified');
    expect(res.verdict.requiresHumanReview).toBe(true);
    expect(res.verdict.autoMergeEligible).toBe(false);
    expect(res.merged).toBe(false);
    expect(mergeCalls).toBe(0);
  });
});
