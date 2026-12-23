import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SourceDeltaManager } from './source-delta.js';
import { runSelfReviewCliCommand } from '../agent-substrate/self-review-cli.js';
import { BASE_NORMAL, HEAD_B, HEAD_NORMAL, OPTS, harness, isolateReviewState } from '../agent-substrate/self-review-cli-test-fixture.js';
import { refusalFromLog, refusalWantsFull } from '../kit/review-loop/index.js';
import type { ReviewDecision } from '../kit/review-mix/index.js';
import { loadCard } from '../loop-agent/card.js';
import { agentHome } from '../loop-agent/memory.js';
import { withPolicies } from '../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../loop-agent/runtime.js';
import { createReviewLoopBody, readReviewResultView, type ReviewLoopDeps } from '../loop-agent/v3/review-loop-kind.js';

const reviewState = isolateReviewState();
const scratchDirs: string[] = [];
afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SourceDeltaManager records per-turn hunks, stats, and history', () => {
  const manager = new SourceDeltaManager();
  manager.beginTurn({ promptPreview: 'delta check', startedAt: '2026-12-08T00:00:00Z' });
  const event = manager.onEditResult({
    filePath: 'src/example.ts',
    file_path: 'src/example.ts',
    oldString: 'const a = 1;\n',
    newString: 'const a = 2;\nconst b = 3;\n',
    originalContent: 'const a = 1;\n',
    newContent: 'const a = 2;\nconst b = 3;\n',
    userModified: false,
    replaceAll: false,
    structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-const a = 1;', '+const a = 2;', '+const b = 3;'] }],
  } as never);
  const snap = manager.endTurn();
  expect(event.file.linesAdded).toBe(2);
  expect(snap?.stats.filesChanged).toBe(1);
  expect(snap?.stats.edits).toBe(1);
  expect(manager.latestTurn()?.turnIndex).toBe(1);
});

describe('REVIEW-TURNAROUND-1: live delta-to-full fallback', () => {
  const cases = [
    {
      name: 'delta-diff-unavailable',
      logLine: JSON.stringify({
        pr: '5502',
        refusal: 'delta-diff-unavailable',
        headCommit: HEAD_B,
      }),
    },
    {
      name: 'delta-base-invalid',
      logLine: JSON.stringify({
        pr: '5502',
        refusal: 'delta-base-invalid',
        deltaRefusal: 'saved-review-head-not-ancestor',
        headCommit: HEAD_B,
      }),
    },
  ] as const;

  for (const row of cases) {
    test(`review-loop settle + review automatically invokes full fallback on ${row.name}`, async () => {
      const root = mkdtempSync(join(tmpdir(), `review-turnaround-${row.name}-`));
      scratchDirs.push(root);
      const stateRoot = join(root, 'state');
      const resultsDir = join(root, 'review-results');
      mkdirSync(resultsDir, { recursive: true });

      const pr = 5502;
      const head = HEAD_B;
      const now = new Date('2026-12-08T09:00:00Z');
      let alive = true;
      let nextTickTime = now;
      const starts: Array<{ pr: number; head: string; full: boolean }> = [];

      expect(refusalWantsFull(refusalFromLog(row.logLine))).toBe(true);

      const card = loadCard('review-loop');
      const deps: ReviewLoopDeps = {
        landRows: () => [{ at: now.toISOString(), pr, head, event: 'decision', cls: 'review-required' }],
        decide: (): ReviewDecision => ({
          pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {},
          claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '',
        }),
        freeSlots: () => 4,
        result: (n, h) => readReviewResultView(resultsDir, n, h),
        alive: () => alive,
        logTail: () => row.logLine,
        start: (n, h, _rev, _log, o) => {
          starts.push({ pr: n, head: h, full: Boolean(o?.full) });
          alive = true;
          return { ok: true, token: `tok-${starts.length}`, pid: 8100 + starts.length };
        },
        release: () => {},
        heartbeat: () => {},
        stop: () => true,
        writeTriage: () => false,
        post: () => null,
      };

      const body = createReviewLoopBody({ stateRoot, card }, deps);
      const runTick = () => withPolicies(card.policies, async () => {
        const ctx = { now: nextTickTime, card } as unknown as BodyCtx;
        const obs = await body.observe(ctx) as Observation;
        const planned = body.plan(obs, ctx);
        for (const pa of planned) {
          await body.actions[pa.action]!.run(pa.target ?? '', { ...ctx, obs, by: 'test' });
        }
      });

      // Tick 1 starts normal delta attempt.
      await runTick();
      expect(starts).toEqual([{ pr, head, full: false }]);

      // Delta attempt fails with refusal -> Tick 2 settles it and queues full fallback automatically.
      alive = false;
      nextTickTime = new Date(now.getTime() + 60_000);
      await runTick();

      // Tick 3 launches full fallback (`full: true`) automatically without any opt-in flag.
      nextTickTime = new Date(now.getTime() + 120_000);
      await runTick();
      expect(starts).toEqual([
        { pr, head, full: false },
        { pr, head, full: true },
      ]);
      expect(agentHome(stateRoot, 'review-loop').length).toBeGreaterThan(0);
    });
  }

  test('self-review-cli automatically falls back to merge-base full review on delta-diff-unavailable', async () => {
    const root = reviewState.root;
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Fix bug'],
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));

    // REVIEW-DELTA-FROM-R2 (#45169): the merge-base fallback still judges the saved review's findings, so the reviewer answers them.
    const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED | src/full.ts:1 the bug is gone'] } });
    const baseGh = h.deps.gh;
    h.deps.gh = (args, timeout) => {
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
        return { status: 0, stdout: 'diff --git a/src/full.ts b/src/full.ts\n+full fallback\n', stderr: '' };
      }
      const res = baseGh(args, timeout);
      if (args[0] === 'pr' && args[1] === 'view' && res.status === 0
        && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
        return { ...res, stdout: JSON.stringify({ ...JSON.parse(res.stdout), headRefOid: HEAD_B, baseRefOid: BASE_NORMAL }) };
      }
      return res;
    };
    // No git seam injected -> delta falls back to `/compare/` diff (406 -> delta-diff-unavailable) -> full fallback.
    delete h.deps.git;
    const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true }, h.deps);
    expect(outcome.failed).toBe(0);
    expect(outcome.results[0]).toMatchObject({
      reviewed: true,
      verdict: 'pass',
      deltaHeal: { cause: 'delta-diff-unavailable', prescription: 'merge-base-review' },
    });
    expect(h.reviewInputs).toHaveLength(1);
    expect(h.reviewInputs[0]!.prDiff).toContain('+full fallback');
  });
});
