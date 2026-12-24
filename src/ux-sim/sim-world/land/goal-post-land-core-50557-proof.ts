// An interrupted first count must leave progress, not a fabricated completed tally.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageCountOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy } from '../../../kit/pr-aging/index.js';
import { keptReview, TriageAnswers } from '../../../kit/pr-aging/triage-answers.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50557-PROOF',
  title: 'An interrupted first count leaves progress without a completed tally',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const file = join(stateRoot, 'land-graph', 'pr-triage.json');
    const pol = livePrTriagePolicy();
    if (!pol) return simWorldFailure('triage policy unreadable');
    const prs: PrInfo[] = [1, 2].map(number => ({ number, head: String(number).repeat(40), base: 'main', draft: false, state: 'OPEN', title: `PR ${number}`, author: 'human', files: [] }));
    try {
      await triageCountOnce({ stateRoot, now: () => new Date('2026-12-22T06:00:00Z'), listPrs: async () => prs }, pol,
        { seatRoot: join(ctx.universeRoot, 'seat'), cellOf: () => null, reviewMust: p => { if (p.number === 2) throw new Error('interrupted'); return null; } });
      return simWorldFailure('interruption did not propagate');
    } catch (e) { if (!(e instanceof Error) || e.message !== 'interrupted') throw e; }
    if (!existsSync(file)) return simWorldFailure('interrupted first count did not persist progress');
    const body = JSON.parse(readFileSync(file, 'utf8')) as { counting?: { seen?: number; total?: number }; kpi?: unknown; inventory?: unknown };
    if (body.counting?.seen !== 1 || body.counting.total !== 2 || body.kpi !== undefined || body.inventory !== undefined)
      return simWorldFailure(`interrupted first count presented an invalid tally: ${JSON.stringify(body)}`);
    ctx.recorder.event('interrupted-first-count', { seen: body.counting.seen, total: body.counting.total });

    // Each fresh process starts over budget. A failed review is retried, but must not steal the one allowed ask forever.
    const root = join(ctx.universeRoot, 'budget');
    const answerFile = join(root, 'land-graph', 'pr-triage-answers.json');
    const counts: number[] = [];
    for (let i = 0; i < 4; i++) {
      const answers = new TriageAnswers(answerFile, { rules: 'rules', now: Date.parse('2026-12-22T06:00:00Z') + i * 1000, maxAgeHours: 6, spent: () => true });
      const review = keptReview<PrInfo>({ rests: p => [p.head], must: () => null, fail: p => p.number === 1 ? null : false }, answers);
      const result = await triageCountOnce({ stateRoot: root, now: () => new Date('2026-12-22T06:00:00Z'), listPrs: async () => prs }, pol,
        { seatRoot: join(ctx.universeRoot, 'seat'), cellOf: () => null, ...review, answers });
      const written = JSON.parse(readFileSync(join(root, 'land-graph', 'pr-triage.json'), 'utf8')) as { unanswered?: number };
      counts.push(written.unanswered ?? 0);
      if (result.inventory?.red_fail_untouched_4h !== null) return simWorldFailure('unreadable review was counted as measured');
    }
    if (JSON.stringify(counts) !== JSON.stringify([1, 0, 0, 0])) return simWorldFailure(`unreadable review starved later PR: ${JSON.stringify(counts)}`);
    const rows = JSON.parse(readFileSync(answerFile, 'utf8')) as Record<string, { said?: { v?: { fail?: boolean | null } } }>;
    if (rows['1:review']?.said?.v?.fail !== null || rows['2:review']?.said?.v?.fail !== false)
      return simWorldFailure('unreadable or later review was not recorded correctly');
    ctx.recorder.event('unreadable-budget', { counts });
    return { ok: true };
  },
}];
