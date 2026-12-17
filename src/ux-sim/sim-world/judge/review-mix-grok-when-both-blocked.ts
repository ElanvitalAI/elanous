import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { composeReviewMix, readLlmPackRaw } from '../../../kit/resource-facts/llm-pack.js';
import { pickReviewer } from '../../../kit/review-loop/index.js';
import { adaptiveReviewPolicy, decideReviewer, parseReviewMixPolicy, type ReviewSignals } from '../../../kit/review-mix/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, markReviewConsumed, runSelfReviewThroughDoor } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-MIX-GROK-WHEN-BOTH-BLOCKED',
  title: 'Blocked Claude ACP and agy leave even PRs to terra and odd PRs to grok',
  async run(ctx) {
    const pack = readLlmPackRaw().raw!;
    const base = parseReviewMixPolicy(composeReviewMix(pack, 'subscription'));
    const io = { store: fileReviewLedgerStore(ctx.universeRoot), policy: loadReviewStagePolicy().policy! };
    const now = Date.parse('2026-12-17T00:00:00Z');
    function route(pr: number, used: number | null) {
      const signals: ReviewSignals = {
        codexLevel: 'L0', claude: { account: null, home: null, unmeasured: true, looked: [] },
        geminiBlocked: 'agy unavailable', grokUsable: true, weeklyUsableAt: cap => used !== null && used < cap,
      };
      const { policy } = adaptiveReviewPolicy({ policy: base, signals, now, claudeAccounts: [], stopAt: 0.8, paceRows: [
        { id: 'openai-codex:default', usedPercent: 10, capPercent: 100, endMs: null }, // 출처: #47055 review-mix/supply.sim.test.ts rich codex fixture
        { id: 'grok:default', usedPercent: used, capPercent: 80, endMs: null }, // 출처: #47055 graphs/policies/llm/accounts.yaml grok weekly cap
      ] });
      const decision = decideReviewer({ pr, policy, signals });
      const { reviewer } = pickReviewer(decision, new Set());
      ctx.recorder.event('review.assignment', { pr, used, reviewer, mix: decision.mix });
      return { reviewer, mix: decision.mix };
    }
    for (const used of [70, null]) {
      if (route(46007, used).reviewer !== 'terra') return { ok: false, diff: 'Capped or unmeasured Grok received an odd PR' };
    }
    for (const [pr, head, expected] of [[46006, 'a'.repeat(40), 'terra'], [46007, 'b'.repeat(40), 'grok'], [46007, 'c'.repeat(40), 'grok']] as const) {
      const { reviewer, mix } = route(pr, 69);
      if (mix?.terra !== 50 || mix.grok !== 50 || reviewer !== expected) return { ok: false, diff: `Unexpected split or reviewer for #${pr}: ${reviewer}` };
      const engine = base.reviewers[reviewer].engine;
      const result = await runSelfReviewThroughDoor(io, {
        acquire: () => ({ status: 'acquired', token: head }), release: () => {},
      }, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer, engine, model: engine },
      () => ({ reviewed: true, verdict: 'PASS', coreClear: true, securityClear: true }), () => new Date(now));
      if (!result.ok) return { ok: false, diff: result.reason };
      const land = markReviewConsumed(io, { pr, head, actor: 'TRAIN-MANAGER', consumer: 'land' }, new Date(now));
      if (!land.ok) return { ok: false, diff: land.reason };
    }
    const rows = readFileSync(join(ctx.universeRoot, 'stage-ledger', 'review.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const assigned = rows.filter(row => row.meta.state === 'assigned').map(row => [row.meta.pr, row.meta.reviewer, row.reason]);
    ctx.recorder.event('review.ledger', { assigned });
    const expected = [[46006, 'terra', 'assigned reviewer=terra'], [46007, 'grok', 'assigned reviewer=grok'], [46007, 'grok', 'assigned reviewer=grok']];
    return JSON.stringify(assigned) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(assigned) };
  },
}];
