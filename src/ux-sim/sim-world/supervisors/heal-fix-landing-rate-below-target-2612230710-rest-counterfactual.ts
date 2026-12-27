// HEAL-FIX-LANDING-RATE-BELOW-TARGET-2612230710-REST-COUNTERFACTUAL — Counterfactual: line stops without landing-rate fix and continues with fix
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { emptyTrainResult, runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { shardHealth } from '../../../land-graph/train/shard-health.js';
import { hostObservation } from '../../../kit/host-liveness/observations.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { replayUnreadHold } from './heal-fix-landing-rate-below-target-2612230710.js';

/** Counterfactual pre-fix unpark: batch-coupled resolve aborts all parked PRs when one PR is unreadable, stopping the line. */
async function replayBatchCoupledUnparkBeforeFix(policyText: string) {
  const policy = parseLandTrainPolicy(policyText);
  policy.train.maxCars = 2;
  policy.intake.workers = 1;
  let time = 0, first = true;
  let lines: QueueLine[] = [{ pr: 101, note: '' }, { pr: 102, note: '' }];
  const events: Record<string, unknown>[] = [], landed: number[] = [];
  const parked = new Set<number>();
  const car = (pr: number): Car => ({ pr, head: String(pr).padStart(40, 'a'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true });
  await serveQueue({
    now: () => time,
    ledger: e => {
      events.push({ ...e, time });
      if (e.event === 'train.parked' && typeof e.pr === 'number') parked.add(e.pr);
    },
    workers: () => 1,
    onStall: () => {},
    queue: {
      read: () => lines,
      take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); },
      requeue: back => { lines.push(...back); },
      settle: (prs, back, allowed) => { if (!allowed()) return false; lines = [...lines.filter(l => !prs.includes(l.pr)), ...back]; return true; },
    },
    // Before the fix, unpark resolved all parked PRs in one batch: if 101 was unreadable while parked with 102, the batch threw before 102 could unpark.
    resolve: async prs => {
      if (!first && (prs.includes(101) || (parked.has(101) && prs.includes(102)))) throw new Error('batch unpark failed: PR 101 unreadable');
      return { cars: prs.map(car), skipped: [] };
    },
    runTrain: async cars => {
      const r = emptyTrainResult();
      r.status = 'done';
      if (first) {
        first = false;
        r.sentBack.push(...cars.map(c => ({ pr: c.pr, why: 'temporary check hold', park: { head: c.head, backoff: true } })));
      } else {
        landed.push(...cars.map(c => c.pr));
        r.landed.push(...cars.map(c => ({ pr: c.pr, head: c.head, train: 1 })));
      }
      return r;
    },
    wait: async () => { time += 10_000; await new Promise<void>(r => setImmediate(r)); },
    stop: () => time >= 1_300_000,
  }, policy);
  return { events, landed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-LANDING-RATE-BELOW-TARGET-2612230710-REST-COUNTERFACTUAL',
    title: 'Counterfactual: line stops without landing-rate fix and continues with fix',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = Date.UTC(2026, 11, 23, 7, 10);
      const head = '2bb2f6c7200f2945bee41bb7658d12ad11fb3f95';
      const policyText = readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8');
      const policy = parseLandTrainPolicy(policyText);
      const car = (pr: number): Car => ({ pr, head: pr.toString(16).padStart(40, '0'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green', reviewCleared: true });

      // 1. Unpark isolation counterfactual: without per-PR unpark isolation the line stops (0 landed); with the fix PR 102 lands.
      const beforeUnpark = await replayBatchCoupledUnparkBeforeFix(policyText);
      if (beforeUnpark.landed.length !== 0) {
        return simWorldFailure(JSON.stringify(beforeUnpark.landed), 'before fix: batch-coupled unpark stops the line with 0 landed');
      }
      const afterUnpark = await replayUnreadHold('reject');
      if (JSON.stringify(afterUnpark.landed) !== '[102]') {
        return simWorldFailure(JSON.stringify(afterUnpark.landed), 'after fix: PR 102 lands despite unreadable PR 101');
      }
      if (!afterUnpark.events.some(e => e.event === 'train.unpark-error' && e.pr === 101)) {
        return simWorldFailure(JSON.stringify(afterUnpark.events), 'after fix: unreadable PR 101 error is recorded');
      }

      // 2. Train hold isolation counterfactual: without the 'held: ' isolation, a PR-specific stop parks all later cars; with the fix only 101 is parked.
      const trainRoot = join(root, 'train-counterfactual');
      mkdirSync(trainRoot, { recursive: true });
      const makeTrainPorts = (detail: string): TrainPorts => ({
        now: () => now,
        main: async () => head,
        build: async (_main, cars) => ({ commit: 'b'.repeat(40), merged: [...cars], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'green' }),
        land: async () => ({ landed: false, held: true, stopTrain: true, detail }),
        ledger: () => {},
      });
      const beforeTrain = await runLandTrain([car(101), car(102), car(103)], makeTrainPorts('PR-specific hold'), policy, { root: join(trainRoot, 'before') });
      const beforeParked = beforeTrain.sentBack.filter(s => !!s.park).map(s => s.pr);
      const beforeReleased = beforeTrain.sentBack.filter(s => !s.park).map(s => s.pr);
      if (JSON.stringify(beforeParked) !== '[101,102,103]' || beforeReleased.length !== 0) {
        return simWorldFailure(JSON.stringify({ beforeParked, beforeReleased }), 'before fix: unisolated hold parks entire train');
      }
      const afterTrain = await runLandTrain([car(101), car(102), car(103)], makeTrainPorts('held: PR-specific hold'), policy, { root: join(trainRoot, 'after') });
      const afterParked = afterTrain.sentBack.filter(s => !!s.park).map(s => s.pr);
      const afterReleased = afterTrain.sentBack.filter(s => !s.park).map(s => s.pr);
      if (JSON.stringify(afterParked) !== '[101]' || JSON.stringify(afterReleased) !== '[102,103]') {
        return simWorldFailure(JSON.stringify({ afterParked, afterReleased }), 'after fix: only failing PR 101 parked; 102 and 103 released');
      }

      // 3. Shard host quarantine counterfactual: without host quarantine, job-2 keeps hitting bad-host and fails unmeasured; with quarantine, job-2 succeeds on good-host.
      const hostRoot = join(root, 'shard-counterfactual');
      mkdirSync(hostRoot, { recursive: true });
      try {
        const hostPolicy = parseLandTrainPolicy(policyText);
        hostPolicy.check.shards = ['tsc'];
        const pool = async () => [{ host: 'bad-host', spot: false }, { host: 'good-host', spot: false }];

        const beforeCalls: string[] = [];
        const beforeCheck = createTrainCheck({
          now: () => now,
          ledger: () => {},
          check: async () => ({ verdict: 'unmeasured', detail: 'unexpected combined check' }),
          shards: {
            health: { blocked: () => new Set(), fail: () => {} },
            pool,
            run: async (_kind, host) => {
              beforeCalls.push(host.host);
              return host.host === 'bad-host'
                ? { verdict: 'unmeasured', infra: true, detail: 'ssh timeout' }
                : { verdict: 'green', detail: 'check passed' };
            },
          },
        }, hostPolicy);
        const beforeJob1 = await beforeCheck('before-1', head, [car(201)], false);
        const beforeJob2 = await beforeCheck('before-2', head, [car(202)], false);
        if (beforeJob1.verdict !== 'green' || beforeJob2.verdict !== 'green' || JSON.stringify(beforeCalls) !== '["bad-host","good-host","bad-host","good-host"]') {
          return simWorldFailure(JSON.stringify({ beforeJob1, beforeJob2, beforeCalls }), 'before fix: without quarantine bad-host is retried on every job');
        }

        const observations: ReturnType<typeof hostObservation>[] = [];
        const afterHealth = {
          blocked: () => new Set([...shardHealth(observations, now, { after: 1, windowMin: 1 })].filter(([, state]) => state.until).map(([host]) => host)),
          fail: (host: string, shard: string, detail: string) => {
            observations.push(hostObservation({ host, at: new Date(now).toISOString(), signal: 'train-shard', source: 'train:quarantine', ok: false, detail: `${shard}: ${detail}` }));
            writeJsonAtomic(join(hostRoot, 'host-observations.json'), observations);
          },
        };
        const afterCalls: string[] = [];
        const afterCheck = createTrainCheck({
          now: () => now,
          ledger: () => {},
          check: async () => ({ verdict: 'unmeasured', detail: 'unexpected combined check' }),
          shards: {
            health: afterHealth,
            pool,
            run: async (_kind, host) => {
              afterCalls.push(host.host);
              return host.host === 'bad-host'
                ? { verdict: 'unmeasured', infra: true, detail: 'ssh timeout' }
                : { verdict: 'green', detail: 'check passed' };
            },
          },
        }, hostPolicy);
        const afterJob1 = await afterCheck('after-1', head, [car(201)], false);
        const afterJob2 = await afterCheck('after-2', head, [car(202)], false);
        if (afterJob1.verdict !== 'green' || afterJob2.verdict !== 'green' || JSON.stringify(afterCalls) !== '["bad-host","good-host","good-host"]') {
          return simWorldFailure(JSON.stringify({ afterJob1, afterJob2, afterCalls }), 'after fix: bad-host quarantined and job-2 skips straight to good-host');
        }
      } finally {
        rmSync(hostRoot, { recursive: true, force: true });
      }

      ctx.recorder.event('landing-rate-counterfactual', {
        beforeUnparkLanded: beforeUnpark.landed,
        afterUnparkLanded: afterUnpark.landed,
        beforeTrainParked: beforeParked,
        afterTrainParked: afterParked,
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0 });
      return { ok: true };
    },
  },
];
