// POST-LAND-CORE-58518-REST-C1 — The real train tick holds missing PR counts without opening repair.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { foldStageTable, type StageReadings } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, writeTable } from '../../../kit/stage-capacity/live.js';
import { liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { liveSelfBreachTick, selfBreachLogPath, type SelfRow } from '../../../kit/elan-organ/self-breach-act.js';
import { liveOrderPinPorts, trainSelfLevers } from '../../../kit/elan-organ/self-levers-train.js';
import { simWorldScenarios as landedReviewScenarios } from '../supervisors/tc-mail-483281.js';
import type { SimWorldScenario } from '../types.js';

const at = new Date('2026-12-18T06:40:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-58518-REST-C1',
  title: 'The real train tick holds missing PR counts without opening repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'missing-pr-counts');
    const readings: StageReadings = {
      claimable: 1000, handsWorking: 1000, handsLive: 1000, idleWithWork: 0, submitsPerHour: 1000,
      pregateGreensPerHour: 1000, pregateRedsPerHour: 0, pregateWaiting: 0, pregateOldestMin: 0, pregateRoom: 1000,
      reviewRequestsPerHour: 1000, reviewResultsPerHour: 1000, reviewWaiting: 0, reviewOldestMin: 0,
      trainTakenPerHour: 1000, trainQueue: 100, landsPerHour: 4,
      flow: { pregate: { running: 0 }, judge: { throughput: 1000, queue: 0 }, 'rail-install': { throughput: 1000, queue: 0 } },
      // U1: prsEnded and prsLanded are deliberately absent, so the real door must not invent a count.
      window: { taken: 100, landed: 100, reviewResults: 100, reviewPassed: 100, pregateDone: 100, pregateGreen: 100, submits: 100, handsWorkingMean: 1000 },
      reviewers: [],
    };
    const table = foldStageTable(readings, 50, loadStageCapacity(undefined, undefined, root), at.getTime());
    writeTable(root, table);

    let repairs = 0;
    const repairPorts = {
      ...liveLandRepairPorts(root),
      ledger: () => [], train: () => [], repairRows: () => [], excluded: () => new Map(),
      wake: () => { repairs++; return []; },
    };
    const levers = trainSelfLevers(liveOrderPinPorts(root), repairPorts);
    const original = levers['land-repair-lane'];
    const observed = {
      ...levers,
      'land-repair-lane': {
        ...original,
        pull: (...args: Parameters<typeof original.pull>) => { repairs++; return original.pull(...args); },
      },
    };

    // C1/U1: the production shared tick door, not a helper that writes the expected answer.
    const tick = liveSelfBreachTick(root, 'train-manager', at, () => observed);
    const log = selfBreachLogPath(root, 'TRAIN-MANAGER');
    let rows: SelfRow[];
    try {
      rows = readFileSync(log, 'utf8').trim().split('\\n').filter(Boolean).map(x => JSON.parse(x) as SelfRow);
    } catch (error) {
      return { ok: false, reason: 'self-breach log unreadable', diff: String(error) };
    }
    const actual = {
      verdict: { state: table.verdict.state, front: table.verdict.front },
      repairs,
      failed: rows.filter(x => x.result === 'failed' && x.lever === 'land-repair-lane').length,
      tick,
    };
    ctx.recorder.event('post-land-rest-c1', actual);

    // C1: no missing-count input may open, fail, or execute the land repair lane.
    if (table.verdict.state !== 'held' || table.verdict.front !== null || repairs !== 0 || actual.failed !== 0 || tick.why !== null || (tick.result?.failed.length ?? -1) !== 0)
      return { ok: false, reason: 'missing counts must hold without repair', diff: JSON.stringify(actual) };
    // U1: the real door must preserve an unmeasured flow rather than turning absence into success.
    if (tick.result?.actor !== 'TRAIN-MANAGER' || tick.result.flow?.value !== null || tick.result.breached !== null)
      return { ok: false, reason: 'synthetic missing counts must remain unmeasured at the real door', diff: JSON.stringify(actual) };

    // E1: the already-landed piece still passes in an independent universe.
    const retained = landedReviewScenarios.find(s => s.id === 'TC-MAIL-483281');
    if (!retained) return { ok: false, reason: 'landed review scenario missing', diff: 'TC-MAIL-483281 not registered' };
    const retainedResult = await retained.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'retained-land-front') });
    if (retainedResult.ok !== true)
      return { ok: false, reason: 'already-delivered land-front behavior regressed', diff: JSON.stringify(retainedResult) };
    return { ok: true };
  },
}];
