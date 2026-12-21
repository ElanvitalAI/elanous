import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStageCapacity, trainReadings } from '../../../kit/stage-capacity/live.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export async function stallProof(root: string) {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const start = Date.UTC(2026, 11, 21);
  let now = start, active = 0, peak = 0, merging = false;
  const events: string[] = [], individual: number[] = [], train: number[] = [], repairs: number[] = [], reviews: number[] = [];
  const checks = new Set<string>();
  const cards = new Map<number, Car>();
  let lines: QueueLine[] = [];
  function add(pr: number, path = 'src/part-' + pr + '.ts') {
    const head = pr.toString(16).padStart(40, 'a');
    const receipt = join(root, 'PREGATE-GREEN', pr + '-' + head.slice(0, 12) + '-sim');
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head: pr === 10 ? 'b'.repeat(40) : head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    cards.set(pr, { pr, head, receipt, files: [path], changedLines: 1, priorRefusals: 0 });
    lines.push({ pr, note: '' });
  }
  const rows: string[] = [];
  const ledger = (e: Record<string, unknown>) => {
    events.push(String(e.event));
    if (e.event === 'individual.landed') rows.push(JSON.stringify({ at: new Date(now).toISOString(), ...e }));
  };
  const tip = () => 'main-' + individual.length;
  const lane = individualLane({
    ledger, now: () => now, history: () => [{ at: new Date(start).toISOString(), event: 'train.landed' }],
    main: async () => tip(),
    build: async (base, cars) => ({ merged: [...cars], conflicts: [], commit: base + '+' + cars[0]!.head }),
    fast: {
      cut: () => false,
      async check(commit, base, cars) {
        peak = Math.max(peak, ++active);
        await new Promise<void>(resolve => setImmediate(resolve));
        active--;
        if (commit === base + '+' + cars[0]!.head && cars.length === 1) checks.add(commit);
        return { verdict: cars[0]!.pr === 11 ? 'red' : 'green', detail: 'focused' };
      },
      async post(c) { reviews.push(c.pr); },
    },
    verifyReceipt: async c => ({ reviewRequired: false, receipt: c.receipt, head: c.pr === 12 ? 'changed' : c.head }),
    async land(c, r) {
      if (merging || r.lane !== 'individual' || r.prs[c.pr] !== c.head || r.main !== tip() ||
          !checks.has(r.commit) || r.commit !== tip() + '+' + c.head || r.checks !== 'focused+changed-tsc+fast-ratchets+build-smoke')
        throw Error('Unsafe or unchecked merge');
      merging = true;
      await Promise.resolve();
      individual.push(c.pr);
      merging = false;
      return { landed: true, detail: 'merged' };
    },
  }, root);
  const serve = () => serveQueue({
    individual: lane, ledger, greenIntake: async () => undefined, now: () => now, workers: () => 1,
    queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); },
      requeue: back => { lines.push(...back); } },
    resolve: async prs => ({ cars: prs.map(pr => cards.get(pr)!), skipped: [] }),
    async runTrain(cars) {
      const result = emptyTrainResult();
      result.status = 'done';
      for (const { pr, head } of cars) {
        if (pr === 6) {
          // The only train worker is occupied when five GREEN arrivals cross the threshold.
          now++;
          for (let n = 1; n <= 5; n++) add(n);
          for (let tick = 0; tick < 50 && individual.length < 5; tick++)
            await new Promise<void>(resolve => setImmediate(resolve));
        }
        train.push(pr);
        result.landed.push({ pr, head, train: 1 });
        lane.trainLedger({ event: 'train.landed', pr, head });
      }
      return result;
    },
    dropForRepair: r => { repairs.push(r.pr); return true; },
    wait: async () => { await new Promise<void>(r => setImmediate(r)); }, stop: () => true,
  }, policy);
  now += 15 * 60_000 - 1;
  const early = lane.available(policy);
  add(6, 'src/vault/key.ts');
  await serve();
  ['credential', 'auth', 'secrets'].forEach((part, i) => add(i + 7, 'src/' + part + '/key.ts'));
  add(10);
  await serve();
  const recovering = lane.available(policy);
  add(11);
  add(12);
  const failure = await serve();
  lines = [];
  now += 5 * 60_000;
  lane.trainLedger({ event: 'train.landed', pr: 99 });
  add(13);
  await serve();
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph/train.jsonl'), rows.join('\n'));
  const counted = trainReadings(root, now, loadStageCapacity(undefined, undefined, root)).landedPerHour;
  return { counted, early, recovering, individual, train, repairs, reviews, parallel: peak > 1, parked: failure.parked,
    opened: events.filter(e => e === 'individual.open').length, closed: events.filter(e => e === 'individual.closed').length,
    landed: events.filter(e => e === 'individual.landed').length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-STALL-INDIVIDUAL-LANE-PROOF', title: 'Stalled train opens individual landing until sustained recovery',
  async run(ctx) {
    const r = await stallProof(join(ctx.universeRoot, 'individual-' + ctx.seed));
    ctx.recorder.event('individual.proof', r);
    return !r.early && r.recovering && r.parallel && r.individual.join() === '1,2,3,4,5' &&
      r.train.join() === '6,7,8,9,10,13' && r.repairs.join() === '11' && r.parked.join() === '12' &&
      r.reviews.join() === r.individual.join() && r.opened === 1 && r.closed === 1 && r.landed === 5 && r.counted === 5
      ? { ok: true } : { ok: false, reason: 'Individual lane contract failed', diff: JSON.stringify(r) };
  },
}];
