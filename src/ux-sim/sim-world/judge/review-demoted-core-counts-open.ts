import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyR1Door, r1CapState } from '../../../agent-substrate/review-r1-door.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import type { SimWorldScenario } from '../types.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const core = 'Concurrent requests lose data because the write is not atomic';
const reason = 'PAX metadata keys cause valid archives to be rejected';
const diff = 'diff --git a/src/store.ts b/src/store.ts\n-old\n+new\n';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DEMOTED-CORE-COUNTS-OPEN', title: 'Demoted model cores remain open at the review cap',
  async run(ctx) {
    const root = ctx.universeRoot, prev = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      const dir = join(root, 'review-results'); mkdirSync(dir, { recursive: true });
      const r1 = applyR1Door({ pr: '5502', head: A, at: '2026-01-01T00:00:00Z', root, owner: 'author', size: null,
        review: { verdict: 'fail', mustFix: [core], shouldFix: [] } });
      if (!r1) throw new Error('missing r1');
      writeFileSync(join(dir, `pr-5502-${A.slice(0, 12)}.json`), JSON.stringify({ pr: '5502', headCommit: A, at: '2026-01-01T00:00:00Z', reviewed: true, verdict: 'fail', mustFix: [core], reviewInputChars: 100000, reviewDurationMs: 60000, ...r1.fields }));
      let head = B, calls = 0;
      const deps: SelfReviewCliDeps = {
        gh: args => {
          if (args[0] === 'api' && args[1]?.includes('/compare/')) return { status: 0, stderr: '', stdout: args.includes('Accept: application/vnd.github.diff') ? diff : JSON.stringify({ status: 'ahead', merge_base_commit: { sha: A }, ahead_by: 1, commits: [{ sha: head, parents: [{ sha: A }] }] }) };
          return { status: 0, stderr: '', stdout: JSON.stringify({ title: 'Fix', body: 'src/store.ts:1', headRefOid: head, headRefName: 'feature', baseRefName: 'main', baseRefOid: 'd'.repeat(40), headRepositoryOwner: { login: 'owner' }, headRepository: { name: 'repo' }, url: 'https://github.com/owner/repo/pull/5502' }) };
        },
        reviewPullRequest: async (_input, llm) => { calls++; await llm('review'); return head === B
          ? { reviewed: true, verdict: 'warn', mustFix: [reason], shouldFix: [core], findings: [{ text: core, class: 'core' }], requirements: ['DELTA-FINDING 1: FIXED'] }
          : { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] }; },
        makeApiLlm: (model, options) => async () => { options?.onResolved?.('fake', model); return 'ok'; },
        makeAcpLlm: () => async () => 'ok', renderReview: () => '', registerSink: async () => {}, log: () => {}, info: () => {}, error: () => {}, print: () => {},
        now: () => Date.now(), envModel: () => 'fake', lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
      };
      const r2 = await runSelfReviewCliCommand(['5502'], { reviewerMix: null, json: true, noContextPack: true, sinceReview: 'pr', save: 'r2' }, deps);
      const row = JSON.parse(readFileSync(join(dir, `r2-5502-${B.slice(0, 12)}.json`), 'utf8'));
      // Three older heads bring this PR to the five-head cap without changing the latest r2 gate.
      for (const [n, letter] of ['d', 'e', 'f'].entries()) writeFileSync(join(dir, `old-5502-${letter.repeat(12)}.json`), JSON.stringify({ pr: '5502', headCommit: letter.repeat(40), at: `2025-01-0${n + 1}T00:00:00Z`, reviewed: true, verdict: 'pass', mustFix: [] }));
      const cap = r1CapState('5502', root, 'author');
      head = C;
      const r3 = await runSelfReviewCliCommand(['5502'], { reviewerMix: null, json: true, noContextPack: true }, deps);
      // A closed core without an exception explains the additional flag, even at the r1 cap door.
      writeFileSync(join(dir, `r2-5502-${B.slice(0, 12)}.json`), JSON.stringify({ ...row, r1Gate: { ...row.r1Gate, open: [] } }));
      const closed = await runSelfReviewCliCommand(['5502'], { reviewerMix: null, json: true, noContextPack: true }, deps);
      const ok = closed.results[0]?.refusal === 'r1-core-closed' && String(closed.results[0]?.error).includes('--over-cap-reason') && r2.failed === 0 && row.r1Gate?.open?.[0] === core && row.r1Gate.open.length === 1
        && row.excludedNewFindings === 1 && row.modelFailReasons?.includes(reason) && cap?.open === 1
        && calls === 2 && r3.results[0]?.refusal !== 'r1-core-closed' && r3.results[0]?.reviewed === true;
      ctx.recorder.event('demoted-core', { ok, r2: r2.results[0], cap, r3: r3.results[0], files: readdirSync(dir) });
      return ok ? { ok: true, diff: '' } : { ok: false, diff: JSON.stringify({ r2: r2.results[0], row, cap, r3: r3.results[0], closed: closed.results[0], calls }), reason: 'Demoted core or delta reason was lost, or cap refused the fix' };
    } finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; }
  },
}];
