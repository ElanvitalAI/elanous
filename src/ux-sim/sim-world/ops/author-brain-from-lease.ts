import { deepEqual, equal, ok } from 'node:assert/strict';
import { authorRatioLine } from '../../../kit/review-mix/author.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { appendSupplyLedgerRow, supplyLedgerPath } from '../../../kit/supply-requisition/ledger.js';
import { loadCard } from '../../../loop-agent/card.js';
import { liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { acquireLease, cellWriterLeasePath, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTHOR-BRAIN-FROM-LEASE',
  title: 'Keep Terra out of Codex-authored reviews and report unknown lineage',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const store = fileLeaseStore(cellWriterLeasePath(stateRoot));
    const head = 'a'.repeat(40);
    const deps = liveReviewLoopDeps({ stateRoot, card: loadCard('review-loop') }, {
      resolveRepo: () => ({ root: null, slug: null }),
      runGh(args) {
        const pr = Number(args[args.indexOf('view') + 1]);
        return { ok: true, stdout: JSON.stringify({
          body: `칸: OPS-${pr}`, headRefName: 'feature/gemini', commits: [],
        }) };
      },
    });
    const policy = { ...loadReviewMixPolicy(), mix: { terra: 100, 'claude-acp': 0, 'gemini-acp': 0 },
      whenBlocked: ['terra', 'gemini-acp'] as const };
    const read = (pr: number) => {
      const families = deps.authorFamilies!(pr, head);
      ok(families);
      return families;
    };
    const pick = (pr: number) => decideReviewer({ pr, policy, signals: null, authorFamilies: read(pr),
      stickyReview: { reviewer: 'terra', subject: 'previous review', failing: {} } });
    for (const pr of [71, 72]) {
      ok(acquireLease(store, { cell: `OPS-${pr}`, version: 'fixture', seat: 'fixture', worktree: '',
        head: 'unknown', nowMs: 0, assignment: { worker: 'fixture', brain: pr === 71 ? 'codex' : null,
          door: 'fleet-spawn', host: null } }).ok);
    }
    if (pick(71).reviewer !== 'gemini-acp') return simWorldFailure('Codex lease did not displace sticky Terra');
    // A missing brain must stay unknown even with a suggestive branch name.
    deepEqual(read(72), []);
    equal(pick(72).reviewer, 'terra');
    const line = authorRatioLine([read(71), read(72), undefined]);
    equal(line, 'Author unknown ratio: 1/2 (50.0%)');
    appendSupplyLedgerRow(supplyLedgerPath(stateRoot), seq => ({ seq, kind: 'receipt', at: new Date(0).toISOString(),
      goalId: 'OPS-72', workKind: 'implement', requisitionId: 'fixture', brain: 'codex' }));
    for (const pr of [71, 72]) {
      const decision = pick(pr);
      deepEqual(decision.authorFamilies, ['codex']);
      equal(decision.blocked.terra, 'independence: author codex');
      equal(decision.reviewer, 'gemini-acp');
      deepEqual(decision.order, ['gemini-acp']);
      deepEqual(decision.fallback, []);
      ctx.recorder.event('review.assignment', { pr, reviewer: decision.reviewer, blocked: decision.blocked.terra });
    }
    const after = authorRatioLine([read(71), read(72)]);
    equal(after, 'Author unknown ratio: 0/2 (0.0%)');
    ctx.recorder.event('review.lineage', { before: line, after });
    return { ok: true };
  },
}];
