// Synthetic queue demand enters through the live train service; all state stays in the sim universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { liveStageSlotsPolicy, readStageSignals, recordStageSignal, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { landSignalOf, stageSlotsTick, type StageSlotsSnapshotLand } from '../../../kit/stage-slots/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-STAGE-QUEUE-SIGNAL-PROOF',
  title: 'Train queue demand reaches land slots without a spurious empty-queue raise',
  async run(ctx) {
    const root = ctx.universeRoot;
    const queueFile = join(root, 'land-graph/train/hq-lane.queue');
    mkdirSync(join(root, 'land-graph/train'), { recursive: true });
    const path = stageSignalsPath(root);
    const policy = liveStageSlotsPolicy();
    const trainPolicy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const hosts = Array.from({ length: 20 }, (_, i) => ({ host: `host-${String(i).padStart(2, '0')}`, ok: true, why: 'synthetic', capacity: 4, active: 0, ncpu: 16, load1: 0 }));
    const paths = { stateRoot: root, seatState: root, repo: root, tools: root, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lk'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'), greenDir: join(root, 'no-receipts') };
    writeFileSync(queueFile, Array.from({ length: 12 }, (_, i) => `${i + 1}|queued`).join('\n') + '\n1|pregate waiting\n');
    let now = Date.parse('2026-12-21T02:00:00Z');
    const base = stageSlotsTick({ now, policy, signalRows: [], prev: null, hosts, ghShareLeft: 1 }).snapshot.stages.land as StageSlotsSnapshotLand | undefined;
    if (!base || base.cap !== 4 || base.lane.open.length !== 1 || !base.lane.closed.some(h => h.host === 'host-01' && h.why === 'not needed for the slot count')) return simWorldFailure(JSON.stringify(base), 'expected cap 4 with host-01 closed');
    // The same PR is waiting in the consumer as well as in the train queue.
    const decision = { pr: 1, action: 'wait', why: 'slots 4 full' };
    const consumer = landSignalOf({ landed: [], decisions: [decision] }, [], 4, new Date(now), new Date(now));
    if (consumer.waiting !== 1 || !recordStageSignal(consumer, { path })) return simWorldFailure(JSON.stringify(consumer), 'consumer signal was not recorded');
    const errors: unknown[] = [];
    let phase = 0;
    let first: StageSlotsSnapshotLand | undefined;
    let failure: ReturnType<typeof simWorldFailure> | undefined;
    await serveLandTrain(trainPolicy, paths, {
      queue: fileQueueStore(queueFile),
      resolve: async () => ({ cars: [], skipped: [] }),
      runTrain: async () => { throw new Error('unexpected train'); },
      ledger: row => { if (String(row.event).includes('error')) errors.push(row); },
      stop: () => phase === 2, now: () => now,
      compositionHold: () => ({ reason: 'synthetic hold' }),
    }, { wait: async () => {
      const tick = stageSlotsTick({ now, policy, signalRows: readStageSignals(path), prev: null, hosts, ghShareLeft: 1 });
      const land = tick.snapshot.stages.land as StageSlotsSnapshotLand | undefined;
      if (phase === 0) {
        first = land;
        ctx.recorder.event('land.train.demand', { phase: 'waiting', stage: first });
        if (!first || first.queueDepth !== 12) failure = simWorldFailure(`queueDepth: ${first?.queueDepth}`, 'expected train queueDepth 12');
        else if (first.cap !== 6 || first.prev !== 4 || !first.lane.open.some(h => h.host === 'host-01')) failure = simWorldFailure(JSON.stringify(first), 'expected cap 6 and host-01 reopened');
        now += 7 * 60_000;
      } else if (phase === 1) {
        ctx.recorder.event('land.train.oldest-wait', { line: tick.snapshot.line });
        if (!tick.snapshot.line.includes('열차 최장 대기 7분')) failure = simWorldFailure(tick.snapshot.line, 'expected oldest train wait in the land line');
        writeFileSync(queueFile, ''); now += 60_000;
      }
      phase++;
    } }, {
      listPrs: async () => [],
      prNow: async () => { throw new Error('unexpected PR lookup'); },
      heads: () => { throw new Error('unexpected head lookup'); },
      head: () => { throw new Error('unexpected head lookup'); },
      view: () => { throw new Error('unexpected PR view'); },
    }, { NODE_ENV: 'test', LAND_TRAIN_QUEUE: queueFile });
    if (failure) return failure;
    const emptyTick = stageSlotsTick({ now, policy, signalRows: readStageSignals(path), prev: { stages: { land: first } }, hosts, ghShareLeft: 1 });
    const second = emptyTick.snapshot.stages.land as StageSlotsSnapshotLand | undefined;
    ctx.recorder.event('land.train.demand', { phase: 'empty', stage: second });
    if (!second || second.queueDepth !== 0 || second.cap !== 6 || second.delta !== 0) return simWorldFailure(`empty: ${JSON.stringify(second)}`, 'expected empty queueDepth 0 and cap 6 without a raise');
    if (emptyTick.snapshot.line.includes('열차 최장 대기')) return simWorldFailure(emptyTick.snapshot.line, 'empty queue must not show a stale oldest wait');
    if (errors.length) return simWorldFailure(JSON.stringify(errors), 'train demand error');
    return { ok: true };
  },
}];
