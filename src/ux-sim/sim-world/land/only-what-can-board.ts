// ONLY-WHAT-CAN-BOARD — 12-24 14:32 KST: of the 420 lines in the train's queue 121 were of pull requests that had ended and 38 of held ones. A look has
// 24 places, and took a PR that waited for its new check again at every look. The lines of ended PRs had not left for five hours.
// Real: serveQueue, pickTrain, the shipped policy, and `cannotBoard` over the files of the holds and of the open pull requests.
// Given: the queue, the two files, when a hold or a check ends, and how each ride ends.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { cannotBoard, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type ServeDeps } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const head = (pr: number): string => pr.toString(16).padStart(40, '0');
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
interface Case { queue: number[]; rides: number; /** a review read and refused parks this PR */ review?: number; ports?(rides: number[][], asked: number[][]): Partial<ServeDeps> }

async function serve(c: Case): Promise<{ rides: number[][]; asked: number[][]; events: Record<string, unknown>[] }> {
  const base = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const policy = { ...base, intake: { ...base.intake, workers: 2 }, train: { ...base.train, maxCars: 1, minCars: 1, freshFirst: 0 } } as LandTrainPolicy;
  let lines = c.queue.map(pr => ({ pr, note: 'sim' })), ticks = 0;
  const rides: number[][] = [], asked: number[][] = [], events: Record<string, unknown>[] = [], over = () => rides.length >= c.rides;
  const car = (pr: number): Car => ({ pr, head: head(pr), files: [`src/f${pr}.ts`], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true, leverage: { score: 1 } }) as unknown as Car;
  await serveQueue({
    queue: { read: () => lines.slice(), take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines = [...back.map(l => ({ pr: l.pr, note: l.note ?? '' })), ...lines]; } },
    resolve: async prs => { asked.push([...prs]); return over() ? { cars: [], skipped: [] } : { cars: prs.map(car), skipped: [] }; },
    runTrain: async train => { rides.push(train.map(x => x.pr));
      return { ...emptyTrainResult(), status: 'done', landed: train.map(x => ({ pr: x.pr, head: x.head, train: 0, mergeSha: 'm' })), culprits: [], refused: [], sentBack: [] }; },
    ledger: (e: Record<string, unknown>) => { events.push(e); }, wait: async () => { ticks++; }, stop: () => over() || ticks > 200,
    ...c.ports?.(rides, asked),
  } satisfies ServeDeps, policy);
  return { rides, asked, events };
}

/** The two files as the system writes them. */
function books(root: string) {
  const paths = { stateRoot: root, repo: root }, put = (file: string, body: unknown) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(body)); };
  return { paths,
    holds: (prs: number[]) => put(join(root, 'land-graph', 'holds.json'), Object.fromEntries(prs.map(pr => [pr, { reason: 'DIRECTOR reads it first', by: 'OP', at: new Date().toISOString() }]))),
    open: (prs: number[], drafts: number[] = []) => put(snapshotPath(root, { slug: null, cwd: root }), { v: 1, fetchedAt: Date.now(),
      prs: [...prs, ...drafts].map(number => ({ number, headRefOid: head(number), baseRefName: 'main', isDraft: drafts.includes(number), state: 'OPEN', title: 'x', files: [] })) }) };
}

