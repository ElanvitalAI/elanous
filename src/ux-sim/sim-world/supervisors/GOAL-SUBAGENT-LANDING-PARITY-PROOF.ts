// Synthetic transport events enter the production train graph; the independent oracle compares producer bodies.
// Process lifecycle edges are N/A: this slice neither starts nor reaps worker processes.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain, type LandReceipt, type ReviewResult, type TrainPorts } from '../../../land-graph/train/body.js';
import { foldLandingBodyOutcomes } from '../../../land-graph/train/body-attribution.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

const policy = () => parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
const cases = [
  ['GOAL-SUBAGENT-LANDING-PARITY-PROOF', 'PASS', 'Subagent and mission PRs land through the same train with producer-tagged evidence'],
  ['SUBAGENT-LANDING-REVIEW-FAIL', 'FAIL', 'A failed review is a negative body sample, even when the same head retries next window'],
  ['SUBAGENT-LANDING-REVIEW-UNAVAILABLE', 'none', 'An unavailable reviewer parks the head without penalizing its producer'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, verdict, title]) => ({
  id, title,
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'subagent-landing-proof-'));
    const fail = (reason: string, diff: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(diff) });
    try {
      const paths: string[][] = [];
      const allRows: Record<string, unknown>[] = [];
      for (const body of ['mission', 'subagent']) {
        const car: Car = { pr: ctx.seed * 2 + (body === 'mission' ? 0 : 1), head: 'a'.repeat(40), files: ['src/proof/change.ts'],
          changedLines: 1, priorRefusals: 0, receipt: 'PREGATE-GREEN/proof', workerBody: body };
        const rows: Record<string, unknown>[] = [];
        const calls: string[] = [];
        const receipts: LandReceipt[] = [];
        const ports: TrainPorts = {
          main: async () => 'main', now: () => 10,
          ledger: row => rows.push({ ...row, at: 10 }),
          verifyReceipt: async () => { calls.push('receipt'); return { reviewRequired: true }; },
          securityRequired: () => true,
          review: async (): Promise<ReviewResult> => {
            calls.push('review');
            if (verdict === 'none') throw new Error('synthetic reviewer timeout');
            return { verdict, securityFindings: [], findings: verdict === 'FAIL' ? ['Missing edge coverage'] : [] };
          },
          build: async (_base, cars) => { calls.push('build'); return { commit: 'train', merged: [...cars], conflicts: [] }; },
          check: async () => { calls.push('check'); return { verdict: 'green', detail: 'synthetic green' }; },
          land: async (_car, receipt) => { calls.push('land'); receipts.push(receipt); return { landed: true, detail: 'synthetic merge' }; },
        };
        const result = await runLandTrain([car], ports, policy(), { root: join(root, body) });
        paths.push(result.path);
        const review = rows.find(row => row.event === 'train.review');
        if (review?.body !== body || review.verdict !== verdict || result.status !== 'done')
          return fail('Review attribution or completion mismatch', { review, status: result.status });
        const outcomes = rows.filter(row => row.event === 'train.body-outcome');
        const counts = foldLandingBodyOutcomes(rows, 0, 20)[body];
        if (verdict === 'PASS') {
          const receipt = receipts[0];
          if (result.landed.length !== 1 || !calls.includes('check') || calls.indexOf('review') > calls.indexOf('land')
            || !calls.includes('receipt') || receipt?.prs[String(car.pr)] !== car.head || receipt.commit !== 'train'
            || outcomes.length !== 1 || outcomes[0]?.outcome !== 'landed' || counts?.successes !== 1 || counts.failures !== 0)
            return fail('Landing path or successful sample mismatch', { result, calls, receipts, outcomes, counts });
        } else {
          if (result.landed.length || calls.includes('land') || result.sentBack[0]?.park?.head !== car.head)
            return fail('Uncleared head escaped review hold', { result, calls });
          if (verdict === 'FAIL') {
            if (!outcomes.length || outcomes.some(row => row.outcome !== 'review-failed') || counts?.failures !== 1 || counts.successes !== 0)
              return fail('Failed review did not produce one negative sample', { outcomes, counts });
            const retry = [...rows, ...outcomes.map(row => ({ ...row, at: 20 }))];
            if (Object.keys(foldLandingBodyOutcomes(retry, 20, 40)).length)
              return fail('Repeated failed head inflated the next window', retry);
          } else if (outcomes.length || counts) return fail('Reviewer outage penalized producer', { outcomes, counts });
        }
        // Distinct synthetic PRs allow the combined ledger to split bodies without conflicting attribution.
        allRows.push(...rows);
      }
      if (JSON.stringify(paths[0]) !== JSON.stringify(paths[1])) return fail('Bodies took different train paths', paths);
      const split = foldLandingBodyOutcomes(allRows, 0, 20);
      if (verdict !== 'none' && (!split.subagent || !split.mission)) return fail('Landing KPI body split missing', split);
      ctx.recorder.event('subagent-landing-parity', { verdict, split, path: paths[0] });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}));
