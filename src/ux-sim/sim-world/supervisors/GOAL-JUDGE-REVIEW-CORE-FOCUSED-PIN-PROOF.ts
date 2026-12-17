import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { contractReviewEvidence } from '../../../kit/requirement-judge/contract-review.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-REVIEW-CORE-FOCUSED-PIN-PROOF',
  title: 'Only same-head passing focused pins settle each fixed general review finding',
  async run(ctx) {
    const root = ctx.universeRoot;
    const io = liveReviewIo(root);
    if (!io) return { ok: false, diff: 'review ledger unavailable' };
    const model = resourceFacts().review.primary;
    const pr = ctx.seed + 1;
    const head = createHash('sha1').update(ctx.engine).digest('hex');
    const file = 'repair.test.ts';
    const core = { class: 'core', fixed: true, text: 'r1 core ①: dirty checkout' } as const;
    const other = { class: 'core', fixed: true, text: 'branch moved' } as const;
    const record = (securityFindings: string[]) => recordReviewResult(io, {
      pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true,
      verdict: 'warn', findings: [core, other], securityFindings,
    }, new Date()).ok;
    if (!record([])) return { ok: false, diff: 'review write failed' };
    const raw = `${file}:\n(pass) #${pr} r1 core ①: dirty work stays local\n(pass) branch moved [1ms]\n 2 pass\n 0 fail\n`;
    const receipt = (log: string) => {
      writeFileSync(join(root, 'focused.raw'), log);
      writeFileSync(join(root, 'receipt.json'), JSON.stringify({ pr, head, focused: [file], steps: [{ name: 'focused', exit: 0 }],
        rawSha256: { 'focused.raw': createHash('sha256').update(log).digest('hex') } }));
      return readPregateReceipt(root, { expectedPr: pr })!;
    };
    const judge = (r: ReturnType<typeof receipt>) => contractReviewEvidence(root, pr, head, r);
    const good = receipt(raw);
    const positive = judge(good);
    const held = {
      stale: judge({ ...good, head: head.split('').reverse().join('') }),
      reused: judge({ ...good, reusedFrom: head }),
      absent: judge({ ...good, focusedExit: null }),
      failed: judge({ ...good, focusedExit: 1 }),
      unlisted: judge({ ...good, focused: ['other.test.ts'] }),
      wrongReceipt: judge({ ...good, pr: pr + 1 }),
      red: judge({ ...good, red: { failed: [] } }),
      rawFailure: judge(receipt(raw.replace('(pass) branch', '(fail) branch'))),
      unrelated: judge(receipt(raw.replace('branch moved', 'unrelated'))),
      skipped: judge(receipt(raw.replace('(pass) branch', '(skip) branch'))),
      todo: judge(receipt(raw.replace('(pass) branch', '(todo) branch'))),
      noPr: judge({ ...good, pr: undefined }),
      wrongPr: judge(receipt(raw.replace(`#${pr}`, `#${pr + 1}`))),
      tampered: judge(good),
    };
    if (!record(['secret in log'])) return { ok: false, diff: 'security write failed' };
    const security = judge(receipt(raw));
    ctx.recorder.event('review.focused', { positive, held, security });
    const leaks = Object.entries(held).filter(([, result]) => result.reviewCoreClear);
    if (!positive.reviewCoreClear || leaks.length || security.reviewCoreClear || security.securityClear)
      return { ok: false, diff: JSON.stringify({ positive, leaks, security }) };
    return { ok: true };
  },
}];
