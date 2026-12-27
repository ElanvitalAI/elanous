// TRAIN-WAKES-BESIDE-THE-PICK — 12-26 11:27 to 12:14 KST: a GREEN was seen 160 s after it was written (median of 13), and 6 of 57 landings were the
// train's. A round first read the PRs that stand aside for up to 30 s, then picked for some 33 s, then waited 30 s, also when a receipt had come meanwhile.
// Real: serveQueue and its reading of parked PRs, serveLandTrain with its receipt watcher and intake, the shipped policy. Given: how long a read takes, what
// GitHub says of the PR, and how each ride ends.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { livePaths, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, landTrainQueuePath, serveQueue, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const car = (pr: number) => ({ pr, head: `h${pr}`, files: [`src/f${pr}.ts`], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true, leverage: { score: 1 } }) as unknown as Car;
async function scene(name: string) {
  const base = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const policy = { ...base, intake: { ...base.intake, workers: 1, idleSec: 0.03, pickWaitsIntakeSec: name === 'SHORT' ? 0.2 : 0.01, stallSec: name === 'STUCK' ? 0.2 : 5 }, train: { ...base.train, maxCars: 1, minCars: 1 } } as LandTrainPolicy;
  let lines: QueueLine[] = [{ pr: 9, note: 'parked: sim' }, ...(name === 'SHORT' || name === 'STUCK' ? [] : [{ pr: 1, note: 'sim' }, { pr: 2, note: 'sim' }])];
  const rides: number[] = [], rows: Record<string, unknown>[] = [], reads: number[] = [];
  let active = 0, most = 0, finished = false, removed = false, upgrade = false, restarted = false;
  const until = Date.now() + 2500;
  const queue = { read: () => lines.slice(), take: (prs: readonly number[]) => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: (back: readonly QueueLine[]) => { lines = [...back, ...lines]; } };
  const deps: ServeDeps = {
    queue, recentTimedParks: () => new Map([[9, { head: 'h9', why: 'sim', until: 0 }]]),
    resolve: async prs => {
      if (prs.length === 1 && prs[0] === 9 && !finished) {
        reads.push(Date.now()); most = Math.max(most, ++active);
        if (name === 'STUCK') await new Promise<void>(() => {});
        else await sleep(name === 'SHORT' ? 40 : 180);
        active--; finished = true;
      }
      return { cars: prs.map(car), skipped: [] };
    },
    runTrain: async train => { rides.push(...train.map(c => c.pr)); await sleep(10); return { ...emptyTrainResult(), status: 'done', landed: train.map(c => ({ pr: c.pr, head: c.head, train: 0, mergeSha: 'm' })) }; },
    endedPrs: () => { if (name === 'GONE' && active && !removed) { removed = true; lines = lines.filter(l => l.pr !== 9); return [9]; } return []; },
    upgrade: name === 'DRAIN' ? { pending: () => upgrade ? { from: 'a', to: 'b' } : null, restart: () => { restarted = true; } } : undefined,
    onStall: row => rows.push(row), ledger: row => rows.push(row),
    wait: ms => sleep(Math.min(ms, 30)),
    stop: () => Date.now() > until || (name === 'STUCK' ? rows.some(r => r.event === 'train.serve-stall') : name === 'GONE' ? removed && finished : rides.includes(9)),
  };
  if (name === 'DRAIN') setTimeout(() => { upgrade = true; }, 30);
  await serveQueue(deps, policy);
  const result = { rides, rows, most, reads: reads.length, lines: lines.map(l => l.pr), finished, restarted };
  if (name === 'GOES') return rides.join() === '1,2,9' && most === 1 || result;
  if (name === 'SHORT') return rides[0] === 9 && finished || result;
  if (name === 'GONE') return removed && finished && !rows.some(r => r.pr === 9 && String(r.event).startsWith('train.unpark')) && !rides.includes(9) || result;
  if (name === 'ONE') return rides.includes(2) && most === 1 && reads.length === 1 || result;
  if (name === 'STUCK') return rows.some(r => r.event === 'train.serve-stall' && r.stage === 'unpark') || result;
  return restarted && [9, 1, 2].every(pr => lines.filter(l => l.pr === pr).length + rides.filter(p => p === pr).length === 1) || result;
}
/** A receipt that comes while the train picks: the watcher rings and nobody waits. It must end the wait that follows. */
async function receipt(root: string) {
  const base = parseLandTrainPolicy(loadLandTrainPolicyFile()), policy = { ...base, intake: { ...base.intake, idleSec: 20 } } as LandTrainPolicy;   // the watcher of a Mac looks every 5 s
  const dir = join(root, 'PREGATE-GREEN'), head = 'a'.repeat(40), env = { ...process.env, LAND_TRAIN_QUEUE: join(root, 'lane.queue'), ELANOUS_PREGATE_GREEN_DIR: dir };
  const queue = fileQueueStore(landTrainQueuePath(root, env)), rows: Record<string, unknown>[] = [], pr = { head, draft: false, roundCap: false, state: 'OPEN' };
  mkdirSync(dir, { recursive: true }); writeFileSync(join(root, 'lane.queue'), '7|sim\n');
  let came = 0, seen = 0; const until = Date.now() + 40_000;
  await serveLandTrain(policy, { ...livePaths({ ...env, LAND_TRAIN_REPO: root }), seatState: root, stateRoot: root, ledgerFile: join(root, 'train.jsonl'), predictorFile: join(root, 'predictor.json') }, {
    queue, ledger: row => { rows.push(row); if (row.event === 'train.green-intake' && row.pr === 1) seen ||= Date.now(); },
    async resolve(prs) {
      if (!came) { await sleep(200); came = Date.now(); writePregateReceipt(join(dir, `1-${head.slice(0, 12)}-fixture`), { pr: 1, head, status: 'LIGHT_PASS_NOT_FULL_GATE' }); await sleep(process.platform === 'darwin' ? 6_000 : 500); }
      return { cars: [], skipped: prs.map(n => ({ pr: n, why: 'sim', wait: 'sim' })) };
    },
    runTrain: async () => { throw new Error('nothing rides here'); },
    stop: () => seen > 0 || Date.now() > until,
  }, undefined, { listPrs: async () => [{ number: 1 }], prNow: async () => pr, heads: () => new Map([[1, head]]), head: () => head,
    view: () => ({ ok: true, stdout: Buffer.from(JSON.stringify({ ...pr, head: { sha: head }, state: 'open' })) }) } as never, env);
  return seen > 0 && seen - came < 12_000 || { came: came > 0, ms: seen - came, rows: rows.slice(-6) };
}
const TITLES: Record<string, string> = {
  GOES: 'While a parked PR is read for long, the PRs in line ride; the parked one rides after it, once',
  GONE: 'A parked PR that ended while it was read leaves no row and does not ride',
  ONE: 'Two callers never read twice at the same time',
  STUCK: 'A read that never ends is seen by the watchdog',
  DRAIN: 'An upgrade while a parked PR is read leaves every line exactly once',
  SHORT: 'A short read is waited for: what it wakes is in this pick',
  RECEIPT: 'A GREEN that comes while the train picks is taken in at once, not after the idle wait',
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(TITLES).map(([name, title]) => ({
  id: `TRAIN-WAKES-BESIDE-THE-PICK-${name}`, title,
  async run(ctx) {
    const got = name === 'RECEIPT' ? await receipt(ctx.universeRoot) : await scene(name); ctx.recorder.event('wakes-beside-the-pick', { name, ok: got === true });
    return got === true ? { ok: true } : simWorldFailure('the rides or readings differ', JSON.stringify(got));
  },
}));
