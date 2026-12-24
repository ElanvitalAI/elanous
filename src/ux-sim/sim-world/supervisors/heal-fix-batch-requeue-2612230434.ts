// Replay the recorded car set; the late review failure is a synthetic hypothesis, not the recorded cause.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-BATCH-REQUEUE-2612230434',
  title: 'A single review failure does not hold unrelated requeued cars',
  async run(ctx) {
    const row = '{"at":"2026-12-23T01:24:32.821Z","event":"train.serve-done","cars":[46955,50855,49789,50878,51079,49969,50911],"landed":[],"culprits":[],"refused":[],"requeued":[46955,50855,49789,51079,49969,50911],"rev":"2aee28d693845097f105a7a4b199aa527e7a0c2b"}';
    mkdirSync(ctx.universeRoot, { recursive: true });
    const file = join(ctx.universeRoot, 'recorded-train.jsonl');
    writeFileSync(file, row + '\n');
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as { event: string; cars: number[]; landed: number[]; culprits: number[]; refused: number[]; requeued: number[]; rev: string };
    if (recorded.event !== 'train.serve-done' || JSON.stringify(recorded.cars) !== '[46955,50855,49789,50878,51079,49969,50911]' || JSON.stringify(recorded.requeued) !== '[46955,50855,49789,51079,49969,50911]' || recorded.landed.length !== 0 || recorded.culprits.length !== 0 || recorded.refused.length !== 0 || recorded.rev !== '2aee28d693845097f105a7a4b199aa527e7a0c2b') return simWorldFailure('recorded batch requeue readings', JSON.stringify(recorded));
    for (const detail of ['review FAIL after boarding: synthetic rejection', 'held: synthetic PR hold']) {
    let lines: QueueLine[] = recorded.requeued.map(pr => ({ pr, note: 'green' }));
    const policy = parseLandTrainPolicy(readFileSync(join(policiesDir(), 'land-train.yaml'), 'utf8'));
    policy.intake = { ...policy.intake, workers: 1 };
    const start = Date.parse('2026-12-23T01:24:32.821Z');
    let now = start, failed = false, waits = 0;
    const landed: number[] = [], attempts: { pr: number; at: number }[] = [];
    const events: Record<string, unknown>[] = [];
    const car = (pr: number): Car => ({ pr, head: pr.toString(16).padStart(40, '0'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green', reviewCleared: true });
    const ports: TrainPorts = {
      now: () => now, main: async () => 'a'.repeat(40),
      build: async (_main, cars) => ({ commit: 'b'.repeat(40), merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'synthetic check' }),
      land: async c => {
        attempts.push({ pr: c.pr, at: now });
        if (c.pr === 46955 && !failed) { failed = true; return { landed: false, held: true, stopTrain: true, detail }; }
        landed.push(c.pr); return { landed: true, detail: 'landed' };
      },
      ledger: event => events.push(event),
    };
    await serveQueue({
      queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines = [...back, ...lines]; } },
      resolve: async prs => ({ cars: prs.map(car), skipped: [] }),
      runTrain: (cars, hooks) => runLandTrain(cars, ports, hooks?.pickPolicy ?? policy, { ...hooks, root: join(ctx.universeRoot, 'runs') }),
      now: () => now, ledger: event => events.push(event),
      wait: async () => { if (++waits > 100) throw new Error('scene did not converge'); now += 60_000; await Bun.sleep(1); },
      stop: () => landed.length === 6,
    }, policy);
    const firstServe = events.find(e => e.event === 'train.serve-done');
    if (JSON.stringify(firstServe?.cars) !== '[46955,50855,49789,51079,49969,50911]' || JSON.stringify(firstServe?.requeued) !== '[50855,49789,51079,49969,50911]' || !events.some(e => e.event === 'train.parked' && e.pr === 46955)) return simWorldFailure('replayed batch readings isolate the failed car', JSON.stringify(events));
    const others = landed.filter(pr => pr !== 46955);
    if (JSON.stringify(others) !== JSON.stringify([50855, 49789, 51079, 49969, 50911])) return simWorldFailure('other five cars land', JSON.stringify({ landed, events }));
    if (landed[5] !== 46955 || attempts.filter(a => a.pr === 46955).length !== 2 || attempts.at(-1)!.at < attempts[0]!.at + policy.intake.holdBackoffSec * 1000 || attempts.at(-1)!.at > attempts[0]!.at + policy.intake.holdBackoffSec * 1000 + 60_000) return simWorldFailure('failed car retries at backoff expiry without manual release', JSON.stringify({ landed, attempts }));
    if (!events.some(e => e.event === 'train.land-held' && e.detail === detail)) return simWorldFailure('review failure remains visible', JSON.stringify(events));
    ctx.recorder.event('replay', { recorded, landed, attempts, syntheticCause: detail });
    }
    ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0 });
    return { ok: true };
  },
}];
