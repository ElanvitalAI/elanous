import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { liveReviewDecision } from '../../../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DEAD-REVIEWER-BLOCK',
  title: 'Skip Claude after five missing verdicts and report login',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const io = { store: fileReviewLedgerStore(stateRoot), policy: loadReviewStagePolicy().policy! };
    const start = Date.parse('2026-12-12T07:00:00Z');
    const decide = (now: number) => liveReviewDecision(46006, {
      stateRoot, now, codexLevel: () => 'L0', geminiBlocked: () => null, grokUsable: () => false,
      allocation: { mix: { terra: 0, 'claude-acp': 50, 'gemini-acp': 50 }, claudeAccount: 'default', claudeHome: stateRoot },
    });
    const before = decide(start);
    for (const [i, pr] of [46001, 46002, 46003, 46004, 46005].entries()) {
      const at = new Date(start + i * 2 * 60_000);
      const request = { pr, head: 'a'.repeat(40), actor: 'REVIEW-LOOP', via: 'review-loop' } as const;
      if (!requestReview(io, request, at).ok || !recordReviewResult(io, {
        ...request, reviewer: 'claude-acp', reviewed: false, verdict: null, failed: true, failureReason: 'no-verdict-line',
      }, at).ok) return { ok: false, diff: `Could not record PR #${pr}` };
    }
    const next = decide(Date.parse('2026-12-12T07:10:00Z'));
    const repeat = decide(Date.parse('2026-12-12T07:11:00Z'));
    const incidents = readIncidents({ stateRoot, policy: loadIncidentPolicy().policy! });
    const recovered = decide(Date.parse('2026-12-12T08:08:00Z'));
    const checks = [before.reviewer === 'claude-acp', next.primary === 'claude-acp', next.reviewer === 'gemini-acp',
      !next.order.includes('claude-acp'), next.line.includes('claude-acp blocked: failure-streak blocked until 08:08Z · cause: login'),
      repeat.reviewer === 'gemini-acp', incidents.length === 1 && incidents[0]?.owner === 'GUARDIAN' && incidents[0].meta.count === 1,
      recovered.reviewer === 'claude-acp'];
    ctx.recorder.event('review.selection', { before: before.line, next: next.line, recovered: recovered.line, checks });
    ctx.recorder.event('simkit.metric', { tasks: checks.length, completed: checks.filter(Boolean).length });
    return checks.every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ checks, line: next.line }) };
  },
}];
