import { fixtureConfigRoot } from './fixture-config-root.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assessDeltaReview, runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { BASE_NORMAL, HEAD_B, HEAD_C, HEAD_D, HEAD_NORMAL, OPTS, REVIEW_FIXTURE_MODEL, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { livePrHeadRetrySpent } from '../../../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { parseReviewResult, reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const PR = 46088;
const prior = ['one.ts:1 wrong result', 'two.ts:2 stale read', 'three.ts:3 dropped update',
  'four.ts:4 wrong branch', 'five.ts:5 missing error'];
const fixed = prior.map((_, i) => `DELTA-FINDING ${i + 1}: FIXED`);
const extra = 'DELTA-FINDING 6: OPEN | six.ts:6';
const diff = (size: number) => 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+' + 'x'.repeat(size) + '\n';
const fail = (reason: string, detail: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(detail) });
const reply = (rows: string[]) => ({ ...parseReviewResult(['VERDICT: PASS', 'REQUIREMENTS:',
  ...rows.map(row => `- ${row}`)].join('\n')), reviewed: true });

export async function runDeltaMergeFixture(root: string, options: {
  merge: boolean; overBudget: boolean; rows?: string[]; fullFailure?: string; explicitBaseline?: boolean; saveMergeOnly?: boolean; busy?: boolean; acp?: boolean;
  /** the reviewer's words to a prompt: the real reviewer reads them */ says?: (prompt: string) => string; deltaChars?: number; /** the content of a file read at the head */ file?: (path: string) => string; /** the first earlier finding */ first?: string; /** the files this PR adds */ newFiles?: readonly string[];
}) {
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  const restoreConfig = fixtureConfigRoot(root);
  try {
    const results = join(root, 'review-results');
    mkdirSync(results, { recursive: true });
    writeFileSync(join(results, `baseline-${PR}-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: String(PR), headCommit: HEAD_NORMAL, currentHeadCommit: HEAD_NORMAL, stale: false, reviewed: true,
      verdict: options.saveMergeOnly ? 'pass' : 'fail', mustFix: options.saveMergeOnly ? [] : options.first ? [options.first, ...prior.slice(1)] : prior,
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));
    const authored = diff(options.deltaChars ?? (options.overBudget ? 179_198 : 30));
    // Prior findings belong to this PR, even when its latest interdiff only changes x.ts.
    const full = diff(179_198) + ['one.ts', 'two.ts', 'three.ts', 'four.ts', 'five.ts']
      .map(file => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+new\n`).join('');
    const h = harness({ reviews: [
      reply(options.rows ?? [extra]),
      options.fullFailure
        ? { reviewed: false, verdict: 'fail', mustFix: [], shouldFix: [], failureReason: options.fullFailure }
        : reply([]),
    ] });
    if (options.acp) {
      h.deps.makeAcpLlm = opts => async () => {
        opts.onResolved?.(`acp:${opts.backend}`, opts.model ?? opts.backend);
        return ['VERDICT: PASS', 'REQUIREMENTS:', ...(options.rows ?? [extra]).map(row => `- ${row}`)].join('\n');
      };
      h.deps.reviewPullRequest = (input, llm) => { h.reviewInputs.push(input); return reviewPullRequest(input, llm); };
    }
    if (options.says) {
      h.deps.makeApiLlm = () => async prompt => options.says!(String(prompt));
      h.deps.reviewPullRequest = (input, llm) => { h.reviewInputs.push(input); return reviewPullRequest(input, llm); };
    }
    const parent = options.saveMergeOnly ? HEAD_NORMAL : HEAD_C;
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    const gh = h.deps.gh;
    h.deps.gh = (args, timeout) => {
      if (args[0] === 'api' && args[1]?.includes('/compare/')) {
        const delta = args[1].includes(`/${HEAD_NORMAL}...`);
        return args.includes('Accept: application/vnd.github.diff')
          ? ok(delta ? authored : full)
          : ok(JSON.stringify({ status: 'ahead', merge_base_commit: { sha: delta ? HEAD_NORMAL : BASE_NORMAL } }));
      }
      if (options.file && args[0] === 'api' && args[1]?.includes('/contents/')) return ok(options.file(args[1].split('/contents/')[1]!.split('?')[0]!));
      const response = gh(args, timeout);
      return args[0] === 'pr' && args[1] === 'view' && response.status === 0
        ? ok(JSON.stringify({ ...JSON.parse(response.stdout), headRefOid: HEAD_B })) : response;
    };
    let fetches = 0;
    h.deps.git = args => {
      if (options.newFiles && args[0] === 'merge-base') return ok(BASE_NORMAL);
      if (options.newFiles && args.includes('--diff-filter=A')) return ok(options.newFiles.map(path => `${path}\0`).join(''));
      if (options.newFiles && args[0] === 'ls-tree' && args.includes('-l')) return ok(options.newFiles.map(path => `100644 blob ${HEAD_B} ${Buffer.byteLength(options.file?.(path) ?? '')}\t${path}\0`).join(''));
      // A busy host: the first read of main is refused, and the remerge diff is cut off by its time limit.
      if (options.busy && ((args[0] === 'fetch' && fetches++ === 0) || args.includes('--remerge-diff'))) return { status: 1, stdout: '', stderr: 'busy' };
      if (args[0] === 'ls-remote') return ok(`${HEAD_B}\trefs/heads/feature/review\n`);
      if (args[0] === 'rev-list' && args.includes('--merges')) return ok(options.merge ? HEAD_B : '');
      if (args[0] === 'rev-list' && args.includes('--parents')) return ok(`${HEAD_B} ${parent} ${HEAD_D}`);
      if (args[0] === 'rev-list' && args.includes('--first-parent')) return ok([HEAD_B, ...new Set([parent, HEAD_NORMAL])].join('\n'));
      if (args[0] === 'rev-parse' && args.includes('--verify')) {
        if (args.at(-1)?.endsWith('^{tree}')) return ok(BASE_NORMAL);
        return ok(args.at(-1)?.startsWith('refs/elanous/review-base/') ? HEAD_D : args.at(-1)?.slice(0, 40));
      }
      if (args[0] === 'merge-tree') return ok(BASE_NORMAL);
      if (args[0] === 'diff') return ok(args.at(-1) === `${HEAD_NORMAL}..${HEAD_C}` ? authored : '');
      if (['fetch', 'merge-base', 'show'].includes(args[0]!)) return ok();
      return { status: 1, stdout: '', stderr: 'unhandled git fixture command' };
    };
    if (options.saveMergeOnly) h.deps.envModel = () => undefined;
    const outcome = await runSelfReviewCliCommand([String(PR)], {
      ...OPTS, json: true, noContextPack: true,
      ...(options.saveMergeOnly
        ? { save: 'reuse-pin', reviewerMix: { sol: 1, claude: 0, glm: 0 } }
        : options.acp ? { acp: true, acpBackend: 'claude' } : { model: REVIEW_FIXTURE_MODEL }),
      ...(options.explicitBaseline ? { sinceReview: 'baseline' } : {}),
    }, h.deps);
    const canonical = join(results, `pr-${PR}-${HEAD_B.slice(0, 12)}.json`);
    return {
      saved: options.saveMergeOnly && existsSync(canonical) ? JSON.parse(readFileSync(canonical, 'utf8')) : undefined,
      result: outcome.results[0], failed: outcome.failed, inputs: h.reviewInputs,
      deltaCalls: h.reviewInputs.map(input => input.phaseIntent.includes('DELTA REVIEW')),
      fullDiffCalls: h.reviewInputs.map(input => input.prDiff === full),
      retryEvents: h.emitted.filter(row => row.event === 'review.delta-heal' && row.data.result === 'retrying').length,
    };
  } finally {
    restoreConfig();
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
  }
}

export async function checkRetryBudget(root: string, preHealOnly = false): Promise<SimWorldScenarioOutcome> {
  const policy = loadReviewMixPolicy();
  const max = policy.prHeadRetryMax;
  if (max === undefined) return fail('missing PR retry policy', policy);
  const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
  const recordFailure = (head = HEAD_B) => recordReviewResult(io, {
    pr: PR, head, actor: 'SELF-REVIEW', via: 'self-review', reviewer: 'terra', reviewed: false,
    verdict: null, failed: true, failureReason: 'delta-assessment-invalid',
  });
  for (let i = 0; i < max; i++) {
    const row = recordFailure();
    if (!row.ok) return fail('could not record pre-heal result', row);
  }
  const before = livePrHeadRetrySpent(root, PR, HEAD_B, policy);
  if (before !== null) return fail('pre-heal failures spent the PR budget', before);
  if (preHealOnly) return { ok: true };

  const failed = await runDeltaMergeFixture(root, { merge: true, overBudget: false, fullFailure: 'no-verdict-line' });
  if (failed.failed !== 1 || failed.retryEvents !== 1 || failed.deltaCalls.join() !== 'true,false'
    || failed.result?.reviewed !== false) return fail('expected one failed full review', failed);
  if (livePrHeadRetrySpent(root, PR, HEAD_B, policy) !== null)
    return fail('pre-heal rows were charged retroactively', failed.result?.failureReason);
  for (let i = 1; i < max; i++) {
    const row = recordFailure();
    if (!row.ok) return fail('could not record post-heal result', row);
    if (i < max - 1 && livePrHeadRetrySpent(root, PR, HEAD_B, policy) !== null)
      return fail('retry budget spent below the policy limit', i);
  }
  const after = livePrHeadRetrySpent(root, PR, HEAD_B, policy);
  if (!after?.startsWith('pr-head-retry-spent:') || !after.includes(`failed ${max}×`))
    return fail('post-heal failures did not spend the PR budget', after);
  for (let i = 0; i < max; i++) {
    const row = recordFailure(HEAD_C);
    if (!row.ok) return fail('could not record a failure on another head', row);
  }
  const otherHead = livePrHeadRetrySpent(root, PR, HEAD_C, policy);
  return otherHead === null ? { ok: true } : fail('heal leaked across PR heads', otherHead);
}

async function checkHeal(ctx: SimWorldScenarioContext, overBudget: boolean): Promise<SimWorldScenarioOutcome> {
  const observed = await runDeltaMergeFixture(join(ctx.universeRoot, `delta-heal-${ctx.seed}-${ctx.engine}-${overBudget}`),
    { merge: true, overBudget });
  if (observed.failed !== 0 || observed.result?.reviewed !== true || observed.result.verdict !== 'pass'
    || JSON.stringify(observed.deltaCalls) !== '[true,false]' || observed.retryEvents !== 1
    || (overBudget && JSON.stringify(observed.fullDiffCalls) !== '[true,true]')) return fail('expected one fresh full review', observed);
  return { ok: true };
}

async function core(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const merged = await checkHeal(ctx, true);
  if (!merged.ok) return merged;
  const accepted = await runDeltaMergeFixture(join(ctx.universeRoot, `delta-accepted-${ctx.seed}-${ctx.engine}`),
    { merge: true, overBudget: true, rows: [...fixed, extra] });
  const findings = accepted.result?.deltaFindings;
  if (accepted.result?.reviewed !== true || accepted.result.deltaAssessmentInvalid !== 1
    || accepted.deltaCalls.join() !== 'true' || !Array.isArray(findings) || findings.length !== 5
    || findings.some(row => row.status !== 'fixed')) return fail('five usable rows should survive an extra row', accepted);
  return checkRetryBudget(join(ctx.universeRoot, `delta-budget-${ctx.seed}-${ctx.engine}`), true);
}

async function edges(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const base = { mustFix: prior, partialAssessment: true, security: [false, true] } as Parameters<typeof assessDeltaReview>[1];
  const duplicate = assessDeltaReview(reply([...fixed, 'DELTA-FINDING 2: OPEN | x.ts:10']), base);
  if (!duplicate.valid || duplicate.deltaFindings[1]?.status !== 'open' || !duplicate.mustFix[0]?.endsWith('x.ts:10')
    || duplicate.deltaAssessmentInvalid.length !== 1) return fail('duplicate OPEN must retain evidence', duplicate);
  const security = assessDeltaReview(reply(['DELTA-FINDING 1: FIXED']), base);
  if (security.valid || security.reason !== 'delta-assessment-incomplete') return fail('security prior was not required', security);
  const normal = await runDeltaMergeFixture(join(ctx.universeRoot, `delta-normal-${ctx.seed}-${ctx.engine}`),
    { merge: false, overBudget: false, rows: fixed });
  if (normal.result?.reviewed !== true || normal.result.deltaOutcome !== 'reviewed' || normal.deltaCalls.join() !== 'true')
    return fail('ordinary delta should make one delta call', normal);
  for (const busy of [false, true]) {
    const reused = await runDeltaMergeFixture(join(ctx.universeRoot, `delta-reused-${busy}-${ctx.seed}-${ctx.engine}`),
      { merge: true, overBudget: false, saveMergeOnly: true, busy });
    const saved = reused.saved;
    if (reused.failed !== 0 || reused.deltaCalls.length !== 0 || saved?.headCommit !== HEAD_B
      || saved.currentHeadCommit !== HEAD_B || saved.stale !== false || saved.liveModelCalls !== 0
      || saved.deltaOutcome !== 'reused' || saved.reusedFromHead !== HEAD_NORMAL)
      return fail('merge-only delta must save the reused verdict at the current head', reused);
  }
  return checkRetryBudget(join(ctx.universeRoot, `delta-after-budget-${ctx.seed}-${ctx.engine}`));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REVIEW-DELTA-INVALID-AFTER-MERGE-SUPERVISORS', title: 'Oversized merged PR delta heals with one fresh full review', run: core },
  { id: 'REVIEW-DELTA-INVALID-AFTER-MERGE-EDGES', title: 'Duplicate evidence, security and ordinary delta', run: edges },
  { id: 'REVIEW-DELTA-INVALID-AFTER-MERGE-EVENT', title: 'A merged PR enters self review and heals', run: ctx => checkHeal(ctx, false) },
];
