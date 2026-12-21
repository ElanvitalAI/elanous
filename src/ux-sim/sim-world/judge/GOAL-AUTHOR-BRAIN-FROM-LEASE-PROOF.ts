import { deepEqual, equal, ok } from 'node:assert/strict';
import { acquireLease, cellWriterLeasePath, fileLeaseStore, releaseLease } from '../../../nexus/cell-writer-lease.js';
import { appendSupplyLedgerRow, supplyLedgerPath } from '../../../kit/supply-requisition/ledger.js';
import { loadCard } from '../../../loop-agent/card.js';
import { liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { authorRatioLine } from '../../../kit/review-mix/author.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-AUTHOR-BRAIN-FROM-LEASE-PROOF',
  title: 'Exclude the assigned author family through reviewer selection and fallback',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const store = fileLeaseStore(cellWriterLeasePath(stateRoot));
    const head = 'a'.repeat(40);
    const lease = (cell: string, brain: string | null) => {
      const claim = { cell, version: 'fixture', seat: 'fixture', nowMs: 0 };
      ok(acquireLease(store, { ...claim, worktree: '', head: 'unknown',
        assignment: { worker: 'fixture', brain, door: 'fleet-spawn', host: null } }).ok);
      releaseLease(store, { ...claim, nowMs: 1 });
    };
    const deps = liveReviewLoopDeps({ stateRoot, card: loadCard('review-loop') }, {
      resolveRepo: () => ({ root: null, slug: null }),
      runGh: args => {
        const pr = Number(args[args.indexOf('view') + 1]);
        ok(args.includes('--json') && args.some(a => a.split(',').includes('body')));
        return { ok: true, stdout: JSON.stringify({ body: `칸: CELL-${pr}`, headRefOid: head,
          headRefName: pr === 4 ? 'feature/plain' : 'feature/gemini', commits: [] }) };
      },
    });
    const read = (pr: number) => {
      const families = deps.authorFamilies!(pr, head);
      ok(families);
      return families;
    };
    const policy = { ...loadReviewMixPolicy(), mix: { terra: 100, 'claude-acp': 0, 'gemini-acp': 0 },
      whenBlocked: ['gemini-acp' as const] };
    const pick = () => decideReviewer({ pr: 1, policy, signals: null, authorFamilies: read(1) });
    equal(pick().reviewer, 'terra');
    lease('CELL-1', 'codex');
    const d = pick(); // cached GitHub facts must not mask a later assignment
    equal(d.reviewer, 'gemini-acp', 'The assigned codex author must displace the codex primary');
    deepEqual(d.authorFamilies, ['codex']);
    for (const r of [...d.order, ...d.fallback]) ok(policy.independence!.reviewerFamily[r] !== 'codex');
    lease('CELL-2', null);
    deepEqual(read(2), []);
    deepEqual(read(3), ['gemini']);
    deepEqual(read(4), []);
    appendSupplyLedgerRow(supplyLedgerPath(stateRoot), seq => ({ seq, kind: 'receipt', at: new Date(0).toISOString(),
      goalId: 'CELL-2', workKind: 'implement', requisitionId: 'fixture', brain: 'codex' }));
    deepEqual(read(2), ['codex']);
    const line = authorRatioLine([read(1), read(2), read(3), read(4), undefined]);
    equal(line, 'Author unknown ratio: 1/4 (25.0%)');
    ctx.recorder.event('review.author', { reviewer: d.reviewer, line });
    return { ok: true };
  },
}];
