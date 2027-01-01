import { limitedReviewGatePr } from '../../../cli/land-graph-cli.js';
import { readReviewGate, trainReviewAdmissionPort } from '../../../land-graph/review-gate-live.js';
import { verifyAllSameHeadReviews } from '../../../cli/pr-land-overlap-evidence.js';
import { reviewAdmission, loadReviewHoldPolicy, type LiveReviewHold } from '../../../land-graph/review-hold.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const head = 'a'.repeat(40), sha = 'b'.repeat(40);
const pr = (state: PrInfo['state']): PrInfo => ({ number: 50387, head, base: 'main', draft: false, state, title: 'sim', author: 'sim', files: [], labels: [], ...(state === 'MERGED' ? { mergeSha: sha } : {}) });
const ids = ['REVIEW-GATE-LANDED-ANSWER', 'REVIEW-GATE-LANDED-NEVER-ADMITS', 'REVIEW-GATE-CLOSED-UNMERGED', 'REVIEW-GATE-OPEN-FILES-UNKNOWN'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = ids.map((id, i) => ({
  id, title: id,
  async run(ctx) {
    const p = pr(i < 2 ? 'MERGED' : i === 2 ? 'CLOSED' : 'OPEN');
    if (i === 0) {
      const open = pr('OPEN');
      const check = (subject: string, remoteHead: string, remoteStatus: number) => limitedReviewGatePr(open.number, async () => [open], args => {
        if (args[0] === 'fetch') return { status: 0, stdout: '' };
        if (args[0] === 'log') return { status: 0, stdout: subject };
        return { status: remoteStatus, stdout: `${remoteHead}\trefs/pull/${open.number}/head\n` };
      });
      if (!(await check('unrelated', head, 0)) || await check(`landed (#${open.number})`, head, 0) ||
          await check('unrelated', sha, 0) || await check('unrelated', head, 1)) {
        return { ok: false, reason: 'limited-review-gate-mismatch', diff: 'the limited gate gave a wrong answer for a landed, moved or unreadable head' };
      }
    }

    const hold = (): LiveReviewHold => ({ fp: () => 'sim', awaitsSecondReading: () => false, admission: q => i === 1 || i === 2 ? { admit: true, via: 'clear', why: 'sim clear' } : reviewAdmission({ pr: q.number, head: q.head, title: q.title, labels: [], files: q.files, landHold: null, pregateSecurity: { status: 'CLEAN', candidates: 0 }, postLand: true, reviews: [], waivers: [], carries: () => ({ same: false, unmeasured: true, reason: 'sim' }) }, loadReviewHoldPolicy()) });
    const read = await readReviewGate({ stateRoot: ctx.universeRoot, landedPr: async () => i < 2 ? p : null, prNow: async () => i < 2 ? pr('OPEN') : p, receipt: () => ({ dir: ctx.universeRoot, head, host: 'sim', focused: [], rawDir: '' }) }, p.number, hold);
    const answer = read?.answer();
    const admission = read?.admission();
    const port = trainReviewAdmissionPort(read)(p.number, head);
    const verdict = verifyAllSameHeadReviews({ pr: p.number, expectedHead: head, reviewResultsDir: '/sim', listDir: () => [`OP-${p.number}-${head.slice(0, 12)}.json`], readFile: () => JSON.stringify({ pr: p.number, headCommit: head, reviewed: true, verdict: 'fail', mustFix: ['core: fix'], securityFindings: [] }), trainReviewAdmission: trainReviewAdmissionPort(read) });
    const missing = i === 0 ? await readReviewGate({ stateRoot: ctx.universeRoot, prNow: async () => null, receipt: () => null }, p.number, hold) : null;
    const ok = i === 0 ? answer?.result === 'already-landed' && answer.mergeSha === sha && !('admit' in answer) && missing === null
      : i === 1 ? admission?.admit !== true && port?.admit !== true && !verdict.ok
      : admission?.admit === false;
    ctx.recorder.event('review-gate.landed', { answer, admission, port });
    return ok ? { ok: true } : { ok: false, reason: 'review-gate-landed-mismatch', diff: JSON.stringify({ answer, admission, port }) };
  },
}));
