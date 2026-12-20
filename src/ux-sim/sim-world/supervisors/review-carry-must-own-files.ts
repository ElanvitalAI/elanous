import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { BASE_NORMAL, HEAD_B, HEAD_NORMAL, OPTS, REVIEW_FIXTURE_MODEL, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import type { SimWorldScenario } from '../types.js';

const pr = '46009';
const outside = [
  'fleet-conductor/graph-nodes.ts:121 drops the node result',
  'Duplicate assignments survive in `res-graphs/spot-workers.ts`',
  'The consumer misses the state transition',
];
const ownDiff = Array.from({ length: 19 }, (_, index) => {
  const file = `src/own-${index}.ts`;
  return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+new\n`;
});
const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });

function staleTrackingFixture(root: string) {
  const repo = join(root, 'stale-tracking');
  mkdirSync(repo, { recursive: true });
  const git = (args: string[], timeout: number) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout });
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
  const run = (...args: string[]) => {
    const result = git(args, 10_000);
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const commit = (message: string) => {
    run('add', '.');
    run('commit', '-qm', message);
    return run('rev-parse', 'HEAD');
  };
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 'Review Fixture');
  run('config', 'user.email', 'review@example.test');
  // No fetch refspec: fetching main fills FETCH_HEAD and leaves origin/main stale.
  run('config', 'remote.origin.url', '.');
  writeFileSync(join(repo, 'owned.ts'), 'base\n');
  run('update-ref', 'refs/remotes/origin/main', commit('base'));
  run('switch', '-qc', 'topic');
  writeFileSync(join(repo, 'owned.ts'), 'reviewed\n');
  const reviewedHead = commit('reviewed PR change');
  run('switch', '-q', 'main');
  for (const dir of ['fleet-conductor', 'res-graphs']) mkdirSync(join(repo, dir));
  writeFileSync(join(repo, 'fleet-conductor/graph-nodes.ts'), 'main node\n');
  writeFileSync(join(repo, 'res-graphs/spot-workers.ts'), 'main worker\n');
  const base = commit('main update');
  run('switch', '-q', 'topic');
  writeFileSync(join(repo, 'owned.ts'), 'revised\n');
  commit('new PR change');
  run('merge', '-q', '--no-edit', 'main');
  const head = run('rev-parse', 'HEAD');
  return { git, run, base, head, reviewedHead };
}

export async function runCarryFixture(root: string, mode: 'delta' | 'full' | 'mixed' | 'stale-tracking') {
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const results = join(root, 'review-results');
    mkdirSync(results, { recursive: true });
    const stale = mode === 'stale-tracking' ? staleTrackingFixture(root) : undefined;
    const reviewedHead = stale?.reviewedHead ?? HEAD_NORMAL;
    const head = stale?.head ?? HEAD_B;
    const base = stale?.base ?? BASE_NORMAL;
    const findings = outside.map((text, index) => ({
      text, class: 'core', ...(index === 2 ? { file: 'fleet-conductor/graph-nodes.ts' } : {}),
    }));
    if (mode === 'mixed') findings.push(
      { text: 'src/own-18.ts:2 and `outside.ts` disagree about the status', class: 'core' },
      { text: 'The update can race with shutdown', class: 'core' },
      { text: '`src/external.ts` logs the session token in plaintext', class: 'core' },
      { text: '`src/auth.ts` allows an authentication bypass', class: 'core' },
      { text: '`src/runner.ts` permits command injection', class: 'core' },
      { text: '`src/storage.ts` causes data loss', class: 'core' },
      { text: '`src/elsewhere.ts` exposes the account', class: 'core' },
    );
    writeFileSync(join(results, 'baseline.json'), JSON.stringify({
      pr, headCommit: reviewedHead, reviewed: true, verdict: 'fail',
      mustFix: findings.map(f => f.text), findings,
      ...(mode === 'mixed' ? { securityFindings: [{ text: findings.at(-1)!.text, class: 'auth' }] } : {}),
      reviewInputChars: 100_000, reviewDurationMs: 30_000,
    }));
    const h = harness({ baseRefOid: base, review: {
      reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [],
      requirements: mode === 'mixed' ? [
        'DELTA-FINDING 1: FIXED', 'DELTA-FINDING 2: FIXED', 'DELTA-FINDING 3: FIXED', 'DELTA-FINDING 4: FIXED',
        'DELTA-FINDING 5: FIXED', 'DELTA-FINDING 6: FIXED', 'DELTA-FINDING 7: FIXED',
      ] : [],
    } });
    if (stale) h.deps.git = (args, timeout) => args[0] === 'ls-remote' ? ok(`${head}\trefs/heads/feature/review\n`) : stale.git(args, timeout);
    const gh = h.deps.gh;
    h.deps.gh = (args, timeout) => {
      if (args[0] === 'api' && args[1]?.includes('/compare/')) {
        const delta = args[1].includes(`/${reviewedHead}...`);
        if (stale) {
          const left = delta ? reviewedHead : base;
          if (args.includes('Accept: application/vnd.github.diff')) return ok(stale.run('diff', `${left}...${head}`));
          return ok(JSON.stringify({ status: 'ahead', merge_base_commit: { sha: left } }));
        }
        if (args.includes('Accept: application/vnd.github.diff')) return ok(delta ? ownDiff[0]! : ownDiff.join(''));
        return ok(JSON.stringify({ status: 'ahead', merge_base_commit: { sha: delta ? HEAD_NORMAL : BASE_NORMAL },
          ahead_by: 1, commits: [{ sha: HEAD_B, parents: [{ sha: HEAD_NORMAL }] }] }));
      }
      const result = gh(args, timeout);
      return args[0] === 'pr' && args[1] === 'view' && result.status === 0
        ? ok(JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: head })) : result;
    };
    const outcome = await runSelfReviewCliCommand([pr], {
      ...OPTS, json: true, noContextPack: true, model: REVIEW_FIXTURE_MODEL,
      ...(mode === 'full' ? { full: true } : { sinceReview: reviewedHead }),
    }, h.deps);
    return {
      failed: outcome.failed, result: outcome.results[0],
      prompts: h.reviewInputs.map(input => input.phaseIntent),
      exclusions: h.emitted.filter(row => row.event === 'review.carried-out-of-scope').map(row => row.data),
    };
  } finally {
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CARRY-MUST-OWN-FILES',
  title: 'Delta and full reviews exclude three findings outside the 19 PR-owned files',
  run: async ctx => {
    for (const mode of ['delta', 'full', 'stale-tracking'] as const) {
      const observed = await runCarryFixture(join(ctx.universeRoot, `carry-${mode}-${ctx.seed}-${ctx.engine}`), mode);
      const receipt = observed.exclusions[0];
      if (observed.failed !== 0 || observed.result?.reviewed !== true || observed.result.verdict !== 'pass'
        || !Array.isArray(observed.result.mustFix) || observed.result.mustFix.length !== 0
        || observed.result.deltaOutcome !== 'reviewed' || (mode === 'full' && observed.result.deltaAssessment !== 'full-diff')
        || observed.prompts.length !== 1 || !observed.prompts[0]?.includes('직전 mustFix 없음')
        || observed.exclusions.length !== 1 || receipt?.n !== 3
        || JSON.stringify(receipt.files) !== '["fleet-conductor/graph-nodes.ts","res-graphs/spot-workers.ts"]') {
        return { ok: false, reason: `${mode}: expected one passing review with three exclusions`, diff: JSON.stringify(observed) };
      }
    }
    return { ok: true };
  },
}];
