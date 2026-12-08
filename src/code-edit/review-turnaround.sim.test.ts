import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../agent-substrate/self-review-cli.js';
import {
  BASE_NORMAL,
  HEAD_B,
  HEAD_NORMAL,
  OPTS,
  harness,
  isolateReviewState,
} from '../agent-substrate/self-review-cli-test-fixture.js';
import { readReviewLoopState, refusalFromLog, refusalWantsFull } from '../kit/review-loop/index.js';
import type { ReviewDecision } from '../kit/review-mix/index.js';
import { loadCard } from '../loop-agent/card.js';
import { withPolicies } from '../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../loop-agent/runtime.js';
import { createReviewLoopBody, readReviewResultView, type ReviewLoopDeps } from '../loop-agent/v3/review-loop-kind.js';
import {
  SourceDeltaManager,
  _setSourceDeltaManagerForTesting,
  getSourceDeltaManager,
  renderSourceDeltaTurnSummary,
} from './source-delta.js';

const reviewState = isolateReviewState();
const roots: string[] = [];
afterEach(() => {
  _setSourceDeltaManagerForTesting(null);
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function emitSyntheticSourceDeltaEvent(filePath: string) {
  const manager = new SourceDeltaManager();
  _setSourceDeltaManagerForTesting(manager);
  const publicManager = getSourceDeltaManager();
  publicManager.beginTurn({ promptPreview: 'synthetic delta turnaround', startedAt: '2026-12-08T09:00:00Z' });
  const deltaEvent = publicManager.onEditResult({
    filePath,
    file_path: filePath,
    oldString: 'export const v = 1;\n',
    newString: 'export const v = 2;\n',
    originalContent: 'export const v = 1;\n',
    newContent: 'export const v = 2;\n',
    userModified: false,
    replaceAll: false,
    structuredPatch: [{
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
      lines: ['-export const v = 1;', '+export const v = 2;'],
    }],
  } as never);
  const completed = publicManager.endTurn();
  return { deltaEvent, completed, lines: renderSourceDeltaTurnSummary(publicManager.latestTurn()) };
}

function buildCompareAndDiffGh(
  baseGh: ReturnType<typeof harness>['deps']['gh'],
  diffResult: { status: number; stdout: string; stderr: string },
  onPrDiff: () => void,
): ReturnType<typeof harness>['deps']['gh'] {
  return (args, timeout) => {
    if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
      if (args.includes('Accept: application/vnd.github.diff')) {
        return { status: 1, stdout: '', stderr: 'HTTP 406: diff unavailable' };
      }
      return {
        status: 0,
        stdout: JSON.stringify({
          status: 'ahead',
          merge_base_commit: { sha: HEAD_NORMAL },
          ahead_by: 1,
          commits: [{ sha: HEAD_B, parents: [{ sha: HEAD_NORMAL }] }],
        }),
        stderr: '',
      };
    }
    if (args[0] === 'pr' && args[1] === 'diff') {
      onPrDiff();
      return diffResult;
    }
    const res = baseGh(args, timeout);
    if (args[0] === 'pr' && args[1] === 'view' && res.status === 0 && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
      return { ...res, stdout: JSON.stringify({ ...JSON.parse(res.stdout), headRefOid: HEAD_B, baseRefOid: BASE_NORMAL }) };
    }
    return res;
  };
}

describe('REVIEW-TURNAROUND-2: bounded delta-to-full fallback through public entrypoints', () => {
  for (const refusalKind of ['delta-diff-unavailable', 'delta-base-invalid'] as const) {
    test(`${refusalKind}: review-loop performs one full fallback and terminates boundedly when retries exhaust`, async () => {
      const { completed, lines } = emitSyntheticSourceDeltaEvent('src/code-edit/source-delta.ts');
      expect(completed?.stats).toEqual({ filesChanged: 1, linesAdded: 1, linesRemoved: 1, edits: 1 });
      expect(lines.length).toBeGreaterThan(0);

      const root = mkdtempSync(join(tmpdir(), `review-bounded-${refusalKind}-`));
      roots.push(root);
      const stateRoot = join(root, 'state');
      const resultsDir = join(root, 'review-results');
      mkdirSync(resultsDir, { recursive: true });

      const pr = 5610;
      const head = HEAD_B;
      const startAt = new Date('2026-12-08T09:00:00Z');
      let tickNow = startAt;
      let alive = false;
      const starts: Array<{ full: boolean }> = [];
      const posts: Array<{ to: string; body: string }> = [];

      const logForAttempt = () => (starts.length === 1
        ? JSON.stringify({
            pr: String(pr),
            refusal: refusalKind,
            ...(refusalKind === 'delta-base-invalid' ? { deltaRefusal: 'saved-review-head-not-ancestor' } : {}),
            headCommit: head,
          })
        : JSON.stringify({ pr: String(pr), reviewed: false, failureReason: 'reviewer-refused-the-diff', headCommit: head }));

      const card = loadCard('review-loop');
      const deps: ReviewLoopDeps = {
        landRows: () => [{ at: startAt.toISOString(), pr, head, event: 'decision', cls: 'review-required' }],
        decide: (): ReviewDecision => ({
          pr,
          primary: 'terra',
          reviewer: null,
          order: ['terra'],
          fallback: [],
          blocked: {},
          claudeAccount: null,
          env: {},
          slot: 0,
          total: 1,
          fingerprint: '',
          line: '',
        }),
        freeSlots: () => 4,
        result: (n, h) => readReviewResultView(resultsDir, n, h),
        alive: () => alive,
        logTail: () => logForAttempt(),
        start: (_n, _h, _rev, _log, opts) => {
          starts.push({ full: Boolean(opts?.full) });
          alive = true;
          return { ok: true, token: `tok-${starts.length}`, pid: 9200 + starts.length };
        },
        release: () => {},
        heartbeat: () => {},
        stop: () => true,
        writeTriage: () => false,
        post: (_key, to, body) => {
          posts.push({ to, body });
          return posts.length;
        },
      };

      const body = createReviewLoopBody({ stateRoot, card }, deps);
      const tick = async () => withPolicies(card.policies, async () => {
        const ctx = { now: tickNow, card } as unknown as BodyCtx;
        const obs = await body.observe(ctx) as Observation;
        const planned = body.plan(obs, ctx);
        for (const step of planned) {
          await body.actions[step.action]!.run(step.target ?? '', { ...ctx, obs, by: 'sim' });
        }
        return planned;
      });

      await tick();
      expect(starts).toEqual([{ full: false }]);

      alive = false;
      tickNow = new Date(startAt.getTime() + 60_000);
      await tick();
      expect(refusalWantsFull(refusalFromLog(logForAttempt()))).toBe(true);

      tickNow = new Date(startAt.getTime() + 120_000);
      await tick();
      expect(starts).toEqual([{ full: false }, { full: true }]);

      for (let i = 0; i < 6; i++) {
        alive = false;
        tickNow = new Date(tickNow.getTime() + 60_000);
        await tick();
      }

      const finalState = readReviewLoopState(join(stateRoot, 'loop-agents', 'review-loop'));
      const countBeforeFreeze = starts.length;
      expect(starts.filter((entry) => entry.full)).toHaveLength(1);
      expect(finalState.fullNext ?? []).toEqual([]);
      expect(finalState.incidents.length).toBeGreaterThan(0);

      for (let i = 0; i < 3; i++) {
        tickNow = new Date(tickNow.getTime() + 60_000);
        await tick();
      }
      expect(starts).toHaveLength(countBeforeFreeze);
    });
  }

  test('self-review-cli: failed full fallback after delta rejection terminates in one attempt without retrying', async () => {
    emitSyntheticSourceDeltaEvent('src/code-edit/source-delta.ts');
    const root = reviewState.root;
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5611-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5611',
      headCommit: HEAD_NORMAL,
      reviewed: true,
      verdict: 'fail',
      mustFix: ['Check bounds'],
      reviewInputChars: 2400,
      reviewDurationMs: 2400,
    }));

    const h = harness({ reviewErrorForApi: new Error('full review backend failed') });
    let prDiffCalls = 0;
    h.deps.gh = buildCompareAndDiffGh(
      h.deps.gh,
      { status: 0, stdout: 'diff --git a/src/code-edit/source-delta.ts b/src/code-edit/source-delta.ts\n+const ok = true;\n', stderr: '' },
      () => { prDiffCalls += 1; },
    );
    delete h.deps.git;

    await expect(runSelfReviewCliCommand(['5611'], { ...OPTS, json: true }, h.deps)).rejects.toThrow('full review backend failed');
    expect(prDiffCalls).toBe(1);
    expect(h.reviewInputs).toHaveLength(1);
  });

  test('self-review-cli: failed merge-base diff during full fallback refuses cleanly with zero reviewer retries', async () => {
    emitSyntheticSourceDeltaEvent('src/code-edit/source-delta.ts');
    const root = reviewState.root;
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5612-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5612',
      headCommit: HEAD_NORMAL,
      reviewed: true,
      verdict: 'fail',
      mustFix: ['Check bounds'],
      reviewInputChars: 2400,
      reviewDurationMs: 2400,
    }));

    const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [] } });
    let prDiffCalls = 0;
    h.deps.gh = buildCompareAndDiffGh(
      h.deps.gh,
      { status: 1, stdout: '', stderr: 'merge-base diff unavailable' },
      () => { prDiffCalls += 1; },
    );
    delete h.deps.git;

    const outcome = await runSelfReviewCliCommand(['5612'], { ...OPTS, json: true }, h.deps);
    expect(outcome.failed).toBe(1);
    expect(prDiffCalls).toBe(1);
    expect(h.reviewInputs).toHaveLength(0);
    expect(outcome.results[0]).toMatchObject({
      reviewed: false,
      refusal: 'merge-base-review-unavailable',
      deltaOutcome: 'refused',
      deltaRefusal: 'merge-base-diff-unavailable',
    });
  });
});
