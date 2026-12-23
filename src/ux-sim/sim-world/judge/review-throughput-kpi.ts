// REVIEW-THROUGHPUT-KPI: a truncated review ledger must not invent reviewer liveness.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStageCapacity, reviewReadings } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-THROUGHPUT-KPI',
  title: 'Review ledger coverage does not invent reviewer liveness',
  async run(ctx) {
    const now = Date.parse('2026-12-18T04:00:00Z');
    const dir = join(ctx.universeRoot, 'stage-ledger');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'review.jsonl');
    const row = (minutes: number, state: string) => JSON.stringify({ at: new Date(now - minutes * 60_000).toISOString(), meta: { state, reviewer: 'terra', reviewed: true } });
    // A rotated tail begins only ten minutes ago: it proves neither the hour nor the reviewer window.
    writeFileSync(file + '.1', '');
    writeFileSync(file, row(10, 'assigned') + '\n' + row(5, 'result') + '\n');
    const short = reviewReadings(ctx.universeRoot, now, loadStageCapacity());
    ctx.recorder.event('review-ledger-short', { hourly: short.resultsPerHour, reviewers: short.reviewers });
    if (short.resultsPerHour !== null || short.reviewers !== null) return simWorldFailure('short review history must be unmeasured', JSON.stringify(short));
    writeFileSync(file, row(400, 'requested') + '\n' + row(40, 'assigned') + '\n' + row(5, 'result') + '\n');
    const covered = reviewReadings(ctx.universeRoot, now, loadStageCapacity());
    ctx.recorder.event('review-ledger-covered', { hourly: covered.resultsPerHour, reviewers: covered.reviewers });
    if (covered.resultsPerHour !== 1 || covered.reviewers?.find(r => r.reviewer === 'terra')?.assigned !== 1) return simWorldFailure('covered review history must be measured', JSON.stringify(covered));
    return { ok: true };
  },
}];
