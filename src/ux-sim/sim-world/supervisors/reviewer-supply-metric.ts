// The scene enters the shipped review policy and placement doors. Only quota, login, and clock facts are synthetic.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewBrainRequest } from '../../../agent-substrate/review-brain-placement.js';
import { recordPlacementFallback } from '../../../kit/review-mix/fallback-ledger.js';
import { liveAdaptivePolicy, liveReviewDecision, reviewSupplyLedgerPath } from '../../../kit/review-mix/live.js';
import { loadReviewMixPolicy, type Reviewer } from '../../../kit/review-mix/index.js';
import type { SimWorldScenario } from '../types.js';

type ReviewLedgerRow = { readonly meta?: { readonly kind?: string; readonly from?: string; readonly reviewer?: string } };
const reviewLedger = (root: string): ReviewLedgerRow[] => readFileSync(join(root, 'stage-ledger/review.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as ReviewLedgerRow);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEWER-SUPPLY-METRIC', title: 'Reviewer supply windows and routing policy metrics are recorded',
  async run(ctx) {
    const now = Date.UTC(2026, 11, 16, 17);
    const policy = loadReviewMixPolicy();
    const sample = (hours: number) => liveAdaptivePolicy(policy, ctx.universeRoot, now, {
      codexLevel: () => 'L0', grokUsable: () => true, geminiBlocked: () => null, failing: () => ({}),
      loggedIn: () => false,
      paceRows: () => [{ id: 'agy:Gemini Models', usedPercent: 5, capPercent: 95, endMs: now + hours * 3_600_000 }],
    });
    sample(10.2); sample(10.2); sample(10.4);
    const rows = readFileSync(reviewSupplyLedgerPath(ctx.universeRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const hours = rows.map(row => row.rows.find((r: { reviewer: string }) => r.reviewer === 'gemini-acp')?.accounts[0]?.hours);
    ctx.recorder.event('supply-window-rows', { hours });
    if (JSON.stringify(hours) !== '[10.2,10.4]') return { ok: false, reason: 'availability window change not recorded', diff: JSON.stringify(hours) };

    // C1: use the shipped fallback-ledger writer, not a prewritten answer. Three real placement transitions
    // leave reviewer movement rows, while the supply ledger above carries the measured availability window.
    const moves: readonly [Reviewer, Reviewer][] = [
      ['agy-claude', 'grok'], ['claude-acp', 'agy-claude'], ['agy-claude', 'terra'],
    ];
    for (const [from, to] of moves) if (!recordPlacementFallback(ctx.universeRoot, {
      prs: [ctx.seed + 100], attemptId: `${ctx.scenarioId}-${ctx.seed}-${from}-${to}`, from, to,
      reason: `synthetic placement transition ${from}→${to}`, now,
    })) return { ok: false, reason: 'fallback movement was not recorded', diff: `${from}→${to}: writer returned false` };
    const fallbackRows = reviewLedger(ctx.universeRoot).filter(row => row.meta?.kind === 'placement-fallback');
    const movements = fallbackRows.map(row => `${row.meta?.from}→${row.meta?.reviewer}`);
    const decisions = [101, 102, 103].map(pr => liveReviewDecision(pr, {
      stateRoot: ctx.universeRoot, now, policy, codexLevel: () => 'L0', grokUsable: () => true,
      geminiBlocked: () => null, failing: () => ({}), loggedIn: () => false,
      paceRows: () => [{ id: 'agy:Gemini Models', usedPercent: 5, capPercent: 95, endMs: now + 10 * 3_600_000 }],
    }));
    const decisionCount = decisions.filter(decision => !!decision.reviewer).length;
    ctx.recorder.event('reviewer-supply-kpi', { availabilityRows: rows.length, decisionCount, decisions: decisions.map(decision => decision.reviewer), fallbackMoves: movements });
    if (JSON.stringify(movements) !== JSON.stringify(moves.map(([from, to]) => `${from}→${to}`))) {
      return { ok: false, reason: 'fallback KPI did not observe the ledger movements', diff: `expected=${JSON.stringify(moves)} observed=${JSON.stringify(movements)}` };
    }
    if (decisionCount <= 0) return { ok: false, reason: 'reviewer decision count was not measured', diff: `expected > 0 observed ${decisionCount}` };

    // C2: the same shipped entry is exercised once inside the YAML set and once with an explicit
    // outside-policy model. The former routes; the latter must be refused before placement.
    const env = {} as NodeJS.ProcessEnv;
    const governed = reviewBrainRequest(ctx.seed + 200, {}, env);
    const outside = reviewBrainRequest(ctx.seed + 201, { model: 'grok' }, env);
    const governedReviewer = governed.brain?.reviewer ?? null;
    const governedOutsideCount = governedReviewer && !Object.hasOwn(policy.reviewers, governedReviewer) ? 1 : 0;
    const outsideAttemptCount = outside.refusal?.startsWith('reviewer-outside-policy:') ? 1 : 0;
    const outsideRoutedCount = outside.brain && !Object.hasOwn(policy.reviewers, outside.brain.reviewer) ? 1 : 0;
    ctx.recorder.event('routing-policy-kpi', {
      governedReviewer, governedOutsideCount, outsideAttemptCount, outsideRoutedCount,
      governedRefusal: governed.refusal ?? null, outsideRefusal: outside.refusal ?? null,
    });
    if (!governedReviewer || governedOutsideCount !== 0) {
      return { ok: false, reason: 'policy-governed routing KPI was not zero', diff: `expected outside=0 observed ${governedOutsideCount} reviewer=${governedReviewer}` };
    }
    if (outsideAttemptCount !== 1 || outsideRoutedCount !== 0) {
      return { ok: false, reason: 'outside-policy routing KPI changed', diff: `expected attempt=1 routed=0 observed attempt=${outsideAttemptCount} routed=${outsideRoutedCount} refusal=${outside.refusal ?? 'none'}` };
    }
    return { ok: true };
  },
}];
