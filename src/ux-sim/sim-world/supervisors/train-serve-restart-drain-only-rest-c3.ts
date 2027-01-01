import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult, runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, lastTimedParks, serveQueue } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-REST-C3',
  title: 'Parked train car age and reason metrics',
  async run(ctx) {
    const path = join(ctx.universeRoot, `park-${ctx.engine}-${ctx.seed}.queue`);
    writeFileSync(path, '101|synthetic\n');
    const queue = fileQueueStore(path);
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    policy.intake = { ...policy.intake, workers: 1, idleSec: 1, holdBackoffSec: 300 };
    let clock = 100000; let runs = 0;
    const rows: Record<string, unknown>[] = [];
    const head = 'a'.repeat(40);
    await serveQueue({ queue, now: () => clock, wait: async () => { clock += 1000; },
      resolve: async prs => ({ cars: prs.map(pr => ({ pr, head, files: ['src/synthetic.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
      runTrain: async () => { runs++; return { ...emptyTrainResult(), status: 'done', sentBack: [{ pr: 101, why: 'synthetic hold', park: { head, backoff: true } }] }; },
      ledger: row => rows.push(row), stop: () => clock >= 161000,
    }, policy);
    const metric = rows.find(row => row.event === 'train.park-kpi' && JSON.stringify(row.cars) === JSON.stringify([{ pr: 101, why: 'synthetic hold', ageSec: 60 }]));
    if (!metric) return simWorldFailure('missing parked KPI', JSON.stringify(rows.filter(row => row.event === 'train.park-kpi')));
    if (runs !== 1 || queue.read().length !== 1) return simWorldFailure('backoff did not retain parked car', JSON.stringify({ runs, queue: queue.read() }));
    ctx.recorder.event('park-kpi', metric);

    // A renewal for another head must not inherit the old head's parked age.
    const staleLedger = [
      { event: 'train.parked', pr: 102, head: 'old', why: 'hold: synthetic hold', at: '2026-01-01T00:00:00Z', until: '2026-01-01T00:05:00Z' },
      { event: 'train.park-renew', pr: 102, head: 'new', why: 'hold: synthetic hold', until: '2026-01-01T00:06:00Z' },
    ].map(row => JSON.stringify(row)).join('\n');
    const renewed = lastTimedParks(staleLedger).get(102);
    if (!renewed || renewed.head !== 'new' || renewed.at !== undefined) return simWorldFailure('park age leaked across heads', JSON.stringify(renewed));

    // An actual train check fails at the outside boundary, then succeeds after the worker restarts.
    const defectPath = join(ctx.universeRoot, `defect-${ctx.engine}-${ctx.seed}.queue`);
    const ledgerPath = join(ctx.universeRoot, `defect-${ctx.engine}-${ctx.seed}.jsonl`);
    writeFileSync(defectPath, '201|synthetic\n'); writeFileSync(ledgerPath, '');
    const defectQueue = fileQueueStore(defectPath);
    policy.train.maxCars = 1; policy.intake.holdBackoffSec = 120; policy.check.unmeasuredLands = false;
    let time = 200000, repaired = false; const defectRows: Record<string, unknown>[] = [], landed: number[] = [];
    const record = (row: Record<string, unknown>) => { defectRows.push({ ...row, time }); appendFileSync(ledgerPath, JSON.stringify({ ...row, at: new Date(time).toISOString() }) + '\n'); };
    const ports: TrainPorts = {
      now: () => time, ledger: record, main: async () => 'main',
      build: async (_main, cars) => ({ commit: 'b'.repeat(40), merged: [...cars], conflicts: [] }),
      check: async () => repaired ? { verdict: 'green', detail: 'passed' } : { verdict: 'unmeasured', infra: true, detail: 'train host unavailable' },
      land: async car => { landed.push(car.pr); return { landed: true, detail: 'merged' }; },
    };
    const common = {
      queue: defectQueue, now: () => time, ledger: record,
      recentTimedParks: () => lastTimedParks(readFileSync(ledgerPath, 'utf8')),
      resolve: async (prs: readonly number[]) => ({ cars: prs.map(pr => ({ pr, head, files: ['src/defect.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true })), skipped: [] }),
      runTrain: (cars: Parameters<typeof runLandTrain>[0], hooks: Parameters<typeof runLandTrain>[3]) => runLandTrain(cars, ports, policy, { ...hooks, root: ctx.universeRoot }),
      wait: async () => { time += 1000; await new Promise<void>(r => setImmediate(r)); },
    };
    await serveQueue({ ...common, stop: () => defectRows.some(r => r.event === 'train.parked') || time > 260000 }, policy);
    const park = defectRows.find(r => r.event === 'train.parked' && r.pr === 201);
    if (!park || park.why !== 'hold: Infrastructure retry exhausted: train host unavailable') return simWorldFailure('real train defect did not park', JSON.stringify(defectRows));
    const parkedAt = Number(park.time); time = parkedAt + 5000; repaired = true;
    await serveQueue({ ...common, stop: () => landed.length > 0 || time > parkedAt + 130000 }, policy);
    const restoredMetric = defectRows.find(r => r.event === 'train.park-kpi' && JSON.stringify(r.cars) === JSON.stringify([{ pr: 201, why: 'Infrastructure retry exhausted: train host unavailable', ageSec: 5 }]));
    if (!restoredMetric) return simWorldFailure('restart lost parked age', JSON.stringify(defectRows.filter(r => r.event === 'train.park-kpi')));
    const wake = defectRows.find(r => r.event === 'train.unpark' && r.pr === 201);
    if (!wake || Number(wake.time) < parkedAt + 120000 || JSON.stringify(landed) !== '[201]' || defectQueue.read().length !== 0) return simWorldFailure('train defect did not automatically unpark and land once', JSON.stringify({ wake, landed, queue: defectQueue.read(), defectRows }));
    if (!metric || !restoredMetric || !wake || JSON.stringify(landed) !== '[201]') return simWorldFailure('park KPI and automatic defect unpark were not both observed');
    ctx.recorder.event('train-defect-restart', { park, restoredMetric, wake, landed });

    const drainPath = join(ctx.universeRoot, `drain-${ctx.engine}-${ctx.seed}.queue`);
    writeFileSync(drainPath, '301|synthetic\n');
    const drainQueue = fileQueueStore(drainPath), drainRows: Record<string, unknown>[] = [];
    let draining = false, restarted = false, releaseCount = 0, updates = 0, started = false, finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const drain = serveQueue({
      queue: drainQueue, ledger: row => drainRows.push(row), wait: ms => Bun.sleep(ms),
      resolve: async prs => ({ cars: prs.map(pr => ({ pr, head, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' })), skipped: [] }),
      runTrain: async () => { started = true; await pending; return { ...emptyTrainResult(), status: 'done', landed: [{ pr: 301, head, train: 1 }] }; },
      handoff: { reserve: () => ({ files: [], prs: [] }), release: async () => { releaseCount++; return true; }, update: () => { updates++; }, intake: () => {}, composed: () => {}, wake: new Promise<void>(() => {}) },
      upgrade: { pending: () => draining ? { from: 'old', to: 'new' } : null, restart: () => { restarted = true; } },
    }, { ...policy, intake: { ...policy.intake, workers: 1, idleSec: 0.01 } });
    for (let i = 0; i < 300 && !started; i++) await Bun.sleep(5);
    drainQueue.requeue([{ pr: 302, note: 'arrived while draining' }]); draining = true;
    for (let i = 0; i < 300 && !updates; i++) await Bun.sleep(5);
    const takesBeforeFinish = drainRows.filter(r => r.event === 'train.take').length;
    const prematureRestart = restarted;
    finish();
    const left = await Promise.race([drain.then(() => true), Bun.sleep(3000).then(() => false)]);
    if (!started || !updates || !left || prematureRestart || !restarted || releaseCount !== 1 || takesBeforeFinish !== 1 || JSON.stringify(drainQueue.read().map(r => r.pr)) !== '[302]') return simWorldFailure('drain boarded or lost a waiting car', JSON.stringify({ started, updates, left, prematureRestart, restarted, releaseCount, takesBeforeFinish, queue: drainQueue.read(), drainRows }));
    ctx.recorder.event('drain-only', { takesBeforeFinish, releaseCount, remaining: drainQueue.read() });
    return { ok: true };
  },
}];
