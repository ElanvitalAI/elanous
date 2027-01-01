import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { harness } from '../judge/review-verdict-devices.js';
import { reviewInputCap, reviewRangeDelta, runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-DELTA-STACKED-BASE-PROOF',
  title: 'A squash-landed stack disappears from reviewed changes after merging main',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'stack');
    mkdirSync(root, { recursive: true });
    const local = gitAt(root);
    const git: typeof local = (args, opts) => local(args, { ...opts, env: {} });
    const run = (...args: string[]) => {
      const result = git([...SMART_MERGE_IDENTITY, ...args]);
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    function commit(file: string, body: string) {
      writeFileSync(join(root, file), body);
      run('add', file);
      run('commit', '-qm', file);
      return run('rev-parse', 'HEAD');
    }
    run('init', '-q', '-b', 'main');
    run('remote', 'add', 'origin', root);
    const base = commit('root', String(ctx.seed));
    run('checkout', '-qb', 'stack');
    // #47076 / #47081 rejected a 1,018,721-byte input.
    const lower = commit('lower', 'x'.repeat(1_018_721) + '\n');
    const old = commit('upper', 'already reviewed\n');
    const delta = (a: string, b: string) => reviewRangeDelta(a, b, { reviewGitRun: git });
    const pending = delta(base, old);
    if (!pending?.rangeDiff.includes('lower')) return { ok: false, diff: 'pending lower missing' };
    run('checkout', '-q', 'main');
    run('merge', '--squash', lower);
    run('commit', '-qm', 'squash lower');
    run('checkout', '-q', 'stack');
    run('merge', '-q', '--no-edit', 'main');
    const merged = run('rev-parse', 'HEAD');
    const head = commit('repair', 'authored\n');
    const own = delta(old, head);
    const bytes = Buffer.byteLength(own?.rangeDiff ?? '');
    ctx.recorder.event('review.stacked', { bytes, files: own?.ownChangedFiles });
    if (!own || own.ownChangedFiles?.join() !== 'repair' || own.rangeDiff.includes('lower') || !own.rangeDiff.includes('+authored'))
      return { ok: false, reason: 'stack leaked', diff: JSON.stringify({ bytes, files: own?.ownChangedFiles }) };
    if (!delta(old, merged)?.same) return { ok: false, diff: 'pure merge not reused' };
    if (delta('f'.repeat(old.length), head) !== null) return { ok: false, diff: 'missing prior reused' };
    const cap = reviewInputCap('terra');
    const prompts: string[] = [];
    const review = await reviewPullRequest({ prDiff: pending.rangeDiff, deltaReview: true, phaseIntent: 'stack', inputCapBytes: cap },
      async prompt => { prompts.push(prompt); return 'VERDICT: PASS'; });
    // Each part tells the reviewer that it is one of several and that the rest is in the PR.
    const part = (p: string, i: number) => p.includes(`PR diff 를 ${prompts.length}조각으로 나눈 것 중 ${i + 1}번째 조각`);
    if (!review.reviewed || prompts.length < 2 || !prompts.every((p, i) => Buffer.byteLength(p) <= cap && part(p, i)) || bytes >= cap)
      return { ok: false, diff: `byte split or delta cap: ${JSON.stringify({ cap, bytes, reviewed: review.reviewed, prompts: prompts.map((p, i) => [Buffer.byteLength(p), part(p, i)]) })}` };
    // A missing compare object must result in a measured full review, with its reason.
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const dir = join(ctx.universeRoot, 'review-results');
      mkdirSync(dir, { recursive: true });
      const pr = '47076';
      writeFileSync(join(dir, `prior-${pr}-${old}.json`), JSON.stringify({
        pr, headCommit: old, reviewed: true, verdict: 'pass', mustFix: [], reviewInputChars: bytes, reviewDurationMs: 3000,
      }));
      const h = harness({ review: { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [] } });
      const gh = h.deps.gh;
      h.deps.gh = (args, timeout) => args[1]?.includes(`/compare/${old}...`)
        ? { status: 1, stdout: '', stderr: 'Not Found (HTTP 404)' } : gh(args, timeout);
      const outcome = await runSelfReviewCliCommand([pr], { sinceReview: old, json: true, reviewerMix: null, noContextPack: true }, h.deps);
      if (outcome.results[0]?.reviewed !== true || h.reviewInputs.length !== 1
        || !h.emitted.some(e => e.event === 'review.delta-heal' && e.data.cause === 'saved-review-head-missing'
          && e.data.prescription === 'full-review-once')) return { ok: false, diff: JSON.stringify(outcome.results[0]) };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
    return { ok: true };
  },
}];
