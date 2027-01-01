import { describe, expect, test } from 'bun:test';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderReview, reviewPullRequest } from './pr-reviewer.js';
import { parseExcerptRequests, runSelfReviewCliCommand } from './self-review-cli.js';
import { BASE_NORMAL, HEAD_NORMAL, OPTS, REVIEW_FIXTURE_MODEL, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

const state = isolateReviewState();

function buildLargeSource(token = 'WIDENED_TARGET_TOKEN'): string {
  const lines: string[] = [];
  for (let i = 1; i <= 260; i += 1) {
    lines.push(i === 135
      ? `export function targetFn(): string { return '${token}'; }`
      : `export function pad${i}(): string { return '${'p'.repeat(50)}-${i}'; }`);
  }
  return lines.join('\n');
}

describe('parseExcerptRequests', () => {
  test('parses file and line ranges while ignoring structured delta/scene rows and invalid paths', () => {
    const parsed = parseExcerptRequests([
      'DELTA-FINDING 1: FIXED',
      'DELTA-EDGE 1: RESOLVED | src/a.ts:10',
      'FINDING-SCENE 1: MY-SCENE | src/a.ts:20',
      'src/agent-substrate/self-review-cli.ts:120-180',
      '`src/foo/bar.ts#L42` — check helper',
      'src/foo/baz.ts lines 80-40',
      'package.json:10',
      '../outside.ts:10-20',
      '/etc/passwd:1-5',
      'src/zero.ts:0-10',
    ]);
    expect(parsed).toEqual([
      { path: 'src/agent-substrate/self-review-cli.ts', start: 120, end: 180 },
      { path: 'src/foo/bar.ts', start: 42, end: 42 },
      { path: 'src/foo/baz.ts', start: 40, end: 80 },
      { path: 'package.json', start: 10, end: 10 },
    ]);
  });
});

describe('REVIEW-EXCERPT-NOT-SHOWN', () => {
  test('completed role review does not construct an unused API reviewer', async () => {
    const h = harness();
    let roleCalls = 0;
    let apiCalls = 0;
    h.deps.reviewPullRequest = reviewPullRequest;
    h.deps.renderReview = renderReview;
    h.deps.makeRoleReviewerLlm = (_spec, options) => ({
      backend: 'claude',
      llm: async () => {
        roleCalls += 1;
        options.onResolved?.('acp:claude', 'claude-sonnet-4-6');
        return 'VERDICT: PASS\nREQUIREMENT-CHECK:\n- goal: verified\n- split: single\n- universe: sim\n- coreEdge: core\nMOCK-FIRST-CLASSIFICATION:';
      },
    });
    h.deps.makeApiLlm = () => { apiCalls += 1; throw new Error('API construction failed'); };
    const outcome = await runSelfReviewCliCommand(
      ['5507'], { ...OPTS, json: true, roleReviewer: { provider: 'claude-acp' } }, h.deps,
    );
    expect(roleCalls).toBe(1);
    expect(apiCalls).toBe(0);
    expect(outcome.failed).toBe(0);
    expect(outcome.results[0]).toMatchObject({ reviewed: true, verdict: 'pass', reviewRoute: 'acp' });
  });

  test('widens excerpt and re-asks through reviewerMix without spending an extra round', async () => {
    const largeBody = buildLargeSource('MIX_WIDENED_TOKEN');
    const prompts: string[] = [];
    const replies = [
      [
        'VERDICT: WARN',
        'SHOULD-FIX:',
        '- [edge scene=REVIEW-EXCERPT-NOT-SHOWN] src/large-helper.ts:130-140 미포함',
        'REQUIREMENTS:',
        '- src/large-helper.ts:130-140',
        'MOCK-FIRST-CLASSIFICATION:',
      ].join('\n'),
      [
        'VERDICT: PASS',
        'REQUIREMENT-CHECK:',
        '- goal: verified',
        '- split: single',
        '- universe: sim',
        '- coreEdge: core',
        'MOCK-FIRST-CLASSIFICATION:',
      ].join('\n'),
    ];
    const h = harness({
      ghDiff: {
        status: 0,
        stdout: 'diff --git a/src/caller.ts b/src/caller.ts\n--- a/src/caller.ts\n+++ b/src/caller.ts\n@@ -1 +1 @@\n+call()\n',
        stderr: '',
      },
    });
    const baseGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/large-helper.ts')) {
        return { status: 0, stdout: largeBody, stderr: '' };
      }
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/caller.ts')) {
        return { status: 0, stdout: 'export const call = () => 1;\n', stderr: '' };
      }
      return baseGh(args, timeoutMs);
    };
    h.deps.readReferencedFile = (path) => (
      path === 'src/large-helper.ts' ? { kind: 'ok', contents: largeBody } : { kind: 'missing' }
    );
    h.deps.reviewPullRequest = reviewPullRequest;
    h.deps.renderReview = renderReview;
    h.deps.makeApiLlm = (model, options) => async (prompt) => {
      options?.onResolved?.('openai-codex', model);
      prompts.push(prompt);
      return replies.shift() ?? '';
    };
    h.deps.decideReviewer = (pr) => ({
      pr, primary: 'sol', reviewer: 'sol', order: ['sol'], fallback: [], blocked: {},
      claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: 'reviewer=sol', line: '[review-mix]', mix: { sol: 1 },
    } as never);

    const outcome = await runSelfReviewCliCommand(
      ['5504'],
      { ...OPTS, model: undefined, reviewerMix: undefined, context: ['src/large-helper.ts'], noContextPack: true, json: true },
      h.deps,
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toContain('MIX_WIDENED_TOKEN');
    expect(prompts[1]).toContain('MIX_WIDENED_TOKEN');
    expect(outcome.failed).toBe(0);
    expect(outcome.results[0]?.verdict).toBe('pass');
    const saved = readdirSync(join(state.root, 'review-results')).filter((f) => f.endsWith('.json'));
    expect(saved).toHaveLength(1);
  });

  test('failure during re-ask never becomes pass or done, and retries respect max_retries', async () => {
    const largeBody = buildLargeSource('ERR_WIDENED_TOKEN');
    const prompts: string[] = [];
    const h = harness({
      ghDiff: {
        status: 0,
        stdout: 'diff --git a/src/caller.ts b/src/caller.ts\n--- a/src/caller.ts\n+++ b/src/caller.ts\n@@ -1 +1 @@\n+call()\n',
        stderr: '',
      },
    });
    const baseGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/large-helper.ts')) {
        return { status: 0, stdout: largeBody, stderr: '' };
      }
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/caller.ts')) {
        return { status: 0, stdout: 'export const call = () => 1;\n', stderr: '' };
      }
      return baseGh(args, timeoutMs);
    };
    h.deps.readReferencedFile = (path) => (
      path === 'src/large-helper.ts' ? { kind: 'ok', contents: largeBody } : { kind: 'missing' }
    );
    h.deps.reviewPullRequest = reviewPullRequest;
    h.deps.renderReview = renderReview;
    let call = 0;
    h.deps.makeApiLlm = (model, options) => async (prompt) => {
      options?.onResolved?.('openai-codex', model);
      prompts.push(prompt);
      call += 1;
      if (call === 1) {
        return [
          'VERDICT: WARN',
          'REQUIREMENTS:',
          '- src/large-helper.ts:130-140',
          'MOCK-FIRST-CLASSIFICATION:',
        ].join('\n');
      }
      throw new Error('simulated timeout on re-ask');
    };

    const outcome = await runSelfReviewCliCommand(
      ['5505'],
      { ...OPTS, model: REVIEW_FIXTURE_MODEL, context: ['src/large-helper.ts'], noContextPack: true, json: true },
      h.deps,
    );
    expect(prompts).toHaveLength(2);
    expect(outcome.failed).toBe(1);
    expect(outcome.results[0]?.reviewed).toBe(false);
    expect(outcome.results[0]?.verdict).toBeNull();

    // Also verify delta round with DELTA-FINDING + line request works and does not treat DELTA-FINDING as an excerpt request.
    mkdirSync(join(state.root, 'review-results'), { recursive: true });
    writeFileSync(join(state.root, 'review-results', `pr-5506-${BASE_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5506', headCommit: BASE_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'],
      reviewInputChars: 1000, reviewDurationMs: 1000,
    }));
    const prevGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      if (args[0] === 'api' && (args[1] ?? '').includes('/compare/') && !args.includes('Accept: application/vnd.github.diff')) {
        return {
          status: 0,
          stdout: JSON.stringify({
            status: 'ahead',
            merge_base_commit: { sha: BASE_NORMAL },
            ahead_by: 1,
            commits: [{ sha: HEAD_NORMAL, parents: [{ sha: BASE_NORMAL }] }],
          }),
          stderr: '',
        };
      }
      return prevGh(args, timeoutMs);
    };
    h.deps.git = (args) => {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_NORMAL}\trefs/heads/feature/review\n`, stderr: '' };
      if (args.includes('rev-parse')) return { status: 0, stdout: '', stderr: '' };
      if (args.includes('diff') && args.includes(BASE_NORMAL) && args.includes(HEAD_NORMAL)) {
        return { status: 0, stdout: 'diff --git a/src/caller.ts b/src/caller.ts\n+call()\n', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'not in fixture' };
    };
    const deltaPrompts: string[] = [];
    let deltaCall = 0;
    h.deps.makeApiLlm = (model, options) => async (prompt) => {
      options?.onResolved?.('openai-codex', model);
      deltaPrompts.push(prompt);
      deltaCall += 1;
      if (deltaCall === 1) {
        return [
          'VERDICT: WARN',
          'REQUIREMENTS:',
          '- DELTA-FINDING 1: FIXED',
          '- src/large-helper.ts:130-140',
          'MOCK-FIRST-CLASSIFICATION:',
        ].join('\n');
      }
      return [
        'VERDICT: PASS',
        'REQUIREMENTS:',
        '- DELTA-FINDING 1: FIXED',
        'MOCK-FIRST-CLASSIFICATION:',
      ].join('\n');
    };
    const deltaOutcome = await runSelfReviewCliCommand(
      ['5506'],
      { ...OPTS, model: REVIEW_FIXTURE_MODEL, context: ['src/large-helper.ts'], noContextPack: true, json: true, sinceReview: 'pr' },
      h.deps,
    );
    expect(deltaPrompts).toHaveLength(2);
    expect(deltaPrompts[1]).toContain('ERR_WIDENED_TOKEN');
    expect(deltaOutcome.failed).toBe(0);
    expect(deltaOutcome.results[0]?.verdict).toBe('pass');
  });

  test('uses only head-bound content (ignores local --context and worktree fallback)', async () => {
    const headBody = buildLargeSource('HEAD_ONLY_EXCERPT_TOKEN');
    const localStaleBody = buildLargeSource('LOCAL_STALE_CONTEXT_TOKEN');
    const worktreeBody = buildLargeSource('WORKTREE_FALLBACK_TOKEN');

    // 1a: --context has stale local content, PR head has HEAD_ONLY_EXCERPT_TOKEN -> must use PR head
    const promptsA: string[] = [];
    const repliesA = [
      'VERDICT: WARN\nREQUIREMENTS:\n- src/large-helper.ts:130-140\nMOCK-FIRST-CLASSIFICATION:',
      'VERDICT: PASS\nREQUIREMENT-CHECK:\n- goal: verified\n- split: single\n- universe: sim\n- coreEdge: core\nMOCK-FIRST-CLASSIFICATION:',
    ];
    const hA = harness({
      ghDiff: {
        status: 0,
        stdout: 'diff --git a/src/caller.ts b/src/caller.ts\n--- a/src/caller.ts\n+++ a/src/caller.ts\n@@ -1 +1 @@\n+call()\n',
        stderr: '',
      },
    });
    const baseGhA = hA.deps.gh;
    hA.deps.gh = (args, timeoutMs) => {
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/large-helper.ts')) {
        return { status: 0, stdout: headBody, stderr: '' };
      }
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/caller.ts')) {
        return { status: 0, stdout: 'export const call = () => 1;\n', stderr: '' };
      }
      return baseGhA(args, timeoutMs);
    };
    hA.deps.readReferencedFile = (path) => (
      path === 'src/large-helper.ts' ? { kind: 'ok', contents: localStaleBody } : { kind: 'missing' }
    );
    hA.deps.reviewPullRequest = reviewPullRequest;
    hA.deps.renderReview = renderReview;
    hA.deps.makeApiLlm = (model, options) => async (prompt) => {
      options?.onResolved?.('openai-codex', model);
      promptsA.push(prompt);
      return repliesA.shift() ?? '';
    };
    const outcomeA = await runSelfReviewCliCommand(
      ['5508'],
      { ...OPTS, model: REVIEW_FIXTURE_MODEL, context: ['src/large-helper.ts'], noContextPack: true, json: true },
      hA.deps,
    );
    expect(promptsA).toHaveLength(2);
    expect(promptsA[1]).toContain('HEAD_ONLY_EXCERPT_TOKEN');
    expect(promptsA[1]).not.toContain('LOCAL_STALE_CONTEXT_TOKEN');
    expect(outcomeA.results[0]?.verdict).toBe('pass');

    // 1b: remote fails and no local git commit -> must NOT fall back to worktree readReferencedFile
    const promptsB: string[] = [];
    const hB = harness({
      ghDiff: {
        status: 0,
        stdout: 'diff --git a/src/caller.ts b/src/caller.ts\n--- a/src/caller.ts\n+++ a/src/caller.ts\n@@ -1 +1 @@\n+call()\n',
        stderr: '',
      },
    });
    const baseGhB = hB.deps.gh;
    hB.deps.gh = (args, timeoutMs) => {
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/worktree-only.ts')) {
        return { status: 1, stdout: '', stderr: 'HTTP 500 Internal Server Error' };
      }
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/caller.ts')) {
        return { status: 0, stdout: 'export const call = () => 1;\n', stderr: '' };
      }
      return baseGhB(args, timeoutMs);
    };
    hB.deps.readReferencedFile = (path) => (
      path === 'src/worktree-only.ts' ? { kind: 'ok', contents: worktreeBody } : { kind: 'missing' }
    );
    hB.deps.reviewPullRequest = reviewPullRequest;
    hB.deps.renderReview = renderReview;
    hB.deps.makeApiLlm = (model, options) => async (prompt) => {
      options?.onResolved?.('openai-codex', model);
      promptsB.push(prompt);
      return [
        'VERDICT: FAIL',
        'MUST-FIX:',
        '- [core] src/worktree-only.ts:130-140 미확인',
        'REQUIREMENTS:',
        '- src/worktree-only.ts:130-140',
        'MOCK-FIRST-CLASSIFICATION:',
        '- CODE-DEFECT: src/worktree-only.ts:130-140 미확인',
      ].join('\n');
    };
    const outcomeB = await runSelfReviewCliCommand(
      ['5509'],
      { ...OPTS, model: REVIEW_FIXTURE_MODEL, noContextPack: true, json: true },
      hB.deps,
    );
    expect(promptsB).toHaveLength(1);
    expect(outcomeB.results[0]?.verdict).toBe('fail');
  });

  test('delivers long widened excerpt in full even when multiple large --context items exhaust 12k budget', async () => {
    const longRangeLines: string[] = [];
    for (let i = 1; i <= 200; i += 1) {
      longRangeLines.push(i === 90
        ? `export function middleRangeTarget(): string { return 'LONG_RANGE_MIDDLE_TOKEN_90'; }`
        : `export function rangeLine${i}(): string { return '${'r'.repeat(45)}-${i}'; }`);
    }
    const longRangeBody = longRangeLines.join('\n');
    const largeContextBody = 'c'.repeat(5_000);
    const prompts: string[] = [];
    const replies = [
      'VERDICT: WARN\nREQUIREMENTS:\n- src/long-range.ts:50-130\nMOCK-FIRST-CLASSIFICATION:',
      'VERDICT: PASS\nREQUIREMENT-CHECK:\n- goal: verified\n- split: single\n- universe: sim\n- coreEdge: core\nMOCK-FIRST-CLASSIFICATION:',
    ];
    const h = harness({
      ghDiff: {
        status: 0,
        stdout: 'diff --git a/src/caller.ts b/src/caller.ts\n--- a/src/caller.ts\n+++ a/src/caller.ts\n@@ -1 +1 @@\n+call()\n',
        stderr: '',
      },
    });
    const baseGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/long-range.ts')) {
        return { status: 0, stdout: longRangeBody, stderr: '' };
      }
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/caller.ts')) {
        return { status: 0, stdout: 'export const call = () => 1;\n', stderr: '' };
      }
      return baseGh(args, timeoutMs);
    };
    const contextPaths = ['ctx/a.ts', 'ctx/b.ts', 'ctx/c.ts', 'ctx/d.ts', 'ctx/e.ts'];
    h.deps.readReferencedFile = (path) => (
      contextPaths.includes(path) ? { kind: 'ok', contents: largeContextBody } : { kind: 'missing' }
    );
    h.deps.reviewPullRequest = reviewPullRequest;
    h.deps.renderReview = renderReview;
    h.deps.makeApiLlm = (model, options) => async (prompt) => {
      options?.onResolved?.('openai-codex', model);
      prompts.push(prompt);
      return replies.shift() ?? '';
    };
    const outcome = await runSelfReviewCliCommand(
      ['5510'],
      { ...OPTS, model: REVIEW_FIXTURE_MODEL, context: contextPaths, noContextPack: true, json: true },
      h.deps,
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('LONG_RANGE_MIDDLE_TOKEN_90');
    expect(outcome.failed).toBe(0);
    expect(outcome.results[0]?.verdict).toBe('pass');
  });
});
