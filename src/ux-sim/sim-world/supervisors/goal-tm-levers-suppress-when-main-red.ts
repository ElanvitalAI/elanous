// Exercise the production fold → persisted table → flow reader → self-breach door.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { foldStageTable, type StageReadings } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, stageFlowRead, writeTable } from '../../../kit/stage-capacity/live.js';
import { loadSelfBreachPolicy, selfBreachLogPath, selfBreachTick, type SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario } from '../types.js';

const at = new Date('2026-12-18T06:40:00Z');
const readings: StageReadings = {
  claimable: 1000, handsWorking: 1000, handsLive: 1000, idleWithWork: 0, submitsPerHour: 1000,
  pregateGreensPerHour: 1000, pregateRedsPerHour: 0, pregateWaiting: 0, pregateOldestMin: 0, pregateRoom: 1000,
  reviewRequestsPerHour: 1000, reviewResultsPerHour: 1000, reviewWaiting: 0, reviewOldestMin: 0,
  trainTakenPerHour: 1000, trainQueue: 100, landsPerHour: 4,
  flow: { pregate: { running: 0 }, judge: { throughput: 1000, queue: 0 }, 'rail-install': { throughput: 1000, queue: 0 } },
  window: { taken: 100, landed: 100, reviewResults: 100, reviewPassed: 100, pregateDone: 100, pregateGreen: 100, submits: 100, handsWorkingMean: 1000 }, reviewers: [],
};
export function trainFlow(root: string, trainTakenPerHour = 1000, changes: Partial<StageReadings> = {}, when = at) {
  const table = foldStageTable({ ...readings, trainTakenPerHour, ...changes }, 30, loadStageCapacity(undefined, undefined, root), when.getTime());
  writeTable(root, table);
  return { table, flow: stageFlowRead(root, 'TRAIN-MANAGER', 'train_throughput', when) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TM-LEVERS-SUPPRESS-WHEN-MAIN-RED-PROOF', title: 'land front selects only the repair lane',
  async run(ctx) {
    // Another actor whose reading carries a land mark names none of the train's levers. A measured breach pulls its own lever;
    // a reading without a value pulls nothing.
    const own = 'landed-review-core-request', ownCalls: string[] = [];
    for (const [name, flow, pulls] of [
      ['held-land', { kpi: 'greens_per_hour', dir: 'at_least', value: null, target: 30, held: 'upstream:land' }, 0],
      ['front-land', { kpi: 'greens_per_hour', dir: 'at_least', value: 1, target: 30, front: 'land' }, 1],
    ] as const) {
      ownCalls.length = 0;
      const other = selfBreachTick({ stateRoot: join(ctx.universeRoot, name), actor: 'JUDGE-BUTLER', now: at, flow,
        levers: { [own]: { pull: () => { ownCalls.push(own); return { ok: true, why: 'applied' }; } } }, authority: () => ({ owner: 'JUDGE-BUTLER', perHourMax: 1, undo: null }) });
      ctx.recorder.event('tm-levers.other-actor', { name, pulled: other.pulled, skipped: other.skipped });
      if (ownCalls.length !== pulls || other.skipped.some(s => s.lever.startsWith('land-') || s.why.includes('main is the front red')))
        return { ok: false, diff: `another actor was treated as the train (${name}): ${JSON.stringify({ pulled: other.pulled, skipped: other.skipped })}` };
    }
    const root = join(ctx.universeRoot, 'main-red');
    const { table, flow } = trainFlow(root);
    const calls: string[] = [];
    const lever = (name: string): SelfLever => ({ pull: () => { calls.push(name); return { ok: true, why: 'applied' }; } });
    // The shipped table plus one lever added later: while main is red only the repair lane is pulled, whatever else the table lists.
    const shipped = loadSelfBreachPolicy(), train = shipped.actors['TRAIN-MANAGER']!, added = 'land-added-later';
    const policy = { ...shipped, actors: { ...shipped.actors, 'TRAIN-MANAGER': { ...train, levers: [{ ...train.levers[0]!, lever: added }, ...train.levers] } } };
    const result = selfBreachTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: at, flow, policy, levers: {
      [added]: lever(added), 'land-order-pin': lever('land-order-pin'), 'land-repair-lane': lever('land-repair-lane'), 'land-stack-rebind': lever('land-stack-rebind'),
    } });
    const rows = readFileSync(selfBreachLogPath(root, 'TRAIN-MANAGER'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { result: string; lever?: string });
    ctx.recorder.event('tm-levers.main-red', { verdict: table.verdict, flow, result, rows });
    const skipped = result.skipped.map(s => s.lever);
    if (table.verdict.front !== 'land' || calls.join() !== 'land-repair-lane' || result.pulled[0]?.lever !== 'land-repair-lane' ||
        !skipped.includes('land-order-pin') || !skipped.includes('land-stack-rebind') || !skipped.includes(added) ||
        !rows.some(r => r.result === 'pulled' && r.lever === 'land-repair-lane') || rows.some(r => r.result === 'pulled' && r.lever !== 'land-repair-lane'))
      return { ok: false, diff: `front=${table.verdict.front} calls=${calls.join()} skipped=${skipped.join()} rows=${JSON.stringify(rows)}` };
    const ordinaryRoot = join(ctx.universeRoot, 'ordinary');
    const ordinary = trainFlow(ordinaryRoot, 4);
    const normal = selfBreachTick({ stateRoot: ordinaryRoot, actor: 'TRAIN-MANAGER', now: at, flow: ordinary.flow, levers: { 'land-order-pin': lever('normal-pin') } });
    if (ordinary.table.verdict.front === 'land' || normal.pulled[0]?.lever !== 'land-order-pin') return { ok: false, diff: 'ordinary breach did not pull order pin' };
    const heldRoot = join(ctx.universeRoot, 'held');
    const held = trainFlow(heldRoot, 4, { handsWorking: 1, trainQueue: 0 });
    const paused = selfBreachTick({ stateRoot: heldRoot, actor: 'TRAIN-MANAGER', now: at, flow: held.flow, levers: { 'land-order-pin': lever('held-pin') } });
    if (held.table.verdict.front !== 'hands' || held.flow?.value !== null || paused.pulled.length) return { ok: false, diff: `upstream hold failed: ${JSON.stringify(held.flow)}` };
    return { ok: true };
  },
}];
