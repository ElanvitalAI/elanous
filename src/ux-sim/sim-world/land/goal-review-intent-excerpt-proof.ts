import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPullRequest, renderReview } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-INTENT-EXCERPT-PROOF', title: 'Bounded intent excerpts and reviewer input limits',
  async run(ctx) {
    const oldState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const prior = '0123456789abcdef0123456789abcdef01234567', head = 'b'.repeat(40), base = 'a'.repeat(40);
      const body = Array.from({ length: 9000 }, (_, i) => i === 500 ? 'const INTENT_SENTINEL = 42;' : `// ${String(i).padStart(4, '0')} ${'x'.repeat(90)}`).join('\n');
      const root = join(ctx.universeRoot, 'repository');
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(join(root, 'src/index.ts'), body);
      mkdirSync(join(ctx.universeRoot, 'review-results'), { recursive: true });
      writeFileSync(join(ctx.universeRoot, 'review-results', `baseline-5502-${prior.slice(0, 12)}.json`), JSON.stringify({
        pr: '5502', headCommit: prior, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'], reviewInputChars: 100_000, reviewDurationMs: 60_000,
      }));
      const diff = 'diff --git a/src/index.ts b/src/index.ts\n--- a/src/index.ts\n+++ b/src/index.ts\n@@ -501,1 +501,1 @@\n-oldValue\n+newValue\n';
      const policy = loadReviewMixPolicy(), cap = policy.reviewers.terra!.inputCapBytes!;
      const prompts: string[] = [];
      const deps: SelfReviewCliDeps = {
        gh: args => {
          if (args[0] === 'api' && (args[1] ?? '').includes('/contents/')) return { status: 0, stdout: readFileSync(join(root, 'src/index.ts'), 'utf8'), stderr: '' };
          if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) return args.includes('Accept: application/vnd.github.diff')
            ? { status: 0, stdout: diff, stderr: '' }
            : { status: 0, stdout: JSON.stringify({ status: 'ahead', merge_base_commit: { sha: prior }, ahead_by: 1, commits: [{ sha: head, parents: [{ sha: prior }] }] }), stderr: '' };
          const all: Record<string, unknown> = { title: 'Synthetic PR', body: '', isCrossRepository: false, headRefOid: head, headRefName: 'feature/review', baseRefName: 'main',
            headRepositoryOwner: { login: 'joosung80' }, headRepository: { name: 'elanous-agent' }, url: 'https://github.com/joosung80/elanous-agent/pull/5502', baseRefOid: base };
          const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');
          return { status: 0, stdout: JSON.stringify(Object.fromEntries(fields.filter(f => f in all).map(f => [f, all[f]]))), stderr: '' };
        },
        reviewPullRequest, renderReview,
        makeApiLlm: (_model, options) => async prompt => { options?.onResolved?.('fake-api', 'gpt-custom-terra'); prompts.push(prompt);
          return 'VERDICT: PASS\nREQUIREMENTS:\n- DELTA-FINDING 1: FIXED — evidence: src/index.ts:501'; },
        defaultAcpReviewer: () => ({ backend: 'codex' }),
        makeAcpLlm: () => async () => { throw new Error('unexpected ACP fallback'); },
        registerSink: async () => {}, log: () => {}, info: () => {}, error: () => {}, print: () => {},
        now: () => 1000, envModel: () => 'gpt-custom-terra', lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
      };
      const result = await runSelfReviewCliCommand(['5502'], { intent: 'Review src/index.ts:501', model: 'gpt-custom-terra', reviewerMix: null, json: true, sinceReview: 'baseline' }, deps);
      const second = await runSelfReviewCliCommand(['5502'], { intent: 'Review src/index.ts:501', model: 'gpt-custom-terra', reviewerMix: null, json: true, sinceReview: 'baseline' }, deps);
      const trimPrompts: string[] = [];
      const trimBody = Array.from({ length: 80 }, (_, i) => i === 39 ? 'const REQUIRED = 1;' : `// ${'z'.repeat(600)}`).join('\n');
      const trimmed = await reviewPullRequest({ deltaReview: true, requireFullDiff: true, inputCapBytes: 15_000,
        phaseIntent: 'Review src/index.ts:40', intentExcerptTargets: 'src/index.ts:40', prDiff: diff,
        reviewerContext: [{ label: 'src/index.ts', body: trimBody }, { label: 'pack', body: 'pack '.repeat(5000), optionalContextPack: true }] },
      async prompt => { trimPrompts.push(prompt); return 'VERDICT: PASS'; });
      const c1 = prompts.length === 2 && prompts.every(prompt => prompt.includes('501: const INTENT_SENTINEL = 42;') && !prompt.includes(body))
        && trimmed.reviewed && trimmed.droppedParts?.some(part => part.includes('context-pack-first-then-unchanged-neighbours')) === true
        && trimPrompts.length === 1 && trimPrompts[0]!.includes('const REQUIRED = 1;') && trimPrompts[0]!.includes(diff)
        && Buffer.byteLength(trimPrompts[0]!) <= 15_000;
      const u1 = result.results[0]?.reviewed === true && second.results[0]?.reviewed === true && prompts.length === 2
        && prompts.every(prompt => Buffer.byteLength(prompt) <= 1_000_000 && prompt.includes(diff)
          && prompt.includes('501: const INTENT_SENTINEL = 42;') && !prompt.includes(body));
      let calls = 0;
      const tooLarge = await reviewPullRequest({ deltaReview: true, requireFullDiff: true, inputCapBytes: cap, phaseIntent: 'Review src/index.ts:501',
        intentExcerptTargets: 'Review src/index.ts:501', prDiff: diff + '+diff-evidence\n'.repeat(80000), reviewerContext: [{ label: 'src/index.ts', body }] },
        async () => { calls++; return 'VERDICT: PASS'; });
      const e1 = policy.reviewers.terra!.inputCapBytes === 1_000_000 && policy.inputCapBytes === 200_000 && tooLarge.inputTooLarge === true && calls === 0;
      ctx.recorder.event('review-intent-checks', { c1, e1, u1 });
      if (!c1 || !e1 || !u1) return { ok: false, reason: 'review intent checks failed', diff: `C1=${c1} E1=${e1} U1=${u1}` };
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = oldState;
    }
  },
}];
