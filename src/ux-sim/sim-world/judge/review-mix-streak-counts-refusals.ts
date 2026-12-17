// REVIEW-MIX-STREAK-COUNTS-REFUSALS — real ledger writer and reviewer-mix reader in an isolated state root.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideReviewer, loadReviewMixPolicy, reviewFailureStreaks } from '../../../kit/review-mix/index.js';
import { liveReviewFailureBlocks } from '../../../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const START = Date.parse('2026-12-07T04:00:00.000Z');
const MINUTE = 60_000;
const REFUSALS = ['delta-diff-over-budget', 'main-merge-unknown', 'waiver-needed'] as const;
const TERRA_MODEL = 'gpt-' + '6.1-' + 'terra';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-MIX-STREAK-COUNTS-REFUSALS',
  title: 'Refusals do not block terra and a model-name success clears the streak',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-mix-streak');
    const store = fileReviewLedgerStore(root);
    const policy = loadReviewMixPolicy();
    const io = { store, policy: loadReviewStagePolicy().policy! };
    const problems: string[] = [];
    for (const [i, refusal] of REFUSALS.entries()) {
      const pr = 48001 + i;
      const at = new Date(START + i * MINUTE);
      if (!requestReview(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' }, at).ok ||
          !recordReviewResult(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra',
            reviewed: false, verdict: null, failed: true, refused: refusal, failureReason: refusal }, at).ok) {
        problems.push(`could not record refusal ${i + 1}`);
      }
    }
    const fresh = store.read().rows.filter(row => row.phase === 'result');
    if (fresh.length !== 3 || fresh.some(row => row.meta?.failed !== false)) problems.push('pre-invocation refusal wrote failed=true');

    // Old ledgers carried failed=true and no refused field. Recreate those bytes as a fake historical device.
    const ledger = join(root, 'stage-ledger', 'review.jsonl');
    const oldRows = readFileSync(ledger, 'utf8').trimEnd().split('\n').map(line => {
      const row = JSON.parse(line) as { phase?: string; meta?: Record<string, unknown> };
      if (row.phase === 'result' && row.meta) { row.meta.failed = true; delete row.meta.refused; }
      return JSON.stringify(row);
    });
    writeFileSync(ledger, `${oldRows.join('\n')}\n`);

    const successAt = new Date(START + 3 * MINUTE);
    if (!requestReview(io, { pr: 48004, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' }, successAt).ok ||
        !recordReviewResult(io, { pr: 48004, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: TERRA_MODEL,
          reviewed: true, verdict: 'PASS' }, successAt).ok) problems.push('could not record terra alias success');

    const rows = store.read().rows.filter(row => row.phase === 'result');
    const streakRows = rows.map(row => ({ reviewer: String(row.meta?.reviewer), at: Date.parse(row.at),
      failed: row.meta?.failed === true, overload: row.meta?.overload === true,
      refused: typeof row.meta?.refused === 'string' || (typeof row.meta?.failureReason === 'string' && REFUSALS.some(r => String(row.meta?.failureReason).includes(r))) }));
    const pure = reviewFailureStreaks(streakRows, { runs: 3, blockMin: 60 }, START + 4 * MINUTE);
    const live = liveReviewFailureBlocks(root, policy, START + 4 * MINUTE);
    if (rows.length !== 4 || pure.terra !== undefined || live.terra !== undefined) problems.push('refusal ledger and alias success still block terra');

    // The alias must also clear a real three-failure streak; refusal filtering alone cannot prove this.
    const actualFailures = [0, 1, 2].map(i => ({ reviewer: 'terra', at: START + i * MINUTE, failed: true, overload: false }));
    const aliasSuccess = { reviewer: TERRA_MODEL, at: START + 3 * MINUTE, failed: false, overload: false };
    if (reviewFailureStreaks(actualFailures, { runs: 3, blockMin: 60 }, START + 4 * MINUTE).terra === undefined ||
        reviewFailureStreaks([...actualFailures, aliasSuccess], { runs: 3, blockMin: 60 }, START + 4 * MINUTE).terra !== undefined) {
      problems.push('terra model success did not reset an actual failure streak');
    }
    const decision = decideReviewer({ pr: 48004, policy, signals: {
      codexLevel: 'L0', claude: { account: 'sim', home: root, looked: [], unmeasured: false },
      grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null, failing: live,
    } });
    if (decision.reviewer === null) problems.push('review request refused with reviewer-mix-none');
    ctx.recorder.event('review-mix-streak', { refusalFailed: fresh.map(row => row.meta?.failed), pure, live, reviewer: decision.reviewer, problems });
    return problems.length ? { ok: false, reason: problems[0]!, diff: problems.join(' · ') } : { ok: true };
  },
}];
