// LANDED-RECEIPT-NO-REVIEW-HOLD — 12-23: four landed PRs (#51692 #50478 #50001 #50387) asked for the receipt their cells waited for, and the
// desk refused each with «review-must-open». Real: the desk's submit door, its policy and store, the review files it reads.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-RECEIPT-NO-REVIEW-HOLD',
  title: 'A landed PR gets its receipt while its review is still open; an open PR does not',
  async run(ctx) {
    const root = ctx.universeRoot, head = 'a'.repeat(40);
    mkdirSync(join(root, 'review-results'), { recursive: true });
    for (const pr of [1, 2]) writeFileSync(join(root, 'review-results', `second-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
      pr, headCommit: head, reviewer: 'second', reviewed: true, at: '2026-12-23T02:00:00Z', verdict: 'fail', mustFix: ['broken'], reviewRounds: { owner: 'OP' } }));
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const ask = (pr: string, more: Record<string, string>): string => {
      try { return submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr, head, ...more } }, Date.now()).job.status; }
      catch (e) { return (e as Error).message; }
    };
    const got = { landed: ask('1', { merged: 'true' }), landedAgain: ask('1', { merged: 'true' }), open: ask('2', {}), saysNo: ask('2', { merged: 'false' }) };
    ctx.recorder.event('judge:landed-receipt-door', got);
    const refused = `review-must-open: PR #2 head ${head} review FAIL must 1`;
    return got.landed === 'queued' && got.landedAgain === 'queued' && got.open === refused && got.saysNo === refused
      ? { ok: true } : { ok: false, reason: 'the receipt door read the review of the wrong PR', diff: JSON.stringify(got) };
  },
}];
