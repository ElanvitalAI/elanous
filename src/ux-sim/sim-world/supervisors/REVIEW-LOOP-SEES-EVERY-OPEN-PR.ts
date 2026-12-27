import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadReviewMixPolicy, reviewersOf } from '../../../kit/review-mix/index.js';
import { writeRoster } from '../../../kit/work-pull/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-LOOP-SEES-EVERY-OPEN-PR',
  title: 'An open PR without a GREEN receipt, a board place or a train ask is reviewed after the GREEN heads',
  async run({ random }) {
    const stateRoot = mkdtempSync(join(tmpdir(), 'review-every-open-'));
    try {
      const now = new Date('2026-12-23T06:00:00Z');
      const card = loadCard('review-loop');
      const greenDir = join(stateRoot, 'green'); const resultsDir = join(stateRoot, 'results'); mkdirSync(resultsDir, { recursive: true });
      const live = liveReviewLoopDeps({ stateRoot, card }, { greenDir, resultsDir, resolveRepo: () => ({ root: stateRoot, slug: null }) });
      const head = (n: number) => n.toString(16).padStart(4, '0').padEnd(40, '0');
      const pr = (number: number, minutes: number, path = 'src/a.ts', isDraft = false) => ({ number, headRefOid: head(number), isDraft, state: 'OPEN',
        createdAt: new Date(now.getTime() - minutes * 60_000).toISOString(), body: `칸: OPEN-CELL-${number}`, files: [{ path }] });
      const prs = [
        pr(1, 5),                       // GREEN receipt: first, however young
        pr(2, 600), pr(3, 300),         // nobody asked, not in the roster: oldest first
        pr(4, 60),                      // nobody asked, in the roster: before 2 and 3
        pr(5, 10),                      // newly opened, eligible without a GREEN receipt
        pr(10, 0),                      // eligible immediately, together with checks
        pr(6, 600, 'src/a.ts', true),   // a draft
        pr(7, 600, 'docs/a.md'),        // documents only
        pr(9, 40, 'apps/desktop/src/main.ts'), // nobody asked, changes what a customer opens: before the roster, though the youngest
        pr(8, 600),                     // this head already has a review
      ];
      writePregateReceipt(join(greenDir, `1-${head(1).slice(0, 12)}-sim`), { pr: 1, head: head(1), status: 'GATES_PASS_REVIEW_REQUIRED' });
      writeFileSync(join(resultsDir, `pr-8-${head(8).slice(0, 12)}.json`), JSON.stringify({ pr: 8, headCommit: head(8), reviewed: true, verdict: 'pass', reviewer: 'terra', at: now.toISOString() }));
      if (random() < 0.5) prs.reverse();
      const file = snapshotPath(stateRoot, { slug: null });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: now.getTime(), prs }));
      writeRoster(stateRoot, { version: '0.4.25', cells: ['OPEN-CELL-4'], by: 'OP', nowMs: now.getTime() });
      const started: number[] = [];
      const reviewer = reviewersOf(loadReviewMixPolicy())[0]!;
      const deps: ReviewLoopDeps = {
        landRows: () => null, proactiveGreenWaits: live.proactiveGreenWaits,
        decide: n => ({ pr: n, primary: reviewer, reviewer, order: [reviewer], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
        freeSlots: () => 1, result: () => null, alive: () => true, logTail: () => '',
        start: n => { started.push(n); return { ok: true, token: String(n), pid: n }; },
        release() {}, heartbeat() {}, stop: () => true, writeTriage: () => false, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot, card }, deps);
      for (let tick = 0; tick < 8; tick++) await withPolicies(card.policies, async () => {
        const ctx = { now, card } as BodyCtx;
        const obs = await body.observe(ctx) as Observation;
        for (const a of body.plan(obs, ctx)) await body.actions[a.action]!.run(a.target ?? '', { ...ctx, obs, by: 'test' });
      });
      return started.join() === '1,9,4,2,3,5,10' ? { ok: true } : { ok: false, reason: 'GREEN first, then every open PR nobody asked about: customer, roster, oldest, including newly opened heads', diff: JSON.stringify({ started }) };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  },
}];
