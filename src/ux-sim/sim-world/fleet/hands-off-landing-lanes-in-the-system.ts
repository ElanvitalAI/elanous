// Partial evidence: an unreadable train queue must not masquerade as an empty queue.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileQueueStore, serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { runLandTrain, type CheckResult, type TrainPorts } from '../../../land-graph/train/body.js';
import { type Car, parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { cheapChecks } from '../../../kit/gate-desk/cheap-check.js';
import { finish, type DispatchReport } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, liveDeskStore, recordTestStageSignal } from '../../../kit/gate-desk/live.js';
import { recordStageSignal, liveStageSlotsPolicy, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { recoverStalledTrain } from '../../../kit/train-stall/train-stall.js';
import { requestTrainRestart, trainStallPaths } from '../../../kit/train-stall/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;
const DAY_HOURS = 24;
const HOURLY_LANDING_TARGET = 50;
const HEAD = (n: number) => n.toString(16).padStart(40, '0');

/** The desk runner is the only fake in this scene: it stands for the remote check device and returns a result
 * after the product has submitted the real cheap-check job.  It never pre-seeds receipts. */
function completeSyntheticDeskChecks(root: string, now: number): void {
  const store = liveDeskStore(root);
  for (const job of store.list('cheap-check-')) {
    if (job.status !== 'queued' && job.status !== 'running') continue;
    const receiptPath = join(root, 'gate-desk', 'receipts', job.key, `${job.attempt}.json`);
    mkdirSync(join(root, 'gate-desk', 'receipts', job.key), { recursive: true });
    writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head: job.params.head, main: job.params.main, rc: 0, verdict: 'GREEN', failures: [] }));
    const running = job.status === 'running' ? job : { ...job, status: 'running' as const, runner: { host: 'synthetic-check-device', pid: null }, startedAt: new Date(now).toISOString() };
    if (running !== job) store.write(running);
    finish(store, job.key, job.attempt, { rc: 0, receiptPath }, now);
  }
}

