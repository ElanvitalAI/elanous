// DR evidence: an office serve dies with a timed park while a merged car stays landed; a cloud serve
// takes over the same durable queue and ledger without a kickstart.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, lastTimedParks, serveQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DR-TRAIN-MIGRATE',
  title: 'A cloud headquarters restores a parked car after the office serve dies',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'hq-lane.queue');
    const ledgerFile = join(ctx.universeRoot, 'train.jsonl');
    writeFileSync(file, '101|p0\n'); writeFileSync(ledgerFile, '');
    const queue = fileQueueStore(file);
    // The original input remains PR 101; PR 102 is the separately named input for the already-merged car.
    appendFileSync(file, '102|p0\n');
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    policy.intake = { ...policy.intake, workers: 1, idleSec: 1, holdBackoffSec: 10 };
    const head = 'a'.repeat(40); let clock = 0; let parked = false;
    let oldServeCalls = 0; let cloudServeCalls = 0;
    const departures: number[] = []; const landedCars: number[] = [];
    const oldTrainCars: number[][] = []; const cloudTrainCars: number[][] = [];
    const ledger = (row: Record<string, unknown>) => {
      appendFileSync(ledgerFile, JSON.stringify(row) + '\n');
      if (row.event === 'train.parked') parked = true;
    };
    const common = {
      queue, ledger, now: () => clock,
      resolve: async (prs: readonly number[]) => ({ cars: prs.map(pr => ({ pr, head, files: [pr === 101 ? 'src/parked.ts' : 'src/merged.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
    };
    await serveQueue({ ...common,
      runTrain: async (cars) => {
        oldServeCalls++;
        oldTrainCars.push(cars.map(car => car.pr));
        const landed = cars.filter(car => car.pr === 102).map(car => { landedCars.push(car.pr); return { pr: car.pr, head, train: 1 }; });
        return { ...emptyTrainResult(), status: 'done', landed, sentBack: cars.some(car => car.pr === 101) ? [{ pr: 101, why: 'transient', park: { head, backoff: true } }] : [] };
      },
      wait: async () => { await Promise.resolve(); }, stop: () => parked,
    }, policy);
    const queuedBefore = readFileSync(file, 'utf8');
    const recovered = lastTimedParks(readFileSync(ledgerFile, 'utf8')).get(101);
    // The serve of the old headquarters has returned, so it takes no more trains. Nothing below this line is a kickstart:
    // it is one new serve over the same hq-lane.queue and train.jsonl that the old serve left behind.
    await serveQueue({ ...common, recentTimedParks: () => lastTimedParks(readFileSync(ledgerFile, 'utf8')),
      runTrain: async (cars) => {
        cloudServeCalls++;
        cloudTrainCars.push(cars.map(car => car.pr));
        departures.push(clock);
        landedCars.push(...cars.map(car => car.pr));
        return { ...emptyTrainResult(), status: 'done', landed: cars.map(car => ({ pr: car.pr, head, train: 1 })) };
      },
      wait: async () => { clock += 1000; }, stop: () => departures.length > 0 || clock > 12000,
    }, policy);
    const remaining = queue.read();
    const mergedLandings = landedCars.filter(pr => pr === 102).length;
    ctx.recorder.event('timed-park-headquarters-migration', {
      oldHeadquarters: 'office', newHeadquarters: 'cloud',
      serveCalls: oldServeCalls + cloudServeCalls, oldServeCalls, cloudServeCalls,
      queuePath: file, ledgerPath: ledgerFile, oldTrainCars, cloudTrainCars,
      queuedBefore, recovered, departures, remaining, landedCars, mergedLandings,
    });
    const failures: string[] = [];
    if (oldServeCalls !== 1 || cloudServeCalls !== 1) failures.push(`headquarters serves: expected office serve once and cloud serve once without kickstart, observed office=${oldServeCalls} cloud=${cloudServeCalls}`);
    if (!oldTrainCars.some(cars => cars.includes(101)) || !parked) failures.push(`office parked state: expected PR 101 parked in the old serve before death, observed cars=${JSON.stringify(oldTrainCars)} parked=${parked}`);
    if (!landedCars.includes(102) || mergedLandings !== 1) failures.push(`merged car: expected already-merged PR 102 landed exactly once, observed landings=${JSON.stringify(landedCars)}`);
    if (cloudTrainCars.some(cars => cars.includes(102))) failures.push(`merged car re-landing: expected PR 102 absent from cloud trains, observed cloud trains=${JSON.stringify(cloudTrainCars)}`);
    if (!queuedBefore.includes('101|') || !queuedBefore.includes('parked:')) failures.push(`parked queue: expected PR 101 with parked marker, observed ${JSON.stringify(queuedBefore)}`);
    if (recovered?.head !== head || recovered.why !== 'transient' || recovered.until !== 10000) failures.push(`recorded park: expected PR 101 head=${head} why=transient until=10000, observed ${JSON.stringify(recovered)}`);
    if (departures.join(',') !== '10000') failures.push(`departure time: expected 10000, observed ${JSON.stringify(departures)}`);
    if (remaining.length !== 0) failures.push(`remaining queue: expected [], observed ${JSON.stringify(remaining)}`);
    return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\u2028') };
  },
}];
