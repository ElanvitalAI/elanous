import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyR1Door } from '../../../agent-substrate/review-r1-door.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import type { SimWorldScenario } from '../types.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const core = 'Concurrent requests lose data because the write is not atomic';
const repair = 'diff --git a/src/store.ts b/src/store.ts\n+atomicWrite()\n';
const last = 'diff --git a/test/store.test.ts b/test/store.test.ts\n+unrelatedTest()\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DELTA-SEES-PRIOR-FIXES', title: 'Delta reviews see prior repairs',
  async run(ctx) {
    const root = ctx.universeRoot;
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      mkdirSync(join(root, 'review-results'), { recursive: true });
      const r1 = applyR1Door({ pr: '5502', head: A, at: '2026-01-01T00:00:00Z', root, owner: 'author', size: null,
        review: { verdict: 'fail', mustFix: [core], shouldFix: [] } });
      if (!r1 || !r1.r1.core.length) throw new Error('r1 core not created');
      for (const [head, at, fields] of [[A, '2026-01-01T00:00:00Z', r1.fields], [B, '2026-01-02T00:00:00Z', {}]] as const) {
        writeFileSync(join(root, 'review-results', `pr-5502-${head.slice(0, 12)}.json`), JSON.stringify({ pr: '5502', headCommit: head,
          at, reviewed: true, verdict: 'fail', mustFix: [core], reviewInputChars: 100000, reviewDurationMs: 60000, ...fields }));
      }
      let captured: Parameters<SelfReviewCliDeps['reviewPullRequest']>[0] | undefined;
      const deps: SelfReviewCliDeps = {
        gh: (args) => {
          if (args[0] === 'api' && args[1]?.includes('/compare/')) {
            const base = args[1].includes(A) ? A : B;
            return { status: 0, stderr: '', stdout: args.includes('Accept: application/vnd.github.diff') ? (base === A ? repair + last : last)
              : JSON.stringify({ status: 'ahead', merge_base_commit: { sha: base }, ahead_by: base === A ? 2 : 1,
                commits: base === A ? [{ sha: B, parents: [{ sha: A }] }, { sha: C, parents: [{ sha: B }] }] : [{ sha: C, parents: [{ sha: B }] }] }) };
          }
          return { status: 0, stderr: '', stdout: JSON.stringify({ title: 'Fix', body: 'src/store.ts:1 claims fixed', headRefOid: C,
            headRefName: 'feature', baseRefName: 'main', baseRefOid: 'd'.repeat(40), headRepositoryOwner: { login: 'owner' }, headRepository: { name: 'repo' }, url: 'https://github.com/owner/repo/pull/5502' }) };
        },
        reviewPullRequest: async (input, llm) => { captured = input; await llm('review');
          const context = input.reviewerContext?.map(x => x.body).join('\n') ?? '';
          return { reviewed: true, verdict: context.includes('+atomicWrite()') ? 'pass' : 'fail', mustFix: context.includes('+atomicWrite()') ? [] : [core], shouldFix: [],
            requirements: [context.includes('+atomicWrite()') ? 'DELTA-FINDING 1: FIXED' : 'DELTA-FINDING 1: OPEN | src/store.ts:1'] }; },
        makeApiLlm: (model, options) => async () => { options?.onResolved?.('fake', model); return 'ok'; },
        makeAcpLlm: () => async () => 'ok', renderReview: () => '', registerSink: async () => {}, log: () => {}, info: () => {}, error: () => {}, print: () => {},
        now: () => Date.now(), envModel: () => 'fake', lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
      };
      const result = await runSelfReviewCliCommand(['5502'], { reviewerMix: null, json: true, noContextPack: true }, deps);
      const context = captured?.reviewerContext?.map(x => x.body).join('\n') ?? '';
      const ok = result.failed === 0 && result.results[0]?.verdict === 'pass' && captured?.prDiff.includes('+unrelatedTest()') === true
        && !captured.prDiff.includes('+atomicWrite()') && context.includes('+atomicWrite()')
        && context.includes('only to assess prior r1 findings') && context.includes('hints, not proof');
      ctx.recorder.event('review-prior-fixes', { ok, verdict: result.results[0]?.verdict, failed: result.failed, context: context.slice(0, 300) });
      return ok ? { ok: true, diff: '' } : { ok: false, diff: 'missing repair evidence', reason: `review did not see separated repair evidence: ${JSON.stringify(result.results)} context=${context}` };
    } finally { if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous; }
  },
}];
