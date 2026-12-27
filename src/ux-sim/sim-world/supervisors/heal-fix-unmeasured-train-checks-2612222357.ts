import { readFileSync } from 'node:fs';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export async function replay(root: string, options?: { ledger?: (row: Record<string, unknown>, now: number) => void; stopOnHold?: boolean }) {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  policy.train.maxCars = 1;
  policy.intake.workers = 1;
  const cars: Car[] = [46955, 46956].map(pr => ({ pr, head: String(pr).padStart(40, 'a'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true }));
  let lines: QueueLine[] = cars.map(c => ({ pr: c.pr, note: '' }));
  let time = Date.parse('2026-12-22T23:53:54.389Z');
  const start = time, events: Record<string, unknown>[] = [], landed: number[] = [];
  let parked = false;
  const ports: TrainPorts = {
    now: () => time, ledger: e => { events.push({ ...e, time }); options?.ledger?.(e, time); if (e.event === 'train.parked') parked = true; }, main: async () => 'main',
    build: async (_main, cs) => ({ commit: 'cc6df464056137dcfd2eaec3dd10bc1576bc1fd2', merged: [...cs], conflicts: [] }),
    check: async (_commit, _main, cs) => cs[0]?.pr === 46955
      ? { verdict: 'unmeasured', detail: 'cheap-check-47a15388b29a76f1 queued', waiting: { 46955: 'cheap-check-47a15388b29a76f1' } }
      : { verdict: 'green', detail: 'passed' },
    land: async c => { landed.push(c.pr); return { landed: true, detail: 'merged' }; },
  };
  await serveQueue({
    now: () => time, ledger: ports.ledger, workers: () => 1,
    queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); } },
    resolve: async prs => ({ cars: cars.filter(c => prs.includes(c.pr)), skipped: [] }),
    runTrain: (cs, hooks) => runLandTrain(cs, ports, policy, { ...hooks, root }),
    cheapPending: () => true,
    wait: async () => { time += 10_000; await new Promise<void>(r => setImmediate(r)); },
    stop: () => (options?.stopOnHold === true && parked) || time >= start + 630_000,
  }, policy);
  return { events, landed, elapsed: time - start };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-UNMEASURED-TRAIN-CHECKS-2612222357', title: 'Unmeasured checks release their car while the line continues',
  async run(ctx) {
    const r = await replay(ctx.universeRoot);
    const checks = r.events.filter(e => e.event === 'train.check' && e.verdict === 'unmeasured');
    const wakes = r.events.filter(e => e.event === 'train.unpark' && e.why === 'cheap-check wait expired');
    const ok = checks.length >= 2 && checks[0]?.detail === 'cheap-check-47a15388b29a76f1 queued' && JSON.stringify(checks[0]?.cars) === '[46955]' && r.landed.includes(46956) && !r.landed.includes(46955) && wakes.length >= 1 && Number(wakes[0]?.time) - Number(checks[0]?.time) >= 600_000;
    ctx.recorder.event('train.replay', r);
    return ok ? { ok: true } : { ok: false, reason: 'Unmeasured train did not release', diff: JSON.stringify(r) };
  },
}];
