import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../agent-substrate/self-review-cli.js';
import { BASE_NORMAL, HEAD_A, HEAD_B, OPTS, harness, isolateReviewState } from '../../agent-substrate/self-review-cli-test-fixture.js';
import type { ReviewResult } from '../../agent-substrate/pr-reviewer.js';
import { replayCarryover } from '../../ux-sim/sim-world/judge/review-carryover-head-check.js';
import { consolidateDeltaPrior } from './delta-prior.js';
import { loadInterRoundPolicy } from './inter-round.js';

const cliState = isolateReviewState();

test('REVIEW-CARRYOVER-HEAD-CHECK #46942 conflict, alternate repair and persistent defect', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carryover-'));
  try {
    const { intent, receipt, conflict, fixed, remains, security } = await replayCarryover(root);
    expect(intent).toContain('Reassess each original requirement against the current head');
    expect(receipt).toMatchObject({ shown: 1, merged: 1 });
    expect(conflict.promptDiff).toContain('index.ts:67');
    expect(conflict).toMatchObject({ deltaOutcome: 'reviewed', deltaFindings: [{ status: 'open', evidence: expect.stringContaining('OP-DECISION') }] });
    expect(conflict.mustFix.length).toBe(1);
    expect(fixed.promptDiff).toContain('matchesRunnerBaseline');
    expect(fixed).toMatchObject({ deltaOutcome: 'reviewed', mustFix: [], deltaFindings: [{ status: 'fixed', evidence: expect.stringContaining('OP-DECISION') }] });
    expect(remains.deltaOutcome).toBe('reviewed');
    expect(remains.mustFix).toEqual([expect.stringContaining('index.ts:61 still accepts')]);
    expect(security.security).toEqual([true, true, true, true]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('REVIEW-CARRYOVER-HEAD-CHECK distinct requirements sharing a symbol survive', () => {
  const rows = consolidateDeltaPrior(['`checkReceipt` accepts missing reasons', '`checkReceipt` ignores runner identity'], loadInterRoundPolicy());
  expect(rows.receipt.shown).toBe(2);
});

test('REVIEW-CARRYOVER-HEAD-CHECK every security class keeps separate evidence and bypasses historical FIXED', () => {
  for (const risk of ['auth bypass', 'token leak', 'command injection', 'data loss']) {
    const rows = consolidateDeltaPrior([
      `앞 지적(직전 head must #1): ${risk} — 근거: first.ts:1`,
      `앞 지적(직전 head must #2): ${risk} — 근거: second.ts:2`,
    ], loadInterRoundPolicy(), { fixed: [risk] });
    expect(rows.shown.map(row => row.security4)).toEqual([true, true]);
  }
});

test('runSelfReviewCliCommand isolates external reviewer boundary and verifies current-head requirement reassessment and single carryover count', async () => {
  const original = "waiverReason undefined skips validation and includes('baseline') accepts 'not a baseline issue'. Reject non-baseline waivers.";
  const currentHeadDiff = 'diff --git a/index.ts b/index.ts\n@@ -64,1 +64,2 @@\n+if (baseline !== true) return false;\n';

  const fullPrDiff = [
    currentHeadDiff,
    'diff --git a/win-real-machine.ts b/win-real-machine.ts\n@@ -130,1 +130,2 @@\n+const receipt = true;\n',
  ].join('');

  const runCase = async (review: ReviewResult) => {
    const dir = join(cliState.root, 'review-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `prior-46942-${HEAD_A.slice(0, 12)}.json`), JSON.stringify({
      pr: '46942',
      headCommit: HEAD_A,
      reviewed: true,
      verdict: 'fail',
      mustFix: [
        `앞 지적(직전 head must #1): ${original} — 근거: index.ts:67 now checks baseline === true but ignores wording`,
        `앞 지적(직전 head must #2): ${original} — 근거: win-real-machine.ts:131 uses runner receipts instead of wording`,
      ],
      reviewInputChars: 100_000,
      reviewDurationMs: 60_000,
    }));

    const h = harness({ review, ghDiff: { status: 0, stdout: fullPrDiff, stderr: '' } });
    const originalGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
        const isDelta = (args[1] ?? '').includes(`${HEAD_A}...${HEAD_B}`);
        if (args.includes('Accept: application/vnd.github.diff')) {
          return { status: 0, stdout: isDelta ? currentHeadDiff : fullPrDiff, stderr: '' };
        }
        return {
          status: 0,
          stdout: JSON.stringify({
            status: 'ahead',
            merge_base_commit: { sha: isDelta ? HEAD_A : BASE_NORMAL },
            ahead_by: 1,
            commits: [{ sha: HEAD_B, parents: [{ sha: isDelta ? HEAD_A : BASE_NORMAL }] }],
          }),
          stderr: '',
        };
      }
      const res = originalGh(args, timeoutMs);
      if (args[0] === 'pr' && args[1] === 'view' && res.status === 0
        && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
        return { ...res, stdout: JSON.stringify({ ...JSON.parse(res.stdout), headRefOid: HEAD_B }) };
      }
      return res;
    };
    h.deps.git = (args) => {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
      if (args.includes('rev-parse')) return { status: 0, stdout: '', stderr: '' };
      if (args.includes('diff') && args.includes(HEAD_A) && args.includes(HEAD_B)) {
        return { status: 0, stdout: currentHeadDiff, stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'not in this fixture' };
    };

    const outcome = await runSelfReviewCliCommand(['46942'], { ...OPTS, json: true }, h.deps);
    return { outcome, input: h.reviewInputs[0] };
  };

  const openCase = await runCase({
    verdict: 'fail',
    reviewed: true,
    mustFix: [],
    shouldFix: [],
    requirements: ['DELTA-FINDING 1: OPEN | OP-DECISION index.ts:67 requires a baseline and runner proof. Is negative wording independently forbidden?'],
  });
  expect(openCase.input?.phaseIntent).toContain('Reassess each original requirement against the current head');
  expect(openCase.input?.phaseIntent).toContain('OP-DECISION');
  expect(openCase.input?.phaseIntent).toContain(original);
  expect(openCase.input?.phaseIntent).toContain('앞 지적(직전 head must #1)');
  expect(openCase.input?.phaseIntent).not.toContain('앞 지적(직전 head must #2)');
  expect(openCase.input?.prDiff).toContain('if (baseline !== true) return false;');
  expect(openCase.outcome.results[0]).toMatchObject({
    reviewed: true,
    verdict: 'fail',
    deltaPrior: { input: 2, shown: 1, merged: 1, droppedFixed: 0, carried: 0 },
    deltaFindings: [{ status: 'open', evidence: expect.stringContaining('OP-DECISION') }],
  });
  expect((openCase.outcome.results[0]?.mustFix as string[] | undefined)?.length).toBe(1);

  rmSync(join(cliState.root, 'review-results'), { recursive: true, force: true });

  const fixedCase = await runCase({
    verdict: 'pass',
    reviewed: true,
    mustFix: [],
    shouldFix: [],
    requirements: ['DELTA-FINDING 1: FIXED | OP-DECISION index.ts:67 and matchesRunnerBaseline reject non-baselines. Wording is a separate design question.'],
  });
  expect(fixedCase.outcome.failed).toBe(0);
  expect(fixedCase.outcome.results[0]).toMatchObject({
    reviewed: true,
    verdict: 'pass',
    mustFix: [],
    deltaPrior: { input: 2, shown: 1, merged: 1, droppedFixed: 0, carried: 0 },
    deltaFindings: [{ status: 'fixed', evidence: expect.stringContaining('OP-DECISION') }],
  });
});