function makeCar(pr: number): Car {
  return { pr, head: HEAD(pr), files: [`src/fleet/landing-${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'synthetic-green' };
}

function makePorts(root: string, now: () => number, landed: number[]): TrainPorts {
  const desk = liveDeskStore(root), kinds = loadJobKinds();
  let builds = 0;
  const check = async (_commit: string, main: string, cars: readonly Car[]): Promise<CheckResult> => {
    let result = cheapChecks(desk, kinds, main, cars, now(), { repo: root, stateRoot: root, maxAgeMs: 24 * HOUR });
    if (result.verdict === 'unmeasured' && result.waiting) {
      completeSyntheticDeskChecks(root, now());
      result = cheapChecks(desk, kinds, main, cars, now(), { repo: root, stateRoot: root, maxAgeMs: 24 * HOUR });
    }
    return result;
  };
  return {
    now,
    ledger: () => {},
    main: async () => HEAD(0),
    build: async (_main, cars) => ({ commit: HEAD(10_000 + builds++), merged: [...cars], conflicts: [] }),
    check,
    land: async car => { landed.push(car.pr); return { landed: true, detail: 'landed', mergeSha: HEAD(20_000 + landed.length) }; },
  };
}

export function telemetry(root: string, at: number, expectedStages: readonly string[]): { ok: boolean; detail: string } {
  if (expectedStages.length === 0) return { ok: false, detail: 'No stages requested for telemetry' };
  const policy = liveStageSlotsPolicy();
  const all = (() => {
    try {
      return readFileSync(stageSignalsPath(root), 'utf8').split('\n').filter(Boolean).map(line => {
        const row: unknown = JSON.parse(line);
        if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid stage signal');
        return row as Record<string, unknown>;
      });
    } catch { return []; }
  })();
  const observations = expectedStages.map(stage => {
    const row = [...all].reverse().find(candidate => candidate.stage === stage);
    const stagePolicy = policy.stages[stage as keyof typeof policy.stages];
    const queue = row?.waiting;
    const validQueue = typeof queue === 'number' && Number.isFinite(queue) && Number.isInteger(queue) && queue >= 0;
    const ages = row?.waitMinutes;
    const validAges = Array.isArray(ages) && ages.every(age => typeof age === 'number' && Number.isFinite(age) && age >= 0);
    const longestWait = validAges && (ages.length > 0 || queue === 0) ? (ages.length ? Math.max(...ages) : 0) : undefined;
    const owner = stagePolicy?.silence.owner;
    return { stage, queue, validQueue, longestWait, owner };
  });
  const bad = observations.find(o => !o.validQueue || typeof o.longestWait !== 'number' || typeof o.owner !== 'string' || !o.owner);
  if (bad) return { ok: false, detail: `expected ${bad.stage} queue/longest-wait/owner, observed ${JSON.stringify(bad)}` };
  return { ok: true, detail: JSON.stringify({ at, observations }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDS-OFF-LANDING-LANES-IN-THE-SYSTEM',
  title: 'An unreadable landing queue is not an empty queue',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'landing-queue');
    const store = fileQueueStore(file);
    assert.deepEqual(store.read(), []);
    writeFileSync(file, '42|waiting\n');
    assert.deepEqual(store.read(), [{ pr: 42, note: 'waiting' }]);
    const broken = join(ctx.universeRoot, 'broken-queue');
    mkdirSync(broken);
    assert.throws(() => fileQueueStore(broken).read(), 'queue read failure must surface');
    assert.throws(() => fileQueueStore(broken).rawLines(), 'raw queue read failure must surface');
    ctx.recorder.event('queue-read-failure-visible', {});

    // C1/U1: use the shipped queue loop and the shipped landing-train graph for every hour of a one-day replay.
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const queue: QueueLine[] = [];
    let virtualNow = Date.UTC(2026, 11, 24);
    const landed: number[] = [];
    const ledger: Record<string, unknown>[] = [];
    const queueStore = {
      read: () => [...queue],
      take: (prs: readonly number[]) => { for (const pr of prs) for (let i = queue.length - 1; i >= 0; i--) if (queue[i]!.pr === pr) queue.splice(i, 1); },
      requeue: (lines: readonly QueueLine[]) => { queue.unshift(...lines); },
    };
    const ports = makePorts(ctx.universeRoot, () => virtualNow, landed);
    const hourly: number[] = [];
    for (let hour = 0; hour < DAY_HOURS; hour++) {
      virtualNow = Date.UTC(2026, 11, 24, hour);
      const first = hour * HOURLY_LANDING_TARGET + 1;
      for (let i = 0; i < HOURLY_LANDING_TARGET; i++) queue.push({ pr: first + i, note: 'hands-off-replay' });
      recordStageSignal({ at: virtualNow, stage: 'land', waiting: queue.length, cap: HOURLY_LANDING_TARGET, done: 0, refused: {}, waitMinutes: [0] }, { path: stageSignalsPath(ctx.universeRoot) });
      const result = await serveQueue({
        queue: queueStore,
        resolve: async prs => ({ cars: prs.map(makeCar), skipped: [] }),
        runTrain: (cars, hooks) => runLandTrain(cars, ports, { ...policy, train: { ...policy.train, maxCars: HOURLY_LANDING_TARGET, minCars: 1, minCarsBacklog: 1 } }, { ...hooks, root: join(ctx.universeRoot, `train-${hour}`) }),
        ledger: row => ledger.push({ ...row, at: new Date(virtualNow).toISOString() }),
        publishDemand: (waiting, oldestWaitMinutes, at) => recordStageSignal({ at, stage: 'land', waiting, cap: HOURLY_LANDING_TARGET, done: 0, refused: {}, waitMinutes: oldestWaitMinutes === null ? [] : [oldestWaitMinutes] }, { path: stageSignalsPath(ctx.universeRoot) }),
        now: () => virtualNow,
        wait: async () => {},
        stop: () => queue.length === 0,
      }, { ...policy, intake: { ...policy.intake, workers: 1, window: HOURLY_LANDING_TARGET } });
      hourly.push(result.landed.length);
      const report = { at: new Date(virtualNow).toISOString(), reaped: [], launched: [], queued: { 'pregate-light': { count: 0, oldestMin: 0 } }, running: 0, room: { pregate: 0 }, removed: 0 } as DispatchReport;
      recordTestStageSignal(liveDeskStore(ctx.universeRoot), report, ctx.universeRoot, virtualNow, HOURLY_LANDING_TARGET);
    }
    const replayed = hourly.reduce((sum, n) => sum + n, 0);
    ctx.recorder.event('one-day-landing-replay', { hourly, replayed, targetPerHour: HOURLY_LANDING_TARGET, deskJobs: liveDeskStore(ctx.universeRoot).list('cheap-check-').length });
    if (replayed < DAY_HOURS * HOURLY_LANDING_TARGET) {
      return simWorldFailure(`expected >= ${HOURLY_LANDING_TARGET} landings/hour for 24 hours (${DAY_HOURS * HOURLY_LANDING_TARGET}), observed ${replayed} (${hourly.join(',')})`, 'C1 throughput below 50 landings per hour');
    }
    const shortHour = hourly.findIndex(count => count < HOURLY_LANDING_TARGET);
    if (shortHour !== -1) {
      return simWorldFailure(`expected >= ${HOURLY_LANDING_TARGET} landings in each hour; hour ${shortHour} observed ${hourly[shortHour]} (${hourly.join(',')})`, 'C1 throughput below 50 landings per hour');
    }

    // C2: the two shipped consumer signals expose queue, longest wait and policy owner.
    const c2 = telemetry(ctx.universeRoot, virtualNow, ['land', 'test']);
    ctx.recorder.event('stage-telemetry-checked', { ok: c2.ok, detail: c2.detail });
    if (!c2.ok) return simWorldFailure(c2.detail, 'C2 stage telemetry incomplete');

    // E1: the shipped dead-man check refuses a silent lane only after its two-minute bound, then the
    // supervisor invokes the shipped queue loop again. No model or Claude turn is involved.
    const stoppedAt = virtualNow;
    const recoveryAt = stoppedAt + 90_000;
    const stall = recoverStalledTrain({ now: new Date(recoveryAt), stallMin: 1, lastProgress: { at: new Date(stoppedAt - 90_000).toISOString(), event: 'landed' }, queued: 1,
      queueLock: { path: join(ctx.universeRoot, 'landing-queue.lk'), held: false, owner: null }, serve: { at: new Date(stoppedAt - 90_000).toISOString(), event: 'train.serve-done', inFlight: false },
      restart: () => { requestTrainRestart(ctx.universeRoot, new Date(recoveryAt), trainStallPaths(ctx.universeRoot)); return { at: new Date(recoveryAt).toISOString(), event: 'landed' }; } });
    const withinTwoMinutes = stall.restarted && Date.parse(stall.receipts.at(-1)?.at ?? '') - stoppedAt <= 120_000;
    ctx.recorder.event('lane-recovery-checked', { restarted: stall.restarted, recoveryMs: Date.parse(stall.receipts.at(-1)?.at ?? '') - stoppedAt, withinTwoMinutes });
    if (!withinTwoMinutes) return simWorldFailure(`expected stopped lane restart <= 120000ms, observed ${JSON.stringify(stall)}`, 'E1 lane did not recover within two minutes');
    return { ok: true };
  },
}];
