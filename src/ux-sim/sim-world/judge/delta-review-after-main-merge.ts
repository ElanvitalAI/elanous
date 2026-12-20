import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { REVIEW_INTER_ROUND_POLICY_FILE } from '../../../kit/review-loop/inter-round.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DELTA-REVIEW-AFTER-MAIN-MERGE',
  title: 'A main merge with conflict resolution is reviewed without --full',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => {
      const out = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`);
      return out.stdout.trim();
    };
    git('init', '-b', 'main');
    git('config', 'user.name', 'Review Test');
    git('config', 'user.email', 'review@example.test');
    writeFileSync(join(repo, 'shared.ts'), 'base\n');
    git('add', '.'); git('commit', '-m', 'base');
    git('checkout', '-b', 'feature');
    writeFileSync(join(repo, 'shared.ts'), 'feature\n');
    git('commit', '-am', 'feature');
    const previous = git('rev-parse', 'HEAD');
    git('checkout', 'main');
    writeFileSync(join(repo, 'shared.ts'), 'main\n');
    git('commit', '-am', 'main');
    const main = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', repo);
    git('checkout', 'feature');
    const conflicted = spawnSync('git', ['-C', repo, 'merge', '--no-edit', 'main'], { encoding: 'utf8' });
    if (conflicted.status === 0) return { ok: false, diff: 'expected conflict was not produced' };
    writeFileSync(join(repo, 'shared.ts'), 'resolved\n');
    git('add', '.'); git('commit', '-m', 'resolve');
    let head = git('rev-parse', 'HEAD');
    const mergedHead = head;
    let fullDiff = git('diff', `${main}..${head}`);
    let deltaDiff = git('diff', `${previous}..${head}`);
    const state = join(root, 'state');
    const results = join(state, 'review-results');
    mkdirSync(results, { recursive: true });
    const pr = '5502'; // Same isolated fixture PR used by self-review-cli-test-fixture.ts.
    writeFileSync(join(results, `baseline-${pr}-${previous.slice(0, 12)}.json`), JSON.stringify({
      pr, headCommit: previous, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'],
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));
    const policy = join(root, 'review-inter-round.yaml');
    writeFileSync(policy, readFileSync(REVIEW_INTER_ROUND_POLICY_FILE, 'utf8'));
    const oldState = process.env.ELANOUS_STATE_DIR;
    const oldPolicy = process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY;
    process.env.ELANOUS_STATE_DIR = state;
    process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY = policy;
    let calls = 0;
    let failReview = false;
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const deps: SelfReviewCliDeps = {
      gh(args) {
        const url = args[1] ?? '';
        if (args[0] === 'api' && url.includes('/compare/')) {
          const delta = url.includes(`${previous}...${head}`);
          return { status: 0, stderr: '', stdout: args.includes('Accept: application/vnd.github.diff')
            ? delta ? deltaDiff : fullDiff
            : JSON.stringify({ status: 'ahead', merge_base_commit: { sha: delta ? previous : main } }) };
        }
        if (args[1] === 'diff') return { status: 0, stdout: fullDiff, stderr: '' };
        const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');
        const all: Record<string, unknown> = { title: 'Review fixture', body: '', headRefOid: head, isCrossRepository: false, headRefName: 'feature',
          baseRefName: 'main', baseRefOid: main, headRepositoryOwner: { login: 'fixture' },
          headRepository: { name: 'fixture' }, url: `https://github.com/fixture/fixture/pull/${pr}` };
        return { status: 0, stdout: JSON.stringify(Object.fromEntries(fields.filter(f => f in all).map(f => [f, all[f]]))), stderr: '' };
      },
      git(args) {
        if (args[0] === 'ls-remote') return { status: 0, stdout: `${head}\trefs/heads/feature\n`, stderr: '' };
        const out = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
        return { status: out.status, stdout: out.stdout, stderr: out.stderr };
      },
      reviewPullRequest,
      renderReview: () => '',
      makeApiLlm: (model, options) => async () => { calls++; options?.onResolved?.('sim', model); if (failReview) throw new Error('sim transport failure'); return 'VERDICT: PASS\nMUST-FIX:\nSHOULD-FIX:\nREQUIREMENTS:\n- DELTA-FINDING 1: FIXED\n'; },
      makeAcpLlm: () => async () => { calls++; return 'VERDICT: PASS\nMUST-FIX:\nSHOULD-FIX:\n'; },
      registerSink: async () => {},
      log: (event, data) => events.push({ event, data: data as Record<string, unknown> }),
      info: () => {}, error: () => {}, print: () => {},
      now: () => Date.now(), envModel: () => 'sim-model-a',
      lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
    };
    try {
      const result = await runSelfReviewCliCommand([pr], { intent: 'Review the resolved change', reviewerMix: null, json: true, noContextPack: true }, deps);
      const row = result.results[0];
      const heal = row?.deltaHeal as { cause?: unknown; prescription?: unknown; result?: unknown } | undefined;
      ctx.recorder.event('delta-review.outcome', { failed: result.failed, calls, reviewed: row?.reviewed,
        verdict: row?.verdict, deltaOutcome: row?.deltaOutcome, deltaHeal: row?.deltaHeal });
      if (result.failed !== 0 || row?.reviewed !== true || row?.verdict !== 'pass'
        || row?.deltaOutcome !== 'healed-full-review' || calls === 0
        || heal?.cause !== 'main-merge-has-resolution-changes'
        || heal.prescription !== 'merge-base-review' || heal.result !== 'verdict-pass'
        || !events.some(e => e.event === 'review.merge-base-review' && e.data.result === 'admitted')) {
        return { ok: false, diff: `unexpected review result: ${JSON.stringify({ result, calls, events })}` };
      }
      const manualState = join(root, 'manual-state');
      const manualResults = join(manualState, 'review-results');
      mkdirSync(manualResults, { recursive: true });
      writeFileSync(join(manualResults, `baseline-${pr}-${previous.slice(0, 12)}.json`), readFileSync(join(results, `baseline-${pr}-${previous.slice(0, 12)}.json`)));
      process.env.ELANOUS_STATE_DIR = manualState;
      const manual = await runSelfReviewCliCommand([pr], { intent: 'Review the resolved change', reviewerMix: null, json: true, noContextPack: true, full: true }, deps);
      const manualRow = manual.results[0];
      ctx.recorder.event('delta-review.manual-comparison', { failed: manual.failed, reviewed: manualRow?.reviewed, verdict: manualRow?.verdict });
      if (manual.failed !== 0 || manualRow?.reviewed !== row.reviewed || manualRow?.verdict !== row.verdict
        || JSON.stringify(manualRow?.mustFix) !== JSON.stringify(row.mustFix)) {
        return { ok: false, diff: `manual comparison failed: ${JSON.stringify(manual)}` };
      }
      git('checkout', '-b', 'linear', previous);
      writeFileSync(join(repo, 'shared.ts'), 'feature continued\n');
      git('commit', '-am', 'continue');
      head = git('rev-parse', 'HEAD');
      fullDiff = git('diff', `${main}..${head}`);
      deltaDiff = git('diff', `${previous}..${head}`);
      const linearState = join(root, 'linear-state');
      mkdirSync(join(linearState, 'review-results'), { recursive: true });
      writeFileSync(join(linearState, 'review-results', `baseline-${pr}-${previous.slice(0, 12)}.json`), readFileSync(join(results, `baseline-${pr}-${previous.slice(0, 12)}.json`)));
      process.env.ELANOUS_STATE_DIR = linearState;
      const linear = await runSelfReviewCliCommand([pr], { intent: 'Review the change', reviewerMix: null, json: true, noContextPack: true }, deps);
      const linearRow = linear.results[0];
      ctx.recorder.event('delta-review.linear', { failed: linear.failed, reviewed: linearRow?.reviewed, deltaOutcome: linearRow?.deltaOutcome });
      if (linear.failed !== 0 || linearRow?.reviewed !== true || linearRow?.deltaOutcome !== 'reviewed') {
        return { ok: false, diff: `normal delta changed: ${JSON.stringify(linear)}` };
      }
      git('checkout', 'feature');
      head = mergedHead;
      fullDiff = git('diff', `${main}..${head}`);
      deltaDiff = git('diff', `${previous}..${head}`);
      const failureState = join(root, 'failure-state');
      mkdirSync(join(failureState, 'review-results'), { recursive: true });
      writeFileSync(join(failureState, 'review-results', `baseline-${pr}-${previous.slice(0, 12)}.json`), readFileSync(join(results, `baseline-${pr}-${previous.slice(0, 12)}.json`)));
      process.env.ELANOUS_STATE_DIR = failureState;
      failReview = true;
      const failedFull = await runSelfReviewCliCommand([pr], { intent: 'Review the change', model: 'sim-model-a', reviewerMix: null, json: true, noContextPack: true }, deps);
      ctx.recorder.event('delta-review.full-failure', { failed: failedFull.failed, reviewed: failedFull.results[0]?.reviewed, failureReason: failedFull.results[0]?.failureReason });
      if (failedFull.failed !== 1 || failedFull.results[0]?.reviewed !== false || !String(failedFull.results[0]?.failureReason).includes('sim transport failure')) {
        return { ok: false, diff: `full review failure was not preserved: ${JSON.stringify(failedFull)}` };
      }
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldPolicy === undefined) delete process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY; else process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY = oldPolicy;
    }
  },
}];
