import { describe, expect, test } from 'bun:test';
import { executeOrchestratorPreserveStage } from '../orchestrator.js';
import type { StageContext } from './context.js';
import type { StagePrior } from './envelope.js';
import {
  loadSiStagePreservePolicy,
  parseSiStagePreservePolicy,
  runPreserveStage,
} from './preserve.js';

const dummyContext = {} as StageContext;
const dummyPrior = {} as StagePrior;

describe('SI-STAGE-PRESERVE (W3 3b)', () => {
  test('loads declarative YAML policy and rejects malformed policy inputs', () => {
    const policy = loadSiStagePreservePolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.allowedFailureStages).toEqual(['review-blocked', 'gate-failed', 'aborted']);
    expect(policy.pushFailureExit).toBe('needs-human');
    expect(() => parseSiStagePreservePolicy(null)).toThrow();
    expect(() => parseSiStagePreservePolicy({ version: 1 })).toThrow();
  });

  test('preserves child summary artifact, pushes blocked branch, and opens draft PR cleanly', async () => {
    const saved: string[] = [];
    const out = await executeOrchestratorPreserveStage(
      {
        runId: 'run-preserve-1',
        stage: 'review-blocked',
        reason: 'must-fix unresolved',
        worktreePath: '/tmp/wt-preserve-1',
        branch: 'self-impl/run-preserve-1',
        title: 'WIP: preserve blocked work',
        disposition: 'draft-pr',
        childSummary: 'child summary payload',
        persistSummary: ({ runId }) => {
          const ref = `artifact://${runId}/summary.md`;
          saved.push(ref);
          return ref;
        },
        preserveBranch: () => true,
        openDraftPr: () => ({ url: 'https://github.com/org/repo/pull/999', number: 999 }),
      },
      dummyContext,
      dummyPrior,
    );

    expect(out.exit).toBe('done');
    expect(out.outcome).toBe('draft-pr-preserved');
    expect(out.result.preserved).toBe(true);
    expect(out.result.mode).toBe('draft-pr');
    expect(out.result.prNumber).toBe(999);
    expect(out.result.summaryArtifactRef).toBe('artifact://run-preserve-1/summary.md');
    expect(saved).toHaveLength(1);
  });

  test('falls back safely to worktree preservation (needs-human) when branch push fails', async () => {
    const out = await runPreserveStage({
      ask: {
        runId: 'run-preserve-2',
        stage: 'gate-failed',
        reason: 'focused test failed',
        worktreePath: '/tmp/wt-preserve-2',
        branch: 'self-impl/run-preserve-2',
        title: 'WIP: gate failed',
        disposition: 'branch-only',
        preserveBranch: () => false,
      },
      context: dummyContext,
      prior: dummyPrior,
    });

    expect(out.exit).toBe('needs-human');
    expect(out.outcome).toBe('worktree-fallback-needs-human');
    expect(out.result.preserved).toBe(true);
    expect(out.result.mode).toBe('worktree-only');
    expect(out.result.warnings.length !== 0).toBe(true);
  });

  test('supports explicit worktree-only disposition and rejects invalid inputs', async () => {
    const wtOnly = await executeOrchestratorPreserveStage(
      {
        runId: 'run-preserve-3',
        stage: 'aborted',
        reason: 'user aborted',
        worktreePath: '/tmp/wt-preserve-3',
        branch: 'self-impl/run-preserve-3',
        title: 'WIP: aborted',
        disposition: 'worktree-only',
      },
      dummyContext,
      dummyPrior,
    );
    expect(wtOnly.exit).toBe('done');
    expect(wtOnly.outcome).toBe('worktree-preserved');

    const bad = await executeOrchestratorPreserveStage(
      {
        runId: '',
        stage: 'aborted',
        reason: 'missing',
        worktreePath: '',
        branch: '',
        title: '',
      },
      dummyContext,
      dummyPrior,
    );
    expect(bad.exit).toBe('failed');
    expect(bad.result.preserved).toBe(false);
  });
});
