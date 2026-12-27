import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, trainAsidesPath, type QueueLine } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-TRAIN-WAKES-NOBODY-2612251848-REST-REMAINING',
  title: 'The rest of the train line continues when nobody wakes',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    policy.train.maxCars = 1;
    policy.intake.workers = 1;
    const cars: Car[] = [57213, 57214].map(pr => ({
      pr,
      head: String(pr).padStart(40, 'a'),
      files: [`src/${pr}.ts`],
      changedLines: 1,
      priorRefusals: 0,
      receipt: 'GREEN',
      reviewCleared: true,
    }));
    let lines: QueueLine[] = cars.map(car => ({ pr: car.pr, note: '' }));
    let time = Date.parse('2026-12-25T18:48:00.000Z');
    const start = time;
    const events: Record<string, unknown>[] = [];
    const landed: number[] = [];
    const landTimes = new Map<number, number>();
    const snapshots: { at: string; called: string | null; waiting: readonly { pr: number; since: string }[] }[] = [];
    let waits = 0;
    const path = trainAsidesPath(ctx.universeRoot);
    mkdirSync(dirname(path), { recursive: true });
    const ports: TrainPorts = {
      now: () => time,
      ledger: event => events.push({ ...event, time }),
      main: async () => 'main',
      build: async (_main, selected) => ({ commit: 'cc6df464056137dcfd2eaec3dd10bc1576bc1fd2', merged: [...selected], conflicts: [] }),
      check: async (_commit, _main, selected) => selected[0]?.pr === 57213
        ? { verdict: 'unmeasured', detail: 'check for PR 57213 queued', waiting: { 57213: 'check-57213' } }
        : { verdict: 'green', detail: 'passed' },
      land: async car => {
        landed.push(car.pr);
        landTimes.set(car.pr, time);
        return { landed: true, detail: 'merged' };
      },
    };

    await serveQueue({
      now: () => time,
      ledger: ports.ledger,
      workers: () => 1,
      queue: {
        read: () => lines,
        take: prs => { lines = lines.filter(line => !prs.includes(line.pr)); },
        requeue: back => { lines.push(...back); },
      },
      resolve: async prs => ({ cars: cars.filter(car => prs.includes(car.pr)), skipped: [] }),
      runTrain: (selected, hooks) => runLandTrain(selected, ports, policy, { ...hooks, root: ctx.universeRoot }),
      cheapPending: () => true,
      asides: state => {
        snapshots.push(state);
        writeFileSync(path, JSON.stringify(state));
      },
      wait: async () => {
        if (landed.includes(57214) || ++waits >= 1000) time += 1_860_000;
        await new Promise<void>(resolve => setImmediate(resolve));
      },
      stop: () => time >= start + 3_720_000,
    }, policy);

    const failed = events.filter(event => event.event === 'train.check' && event.verdict === 'unmeasured' && JSON.stringify(event.cars) === '[57213]');
    const wakes = events.filter(event => event.event === 'train.unpark' && event.pr === 57213 && event.why === 'cheap-check wait expired');
    const park = events.find(event => event.event === 'train.parked' && event.pr === 57213) as { time?: number; until?: string } | undefined;
    const evidence = { landed, landTimes: [...landTimes], failed, wakes, park, snapshots };
    ctx.recorder.event('train.wakes-nobody.rest-remaining', evidence);

    const failures: string[] = [];
    // C1: the held train wakes by itself and the rest of the line lands during the hold.
    if (!park || !landed.includes(57214) || landed.includes(57213) || !landTimes.has(57214) || landTimes.get(57214)! < Number(park.time) || landTimes.get(57214)! >= Date.parse(String(park.until)) || !wakes.some(event => Number(event.time) - start >= 1_800_000)) {
      failures.push(`C1 rest of line: expected PR 57214 to land during the PR 57213 hold without manual unblock, observed ${JSON.stringify(evidence)}`);
    }
    // E1: the already-delivered waiting-check behavior remains: it is parked, retried, and never landed.
    if (!park || failed.length < 2 || failed[0]?.detail !== 'check for PR 57213 queued' || !wakes.some(event => Number(event.time) - start >= 1_800_000)) {
      failures.push(`E1 delivered fix: expected the queued check to remain parked and wake after 30 minutes, observed ${JSON.stringify(evidence)}`);
    }
    // U1: synthetic queue input enters the real scheduler and train body and produces the literal landing order.
    if (landed.join(',') !== '57214' || !events.some(event => event.event === 'train.take' && JSON.stringify(event.prs) === '[57213]')) {
      failures.push(`U1 real entry point: expected serveQueue/runLandTrain to produce landed order [57214], observed ${JSON.stringify(evidence)}`);
    }
    if (failures.length > 0) return simWorldFailure(failures[0]!, failures.join('\n'));
    return { ok: true };
  },
}];
