import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness } from '../judge/review-verdict-devices.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-INPUT-NO-SILENT-TRUNCATION',
  title: 'Self review preserves the full diff across reviewer input limits',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      // The instructions around a diff grow with the review rules, so their size is asked here and not written down.
      const small = 'diff --git a/x b/x\n@@ -0,0 +1 @@\n+x\n';
      const probe = harness({ ghDiff: { status: 0, stdout: small, stderr: '' } });
      let around = 0;
      probe.deps.envModel = () => undefined;
      probe.deps.reviewRepositoryPath = ctx.universeRoot;
      probe.deps.reviewPullRequest = (input, llm) => reviewPullRequest(input, async prompt => {
        around ||= Buffer.byteLength(prompt) - Buffer.byteLength(small);
        return llm(prompt);
      });
      await runSelfReviewCliCommand(['46549'], { json: true, intent: 'Preserve the whole change', reviewerMix: null, noContextPack: true }, probe.deps);
      if (around <= 0 || around >= 100000) return { ok: false, diff: `the instructions around a diff measured ${around} bytes` };
      for (const [pr, size, expected, pack] of [
        ['46551', 100, 'gemini-acp', true],
        // The whole diff fits only without the context pack.
        ['46553', 199700 - around, 'gemini-acp', false],
        // The whole diff is over the 200,000 bytes of the first reviewer and inside those of terra.
        ['46555', 240274, 'terra', false],
        ['46557', 250000, 'refuse', false],
      ] as const) {
        const prefix = 'diff --git a/x b/x\n@@ -0,0 +1 @@\n+';
        const suffix = 'END-OF-DIFF\n';
        const n = size - prefix.length - suffix.length;
        const diff = prefix + '한'.repeat(Math.floor(n / 3)) + 'x'.repeat(n % 3) + suffix;
        const h = harness({ ghDiff: { status: 0, stdout: diff, stderr: '' } });
        const prompts: string[] = [];
        h.deps.envModel = () => undefined;
        h.deps.reviewRepositoryPath = ctx.universeRoot;
        h.deps.decideReviewer = number => ({
          pr: number, primary: 'gemini-acp', reviewer: 'gemini-acp',
          order: expected === 'refuse' ? ['gemini-acp'] : ['gemini-acp', 'terra'],
          fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 1, total: 2,
          fingerprint: 'reviewer=gemini-acp · primary=gemini-acp', line: 'sim',
        });
        h.deps.reviewPullRequest = (input, llm) => reviewPullRequest(input, async prompt => {
          prompts.push(prompt);
          await llm(prompt);
          return ['VERDICT: PASS', 'REQUIREMENT-CHECK:', '- goal: preserve every diff byte',
            '- split: single change', '- universe: isolated review', '- coreEdge: input size boundary'].join('\n');
        });
        const outcome = await runSelfReviewCliCommand([pr], { json: true, intent: 'Preserve the whole change' }, h.deps);
        const path = join(ctx.universeRoot, 'review-results', `pr-${pr}-0123456789ab.json`);
        const prompt = prompts[0] ?? '';
        const bytes = Buffer.byteLength(prompt);
        const row = outcome.results[0];
        ctx.recorder.event('review', { pr, bytes, calls: prompts.length, reviewer: row?.reviewer, dropped: row?.droppedParts });
        if (expected === 'refuse') {
          if (outcome.failed !== 1 || prompts.length || existsSync(path) || row?.verdict !== null
            || !/^input-too-large for every usable reviewer · \d+ bytes > largest cap 200000 /.test(String(row?.failureReason)))
            return { ok: false, diff: 'E1 oversized review was not refused before dispatch' };
          continue;
        }
        if (outcome.failed || !existsSync(path)) return { ok: false, diff: `${pr}: ${row?.failureReason ?? row?.error ?? h.errs.join(' ')}` };
        const saved = JSON.parse(readFileSync(path, 'utf8'));
        if (prompts.length !== 1 || !prompt.includes(diff) || prompt.includes('review context pack') !== pack
          || saved.reviewer !== expected || saved.verdict !== 'pass' || saved.inputBytes !== bytes
          // What was left out is named, and it is the context pack alone; a second line may say from which size to which.
          || saved.droppedParts.includes('context-pack') === pack
          || saved.droppedParts.some((part: string) => pack || !/^context-pack(?:$|-first-then-unchanged-neighbours: context-pack \(\d+ → \d+ bytes\)$)/.test(part))
          || (expected === 'terra' ? bytes <= 200000 : bytes > 200000))
          return { ok: false, diff: `${pr}: ${bytes} bytes, ${prompts.length} calls, ${saved.verdict}, ${saved.reviewer}, pack=${prompt.includes('review context pack')}, full=${prompt.includes(diff)}, dropped=${saved.droppedParts}, saved=${saved.inputBytes}` };
      }
      // A stale adapter returning PASS with partial coverage must not create a landing receipt.
      const cut = harness({ review: { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [],
        diffBudget: { truncated: true, shownChars: 10, totalChars: 100, omittedFiles: 1 } } });
      const rejected = await runSelfReviewCliCommand(['46559'], { json: true, reviewerMix: null, noContextPack: true }, cut.deps);
      if (rejected.failed !== 1 || rejected.results[0]?.refusal !== 'incomplete-diff'
        || existsSync(join(ctx.universeRoot, 'review-results', 'pr-46559-0123456789ab.json')))
        return { ok: false, diff: 'E1 accepted a verdict on an incomplete diff' };
      return { ok: true };
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = old;
    }
  },
}];
