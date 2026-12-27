// An interrupted first count must leave progress, not a fabricated completed tally.
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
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
    // Interrupt the progress writer itself, outside the per-PR read isolation boundary.
    // Move the directory aside so the already-written progress survives the interruption.
    const landDir = join(stateRoot, 'land-graph');
    const savedDir = join(stateRoot, 'land-graph-saved');
    let blocked = false;
    try {
      await triageCountOnce({ stateRoot, now: () => new Date('2026-12-22T06:00:00Z'), listPrs: async () => prs }, pol,
        { seatRoot: join(ctx.universeRoot, 'seat'), cellOf: () => null, reviewMust: p => {
          if (p.number === 2) {
            renameSync(landDir, savedDir);
            writeFileSync(landDir, 'block progress');
            blocked = true;
          }
          return null;
        } });
      return simWorldFailure('interruption did not propagate');
    } catch (e) {
      if (!blocked || !(e instanceof Error) || !('code' in e) || (e.code !== 'EEXIST' && e.code !== 'ENOTDIR')) throw e;
    } finally {
      if (blocked) { unlinkSync(landDir); renameSync(savedDir, landDir); }
    }
    if (!existsSync(file)) return simWorldFailure('interrupted first count did not persist progress');
    const body = JSON.parse(readFileSync(file, 'utf8')) as { counting?: { seen?: number; total?: number }; kpi?: unknown; inventory?: unknown };
    if (body.counting?.seen !== 1 || body.counting.total !== 2 || body.kpi !== undefined || body.inventory !== undefined)
      return simWorldFailure(`interrupted first count presented an invalid tally: ${JSON.stringify(body)}`);
    ctx.recorder.event('interrupted-first-count', { seen: body.counting.seen, total: body.counting.total });

    // A bad PR read, unlike an interrupted writer, is isolated so later PRs can finish.
    const isolatedRoot = join(ctx.universeRoot, 'isolated');
    const isolated = await triageCountOnce({ stateRoot: isolatedRoot, now: () => new Date('2026-12-22T06:00:00Z'), listPrs: async () => prs }, pol,
      { seatRoot: join(ctx.universeRoot, 'seat'), cellOf: () => null, reviewMust: p => { if (p.number === 1) throw new Error('bad read'); return null; } });
    const isolatedFile = JSON.parse(readFileSync(join(isolatedRoot, 'land-graph', 'pr-triage.json'), 'utf8')) as { unanswered?: number; counting?: unknown };
    const log = readFileSync(join(isolatedRoot, 'land-graph', 'pr-triage.jsonl'), 'utf8');
    if (isolated.kpi.open_prs !== 2 || isolatedFile.unanswered !== 1 || isolatedFile.counting !== undefined || !log.includes('bad read'))
      return simWorldFailure('failed PR read was not isolated and recorded');
    ctx.recorder.event('isolated-read', { unanswered: isolatedFile.unanswered });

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
