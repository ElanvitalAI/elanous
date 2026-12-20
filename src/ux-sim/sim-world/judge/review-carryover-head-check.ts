import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { consolidateDeltaBase, runSelfReviewCliCommand, type SavedReviewForDelta } from '../../../agent-substrate/self-review-cli.js';
import { harness, BASE_NORMAL, OPTS } from './review-verdict-devices.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Reconstructed minimal review records from #46942, the OP comment and the two pinned code revisions.
// These are scenario inputs, not verbatim reviewer transcripts.
const original = "waiverReason undefined skips validation and includes('baseline') accepts 'not a baseline issue'. Reject non-baseline waivers.";
const r1Head = 'a4a2557c38001066a1c24b91596d0cdefc32203f';
const repaired = '5512d41584a830a81f44a9b1232b60873984fc44';
const currentHead = '6623e52695b941b92055b0c2343c71984a95fd55';
const carriedMustFix = [
  `앞 지적(직전 head must #1): ${original} — 근거: index.ts:67 now checks baseline === true but ignores wording`,
  `앞 지적(직전 head must #2): ${original} — 근거: win-real-machine.ts:131 uses runner receipts instead of wording`,
];

type CarryoverOutcome = {
  verdict?: string;
  mustFix: string[];
  deltaOutcome?: string;
  deltaFindings: Array<{ finding: string; status: string; evidence?: string }>;
  deltaPrior?: { input: number; shown: number; merged: number; droppedFixed: number; carried: number; maxFindings: number };
  promptIntent: string;
  promptDiff: string;
};

async function runCarryoverCase(root: string, name: string, diffText: string): Promise<CarryoverOutcome> {
  const subRoot = join(root, name);
  const dir = join(subRoot, 'review-results');
  mkdirSync(dir, { recursive: true });
  const r1Path = join(dir, 'r1.json');
  writeFileSync(r1Path, JSON.stringify({
    pr: '46942', headCommit: r1Head, verdict: 'fail', reviewed: true,
    reviewDurationMs: 60_000, reviewInputChars: 100_000, mustFix: [original],
  }));
  utimesSync(r1Path, 1, 1);
  writeFileSync(join(dir, 'r1fd.json'), JSON.stringify({
    pr: '46942', headCommit: repaired, verdict: 'fail', reviewed: true,
    reviewDurationMs: 60_000, reviewInputChars: 100_000, mustFix: carriedMustFix,
  }));

  const h = harness({ ghDiff: { status: 0, stdout: diffText, stderr: '' } });
  const baseGh = h.deps.gh;
  h.deps.gh = (args, timeoutMs) => {
    if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          status: 'ahead',
          merge_base_commit: { sha: repaired },
          ahead_by: 1,
          commits: [{ sha: currentHead, parents: [{ sha: repaired }] }],
        }),
        stderr: '',
      };
    }
    const res = baseGh(args, timeoutMs);
    if (args[0] === 'pr' && args[1] === 'view' && res.status === 0) {
      const parsed = JSON.parse(res.stdout) as Record<string, unknown>;
      if ('headRefOid' in parsed) parsed.headRefOid = currentHead;
      if ('baseRefOid' in parsed) parsed.baseRefOid = BASE_NORMAL;
      return { ...res, stdout: JSON.stringify(parsed) };
    }
    return res;
  };
  h.deps.git = (args) => {
    if (args[0] === 'ls-remote') return { status: 0, stdout: `${currentHead}\trefs/heads/feature/review\n`, stderr: '' };
    if (args.includes('rev-parse')) return { status: 0, stdout: '', stderr: '' };
    if (args.includes('diff') && args.includes(repaired) && args.includes(currentHead)) {
      return { status: 0, stdout: diffText, stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'not in this fixture' };
  };
  const baseReview = h.deps.reviewPullRequest;
  h.deps.reviewPullRequest = async (input, llm) => {
    await baseReview(input, llm);
    const hasHeadCheck = input.phaseIntent.includes('Reassess each original requirement against the current head')
      && input.phaseIntent.includes("includes('baseline')");
    if (!hasHeadCheck) {
      return { verdict: 'fail', reviewed: true, mustFix: ['Missing DELTA_HEAD_CHECK in prompt'], shouldFix: [] };
    }
    if (input.prDiff.includes('matchesRunnerBaseline')) {
      return {
        verdict: 'fail', reviewed: true, mustFix: [], shouldFix: [],
        requirements: ['DELTA-FINDING 1: FIXED | OP-DECISION index.ts:67 and matchesRunnerBaseline reject non-baselines. Wording is a separate design question.'],
      };
    }
    if (input.prDiff.includes('index.ts:67')) {
      return {
        verdict: 'fail', reviewed: true, mustFix: [], shouldFix: [],
        requirements: ['DELTA-FINDING 1: OPEN | OP-DECISION index.ts:67 requires a baseline and runner proof. Is negative wording independently forbidden?'],
      };
    }
    return {
      verdict: 'fail', reviewed: true, mustFix: [original], shouldFix: [],
      requirements: ["DELTA-FINDING 1: OPEN | index.ts:61 still accepts 'not a baseline issue'"],
    };
  };

  const prevStateDir = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = subRoot;
  try {
    const outcome = await runSelfReviewCliCommand(['46942'], { ...OPTS, intent: original, json: true }, h.deps);
    const row = (outcome.results[0] ?? {}) as Record<string, any>;
    return {
      verdict: row.verdict,
      mustFix: Array.isArray(row.mustFix) ? row.mustFix : [],
      deltaOutcome: row.deltaOutcome,
      deltaFindings: Array.isArray(row.deltaFindings) ? row.deltaFindings : [],
      deltaPrior: row.deltaPrior,
      promptIntent: h.reviewInputs[0]?.phaseIntent ?? '',
      promptDiff: h.reviewInputs[0]?.prDiff ?? '',
    };
  } finally {
    if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevStateDir;
  }
}

