import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { refusalFromLog, refusalWantsFull } from '../../../kit/review-loop/index.js';
import type { ReviewDecision } from '../../../kit/review-mix/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, readReviewResultView, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-TURNAROUND-FALLBACK',
  title: 'Both unavailable and invalid delta bases automatically fall back to full',
  async run(ctx) {
    const causes = ['delta-diff-unavailable', 'delta-base-invalid'] as const;
    const summary: Array<{ cause: string; fullRuns: boolean[] }> = [];

    for (const [idx, cause] of causes.entries()) {
      const root = mkdtempSync(join(ctx.universeRoot, `review-fallback-${cause}-s${ctx.seed}-`));
      try {
        const stateRoot = join(root, 'state');
        const resultsDir = join(root, 'review-results');
        mkdirSync(resultsDir, { recursive: true });

        const pr = 5600 + ctx.seed * 10 + idx;
        const head = `${pr.toString(16).padStart(8, '0')}${'cd'.repeat(16)}`;
        const now = new Date('2026-12-08T09:00:00Z');
        let alive = true;
        let tickNow = now;
        const starts: boolean[] = [];
        const logLine = cause === 'delta-diff-unavailable'
          ? JSON.stringify({ pr: String(pr), refusal: 'delta-diff-unavailable', headCommit: head })
          : JSON.stringify({ pr: String(pr), refusal: 'delta-base-invalid', deltaRefusal: 'saved-review-head-not-ancestor', headCommit: head });

        if (!refusalWantsFull(refusalFromLog(logLine))) {
          return { ok: false, reason: `${cause} did not classify as wanting --full`, diff: logLine };
        }

        const card = loadCard('review-loop');
        const deps: ReviewLoopDeps = {
          landRows: () => [{ at: now.toISOString(), pr, head, event: 'decision', cls: 'review-required' }],
          decide: (): ReviewDecision => ({
            pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {},
            claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '',
          }),
          freeSlots: () => 4,
          result: (n, h) => readReviewResultView(resultsDir, n, h),
          alive: () => alive,
          logTail: () => logLine,
          start: (_n, _h, _rev, _log, opts) => {
            starts.push(Boolean(opts?.full));
            alive = true;
            return { ok: true, token: `tok-${starts.length}`, pid: 9000 + starts.length };
          },
          release: () => {},
          heartbeat: () => {},
          stop: () => true,
          writeTriage: () => false,
          post: () => null,
        };

        const body = createReviewLoopBody({ stateRoot, card }, deps);
        const tick = () => withPolicies(card.policies, async () => {
          const tickCtx = { now: tickNow, card } as unknown as BodyCtx;
          const obs = await body.observe(tickCtx) as Observation;
          for (const pa of body.plan(obs, tickCtx)) {
            await body.actions[pa.action]!.run(pa.target ?? '', { ...tickCtx, obs, by: 'sim' });
          }
        });

        await tick();
        alive = false;
        tickNow = new Date(now.getTime() + 60_000);
        await tick();
        tickNow = new Date(now.getTime() + 120_000);
        await tick();

        summary.push({ cause, fullRuns: starts });
        if (JSON.stringify(starts) !== '[false,true]') {
          return {
            ok: false,
            reason: `Expected [false,true] run sequence for ${cause}`,
            diff: JSON.stringify({ cause, starts }),
          };
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }

    ctx.recorder.event('review.delta-to-full-fallback', { seed: ctx.seed, summary });
    return { ok: true };
  },
}];