const CASES: Record<string, { title: string; run(root: string): Promise<unknown> }> = {
  'NO-PLACE': { title: 'Thirty lines that cannot board stand first: the look reads none of them, and the PR behind them rides', run: async root => {
    const b = books(root); b.holds(range(1, 10)); b.open([...range(1, 10), ...range(31, 5), 99], range(11, 10)); // 21 to 30 have ended
    const r = await serve({ queue: range(1, 35), rides: 5, ports: () => ({ cannotBoard: prs => cannotBoard(b.paths, prs) }) });
    return (r.rides.flat().join() === '31,32,33,34,35' && !r.asked.flat().some(pr => pr <= 30)) || r; } },
  'NEWER-IS-READ': { title: 'A PR opened after the list was written is read, and so are all of them when there is no list', run: async root => {
    const b = books(root); b.open([1, 2]); const now = [...cannotBoard(b.paths, [1, 2, 3])]; rmSync(snapshotPath(root, { slug: null, cwd: root }));
    const none = [...cannotBoard(b.paths, [1, 2, 3])]; return (!now.length && !none.length) || { now, none }; } },
  'ITS-OWN-PLACE': { title: 'A hold ends during the first ride: the PR rides third, where its line stands, not first', run: async root => {
    const b = books(root); b.open(range(1, 9)); b.holds([3]);
    const r = await serve({ queue: range(1, 9), rides: 4, ports: rides => ({ cannotBoard: prs => { if (rides.length) b.holds([]); return cannotBoard(b.paths, prs); } }) });
    return r.rides.flat().join() === '1,2,3,4' || r; } },
  'CHECK-RUNS': { title: 'A PR whose head is checked again is read once, and once more when that check ends', run: async () => {
    const r = await serve({ queue: [50, ...range(1, 20)], rides: 8, ports: (rides, asked) => ({ cheapPending: () => rides.length < 5,
      resolve: async prs => { asked.push([...prs]); const waits = (pr: number) => pr === 50 && rides.length < 5;
        return { cars: prs.filter(pr => !waits(pr)).map(pr => ({ pr, head: head(pr), files: [`src/f${pr}.ts`], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true, leverage: { score: 1 } }) as unknown as Car),
          skipped: prs.filter(waits).map(pr => ({ pr, why: 're-gate in flight', wait: 'receipt-regate', regate: { head: head(pr), jobKey: 'job-50' } })) }; } }) });
    const reads = r.asked.filter(prs => prs.includes(50)).length;
    return (reads === 2 && r.rides[5]?.join() === '50') || { reads, rides: r.rides, asked: r.asked }; } },
  'ENDED-LEAVE': { title: 'The lines of ended PRs are looked for between two rides while the queue never empties', run: async () => {
    let looks = 0; const r = await serve({ queue: range(1, 60), rides: 12, ports: () => ({ endedPrs: () => { looks++; return []; } }) });
    return looks >= r.rides.length || { looks, rides: r.rides.length }; } },
  'READING-FAILED': { title: 'A finished review wakes its PR. The reading fails once: it is asked again', run: async () => {
   for (const how of ['it throws', 'GitHub is not to be read now']) { let reads = 0;
    const r = await serve({ queue: [50, 1, 2, 3], rides: 4, ports: (rides, asked) => ({ headsNow: prs => new Map(prs.map(pr => [pr, head(pr)])), reviewSettled: pr => pr === 50 && rides.length >= 2,
      resolve: async prs => { asked.push([...prs]); if (prs.length === 1 && prs[0] === 50 && rides.length >= 2 && ++reads === 1) { if (how === 'it throws') throw new Error('GitHub cooldown'); return { cars: [], skipped: [{ pr: 50, why: 'pr unreadable', transient: true }] }; }
        const waits = (pr: number) => pr === 50 && rides.length < 2;
        return { cars: prs.filter(pr => !waits(pr)).map(pr => ({ pr, head: head(pr), files: [`src/f${pr}.ts`], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true, leverage: { score: 1 } }) as unknown as Car),
          skipped: prs.filter(waits).map(pr => ({ pr, why: 'review runs', hold: { head: head(pr) } })) }; } }) });
    if (!(reads >= 2 && r.rides.flat().includes(50))) return { how, reads, rides: r.rides, events: r.events.filter(e => String(e.event).includes('park')) }; }
   return true; } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]) => ({ id: `ONLY-WHAT-CAN-BOARD-${name}`, title: c.title, async run(ctx) {
  const root = mkdtempSync(join(tmpdir(), 'can-board-'));
  try { const got = await c.run(root); ctx.recorder.event('can-board', { ok: got === true }); return got === true ? { ok: true } : simWorldFailure('the looks or the rides differ', JSON.stringify(got).slice(0, 1500)); }
  finally { rmSync(root, { recursive: true, force: true }); } } }));
