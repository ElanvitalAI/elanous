import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { applyR1Door } from '../../../agent-substrate/review-r1-door.js';
import { harness, HEAD_A, HEAD_NORMAL, OPTS } from '../judge/review-verdict-devices.js';
import type { SimWorldScenario } from '../types.js';

const diff = 'diff --git a/src/card.ts b/src/card.ts\n--- a/src/card.ts\n+++ b/src/card.ts\n@@ -8,2 +8,2 @@\n keep()\n-old()\n+canvasRunWeave(card.input)\n';
const defect = 'src/card.ts:9 canvasRunWeave copies the outer card input pointing at a removed image node';
const gap = '장면은 실제 Windows 경로를 실행하지 않아 C1의 CP949 손상 방지를 증명하지 못한다';
const edges = ['src/card.ts:8 returns the wrong value', 'src/card.ts:9 style: rename the argument', 'src/card.ts:9 might break a future plugin'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-SPLIT-KEEPS-CORRECTNESS-CORE-PROOF',
  title: 'Saved review retains changed code and core proof defects',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const failures: string[] = [];
      const cases = [
        ['46704', 'C1', [gap]],
        ['46706', 'U1', [defect]],
        ['46707', 'E1', edges],
        ['46708', 'delta', ['[NEW-CORRECTNESS] ' + defect, edges[1]!]],
      ] as const;
      for (const [pr, id, must] of cases) {
        const delta = id === 'delta';
        const line = 'VERDICT:  FAIL'; // preserve the model's spacing through the split
        const raw = [line, 'MUST-FIX:', ...must.map(t => '- ' + t),
          ...(delta ? ['REQUIREMENTS:', '- DELTA-FINDING 1: FIXED'] : [])].join('\n');
        const review = await reviewPullRequest({ prDiff: diff, phaseIntent: 'repair' }, async () => raw);
        const h = harness({ review, ghDiff: { status: 0, stdout: diff, stderr: '' } });
        if (delta) {
          const at = '2026-12-15T00:00:00Z';
          const prior = { verdict: 'fail', mustFix: ['저장 결과가 유실된다'], shouldFix: [] };
          const first = applyR1Door({ root: ctx.universeRoot, head: HEAD_A, pr, at, owner: 'author', size: null, review: prior });
          if (!first) throw new Error('missing first evaluation');
          writeFileSync(join(ctx.universeRoot, 'review-results', `pr-${pr}-${HEAD_A.slice(0, 12)}.json`),
            JSON.stringify({ ...first.fields, ...prior, at, pr, headCommit: HEAD_A, reviewed: true, reviewInputChars: 10000, reviewDurationMs: 10000 }));
          const gh = h.deps.gh;
          h.deps.gh = (args, timeout) => args[0] === 'api' && args[1]?.includes('/compare/') && !args.includes('Accept: application/vnd.github.diff')
            ? { status: 0, stderr: '', stdout: JSON.stringify({ status: 'ahead', merge_base_commit: { sha: HEAD_A }, ahead_by: 1,
              commits: [{ sha: HEAD_NORMAL, parents: [{ sha: HEAD_A }] }] }) } : gh(args, timeout);
        }
        const result = await runSelfReviewCliCommand([pr], { ...OPTS, json: true, ...(delta ? { sinceReview: 'pr' } : {}) }, h.deps);
        const file = join(ctx.universeRoot, 'review-results', `pr-${pr}-${HEAD_NORMAL.slice(0, 12)}.json`);
        if (result.failed) return { ok: false, diff: JSON.stringify(result.results) };
        const row = JSON.parse(readFileSync(file, 'utf8'));
        const audit = row.reviewSplit;
        ctx.recorder.event('review.split', { id, verdict: row.verdict, must: row.mustFix, audit });
        const expectedCore = id === 'E1' ? [] : [id === 'C1' ? gap : defect];
        const expectedEdges = delta ? [edges[1]!] : id === 'E1' ? edges : [];
        const rules = delta ? ['style'] : ['untouched-line', 'style', 'speculative'];
        const ok = row.verdict === (expectedCore.length ? 'fail' : 'warn') && row.modelVerdict === 'fail'
          && row.mustFix.length === expectedCore.length && expectedCore.every(t => row.mustFix.includes(t))
          && row.shouldFix.length === expectedEdges.length && expectedEdges.every(t => row.shouldFix.includes(t))
          && (!delta || (row.r1Gate?.open?.length === 1 && row.r1Gate.open[0] === defect))
          && audit?.original.core === must.length && audit.original.edge === 0
          && audit.split.core === expectedCore.length && audit.split.edge === expectedEdges.length
          && audit.demotions.length === expectedEdges.length
          && expectedEdges.every((t, i) => audit.demotions.some((d: { text: string; rule: string; verdictLine: string }) =>
            d.text === t && d.rule === rules[i] && d.verdictLine === line));
        if (!ok) failures.push(`${id} ${row.verdict} core=${row.mustFix.length} audit=${JSON.stringify(audit)}`);
      }
      return failures.length ? { ok: false, diff: failures.join(' · ') } : { ok: true };
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = old;
    }
  },
}];
