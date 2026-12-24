// TRAIN-PICKS-WHILE-IT-READS — 12-24 15:12 to 15:17 KST: every pick first waited 54 to 58 s for the reading of the new receipts, and then took one or two
// PRs. A landing itself took 30 to 60 s, so half of the time of the lane was that wait.
// Real: serveQueue, pickTrain, the green intake's own rule of who is aboard, and the shipped policy. Given: the queue, how long a reading takes, and how each ride ends.
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type ServeDeps } from '../../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const shipped = () => parseLandTrainPolicy(loadLandTrainPolicyFile());
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function serve(c: { queue: number[]; waitSec: number; stallSec?: number; stop(rides: number[]): boolean; read(busy: ReadonlySet<number>, rides: number[], add: (pr: number) => void): Promise<void> }) {
  const base = shipped(), policy = { ...base, intake: { ...base.intake, workers: 1, pickWaitsIntakeSec: c.waitSec, stallSec: c.stallSec ?? 900 }, train: { ...base.train, maxCars: 1, minCars: 1 } } as LandTrainPolicy;
  let lines = c.queue.map(pr => ({ pr, note: 'sim' })), reading = 0, most = 0; const rides: number[] = [], stalls: string[] = [], until = Date.now() + 5_000;
  await serveQueue({
    queue: { read: () => lines.slice(), take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines = [...back.map(l => ({ pr: l.pr, note: l.note ?? '' })), ...lines]; } },
    resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: `h${pr}`, files: [`src/f${pr}.ts`], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true, leverage: { score: 1 } }) as unknown as Car), skipped: [] }),
    runTrain: async train => { rides.push(...train.map(x => x.pr)); await sleep(5); return { ...emptyTrainResult(), status: 'done', landed: train.map(x => ({ pr: x.pr, head: x.head, train: 0, mergeSha: 'm' })), culprits: [], refused: [], sentBack: [] }; },
    greenIntake: async busy => { most = Math.max(most, ++reading); try { await c.read(busy, rides, pr => { lines.push({ pr, note: 'sim' }); }); } finally { reading--; } return undefined; },
    onStall: row => { stalls.push(String(row.stage)); }, ledger: () => {}, wait: () => sleep(5), stop: () => c.stop(rides) || stalls.length > 0 || Date.now() > until,
  } satisfies ServeDeps, policy);
  return { rides, most, stalls };
}

const CASES: Record<string, { title: string; run(): Promise<unknown> }> = {
  GOES: { title: 'While one long reading of the receipts goes on, the PRs in line ride; what it finds rides after it', run: async () => {
    const seen: { at: number; aboard: boolean; other: boolean }[] = [];
    const r = await serve({ queue: [1, 2, 3], waitSec: 0.02, stop: rides => rides.includes(9), read: async (busy, rides, add) => {
      if (seen.length) return;
      for (let i = 0; i < 100 && rides.length < 3; i++) await sleep(10);
      seen.push({ at: rides.length, aboard: busy.has(1) && busy.has(3), other: busy.has(9) }); add(9);
    } });
    return (r.rides.join() === '1,2,3,9' && r.most === 1 && seen[0]!.at === 3 && seen[0]!.aboard && !seen[0]!.other) || { ...r, seen };
  } },
  'SHORT-IS-WAITED-FOR': { title: 'A short reading is waited for: what it finds is in the look of this pick', run: async () => {
    let first = true;
    const r = await serve({ queue: [], waitSec: 2, stop: rides => rides.length > 0, read: async (_b, rides, add) => { if (!first) return; first = false; await sleep(60); if (!rides.length) add(9); } });
    return r.rides.join() === '9' || r;
  } },
  STUCK: { title: 'A reading that never ends is seen by the watchdog', run: async () => {
    const r = await serve({ queue: [1], waitSec: 0.02, stallSec: 0.3, stop: () => false, read: () => Promise.race([new Promise<void>(() => {}), sleep(4_000)]) });
    return (r.rides.join() === '1' && r.stalls[0] === 'intake') || r;
  } },
  SHIPPED: { title: 'The shipped value is on, and short', run: async () => { const s = shipped().intake.pickWaitsIntakeSec ?? 0; return (s > 0 && s <= 10) || s; } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]) => ({
  id: `TRAIN-PICKS-WHILE-IT-READS-${name}`, title: c.title,
  async run(ctx) {
    const got = await c.run(); ctx.recorder.event('picks-while-it-reads', { name, ok: got === true });
    return got === true ? { ok: true } : simWorldFailure('the rides or the readings differ', JSON.stringify(got));
  },
}));
