import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, trainAsidesPath, type QueueLine } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-TRAIN-WAKES-NOBODY-2612251848', title: 'An old waiting check cannot hold the train',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    policy.train.maxCars = 1; policy.intake.workers = 1;
    const cars: Car[] = [57213, 57214].map(pr => ({ pr, head: String(pr).padStart(40, 'a'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true }));
    let lines: QueueLine[] = cars.map(c => ({ pr: c.pr, note: '' }));
    let time = Date.parse('2026-12-25T18:48:00.000Z');
    const start = time, events: Record<string, unknown>[] = [], landed: number[] = [], landTimes = new Map<number, number>(), snapshots: { at: string; called: string | null; waiting: readonly { pr: number; since: string }[] }[] = [];
    let waits = 0;
    const path = trainAsidesPath(ctx.universeRoot); mkdirSync(dirname(path), { recursive: true });
    const ports: TrainPorts = {
      now: () => time, ledger: e => events.push({ ...e, time }), main: async () => 'main',
      build: async (_main, cs) => ({ commit: 'cc6df464056137dcfd2eaec3dd10bc1576bc1fd2', merged: [...cs], conflicts: [] }),
      check: async (_commit, _main, cs) => cs[0]?.pr === 57213
        ? { verdict: 'unmeasured', detail: 'check for PR 57213 queued', waiting: { 57213: 'check-57213' } }
        : { verdict: 'green', detail: 'passed' },
      land: async c => { landed.push(c.pr); landTimes.set(c.pr, time); return { landed: true, detail: 'merged' }; },
    };
    await serveQueue({
      now: () => time, ledger: ports.ledger, workers: () => 1,
      queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); } },
      resolve: async prs => ({ cars: cars.filter(c => prs.includes(c.pr)), skipped: [] }),
      runTrain: (cs, hooks) => runLandTrain(cs, ports, policy, { ...hooks, root: ctx.universeRoot }),
      cheapPending: () => true,
      asides: state => { snapshots.push(state); writeFileSync(path, JSON.stringify(state)); },
      wait: async () => { if (landed.includes(57214) || ++waits >= 1000) time += 1_860_000; await new Promise<void>(r => setImmediate(r)); },
      stop: () => time >= start + 3_720_000,
    }, policy);
    const failed = events.filter(e => e.event === 'train.check' && e.verdict === 'unmeasured' && JSON.stringify(e.cars) === '[57213]');
    const wakes = events.filter(e => e.event === 'train.unpark' && e.pr === 57213 && e.why === 'cheap-check wait expired');
    const park = events.find(e => e.event === 'train.parked' && e.pr === 57213);
    const evidence = { landed, landTimes: [...landTimes], failed, wakes, park, snapshots };
    ctx.recorder.event('train.wakes-nobody', evidence);
    if (!snapshots.some(s => s.waiting.some(w => w.pr === 57213 && Date.parse(s.at) - Date.parse(w.since) >= 1_800_000) && s.called === null)) return simWorldFailure('PR 57213 was not recorded waiting for 30 minutes', JSON.stringify(evidence));
    if (!park || !landed.includes(57214) || landed.includes(57213) || !landTimes.has(57214) || landTimes.get(57214)! < Number(park.time) || landTimes.get(57214)! >= Date.parse(String(park.until))) return simWorldFailure('the unaffected PR did not land while the hold was active', JSON.stringify(evidence));
    if (!wakes.some(e => Number(e.time) - start >= 1_800_000)) return simWorldFailure('the 30 minute hold did not end', JSON.stringify(evidence));
    if (failed.length < 2 || failed[0]?.detail !== 'check for PR 57213 queued') return simWorldFailure('the failure signal or retry is missing', JSON.stringify(evidence));
    return { ok: true };
  },
}];