export async function replayCarryover(root: string) {
  const conflict = await runCarryoverCase(root, 'conflict', 'diff --git a/index.ts b/index.ts\n+// index.ts:67 baseline === true\n');
  const fixed = await runCarryoverCase(root, 'fixed', 'diff --git a/index.ts b/index.ts\n+// index.ts:67 and matchesRunnerBaseline\n');
  const remains = await runCarryoverCase(root, 'remains', "diff --git a/index.ts b/index.ts\n+// index.ts:61 still accepts 'not a baseline issue'\n");
  const security = consolidateDeltaBase<SavedReviewForDelta>({
    file: 'r1fd.json', headCommit: repaired,
    reviewDurationMs: 1500, reviewInputChars: 3000,
    mustFix: ['auth bypass', 'token leak', 'command injection', 'data loss']
      .map((risk, i) => `앞 지적(직전 head must #${i + 1}): Unsafe operation — 근거: ${risk}`),
    result: { securityFindings: ['Unsafe operation'] },
  }, []);
  return {
    intent: conflict.promptIntent,
    receipt: conflict.deltaPrior,
    conflict,
    fixed,
    remains,
    security,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CARRYOVER-HEAD-CHECK',
  title: 'Reassess carried musts against the original requirement at the new head',
  async run(ctx) {
    const { intent, conflict, fixed, remains, security, receipt } = await replayCarryover(ctx.universeRoot);
    ctx.recorder.event('carryover', { receipt, conflict, fixed, remains, security: security.security });
    if (!intent.includes('Reassess each original requirement against the current head') || !intent.includes('OP-DECISION')
      || !intent.includes("includes('baseline')") || receipt?.shown !== 1 || receipt.merged !== 1
      || conflict.deltaOutcome !== 'reviewed' || conflict.deltaFindings.length !== 1 || conflict.mustFix.length !== 1
      || !conflict.deltaFindings[0]?.evidence?.includes('OP-DECISION')
      || !conflict.promptDiff.includes('index.ts:67')) return simWorldFailure('Expected one pending OP decision');
    if (fixed.deltaOutcome !== 'reviewed' || fixed.mustFix.length !== 0 || fixed.deltaFindings[0]?.status !== 'fixed'
      || !fixed.deltaFindings[0].evidence?.includes('OP-DECISION')
      || !fixed.promptDiff.includes('matchesRunnerBaseline')) return simWorldFailure('Explicit repair judgment lost');
    if (remains.deltaOutcome !== 'reviewed' || remains.mustFix.length !== 1 || !remains.mustFix[0]?.includes('index.ts:61 still accepts')
      || remains.deltaFindings[0]?.status !== 'open') return simWorldFailure('Persistent defect lost');
    if (security.security?.filter(Boolean).length !== 4) return simWorldFailure('Security rows merged');
    return { ok: true };
  },
}];
