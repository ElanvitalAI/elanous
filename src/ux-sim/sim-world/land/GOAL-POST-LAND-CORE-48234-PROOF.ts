// GOAL-POST-LAND-CORE-48234-PROOF — POST-LAND-CORE-48234 (0.4.22) · the review of #48234 (LAND-TRAIN-BATCH-ZERO), finding ②.
// S: trainFlowKpi pairs each train.take with the next train.serve-done carrying its car by a reverse scan (`nextDone`) — but a later
//    re-departure of the same PR did not consume that serve-done, so an earlier take outside the window (never completed) paired with
//    the re-departure's serve-done too and read as busy from the window start: the idle share collapsed.
// Q: on the review's ledger — take PR 7 90 min ago (no completion) · the same PR re-departs 5 min ago · its serve-done 4 min ago — over
//    a 1 h window, does the KPI count only the real 1-minute run (one take in the window · busy 1 min), and does an ordinary
//    take → done → take → done pair each run with its own done?
// REAL path: trainFlowKpi (src/land-graph/train/plan.ts · what `eln fed kpi` prints as «train idle»). Fakes: the train.jsonl rows.
// Literal expectations · no LLM · no shadow mode.
import { trainFlowKpi } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000;
const NOW = Date.parse('2026-12-20T06:00:00Z');
const at = (agoMin: number) => new Date(NOW - agoMin * MIN).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-48234-PROOF',
  title: '열차 흐름 KPI — 같은 PR 재출발이 serve-done 을 가져가면 창 밖 미완료 take 는 그 done 과 짝짓지 않는다(실제 1분 운행만 바쁨)',
  async run(ctx) {
    const since = NOW - 60 * MIN;
    // ① the review's ledger
    const review = trainFlowKpi([
      { at: at(90), event: 'train.take', prs: [7] },
      { at: at(5), event: 'train.take', prs: [7] },
      { at: at(4), event: 'train.serve-done', cars: [7] },
    ], since, NOW);
    const wantIdle = Math.round(((60 - 1) / 60) * 100) / 100;
    if (review.takes !== 1 || review.idleShare !== wantIdle)
      return simWorldFailure(JSON.stringify({ review, wantIdle }), 'only the real 1-minute run is busy (the stale take does not borrow its done)');
    // ② an ordinary repeat: take → done → take → done inside the window — each run pairs with its own done (2 + 3 min busy)
    const twice = trainFlowKpi([
      { at: at(50), event: 'train.take', prs: [8] },
      { at: at(48), event: 'train.serve-done', cars: [8] },
      { at: at(20), event: 'train.take', prs: [8] },
      { at: at(17), event: 'train.serve-done', cars: [8] },
    ], since, NOW);
    const wantTwice = Math.round(((60 - 5) / 60) * 100) / 100;
    if (twice.takes !== 2 || twice.idleShare !== wantTwice)
      return simWorldFailure(JSON.stringify({ twice, wantTwice }), 'each run of a re-departing PR pairs with its own serve-done');
    ctx.recorder.event('train-flow-kpi-pairing', { review, twice });
    return { ok: true };
  },
}];
