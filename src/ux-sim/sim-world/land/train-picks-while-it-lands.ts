// TRAIN-PICKS-WHILE-IT-LANDS — 12-25 06:31–06:47 KST on 0.4.26 (c1e0c13d374d): a look took 127–322 s, then its cars landed in 87–188 s, one after the
// other, so a round of one or two PRs lasted 130–268 s although `merge_bundle` was 3.
// Real: serveQueue, pickTrain, the individual lane and the shipped policy. Given: the queue and how long the first car takes to merge.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { individualLane } from '../../../land-graph/train/individual.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface Given { files: string[]; bundle?: number; rides?: number; upgrade?: boolean; lostInMerge?: boolean; secondWaitsToo?: boolean }
/** Car 1 boards alone. The others are in the queue from then on, and car 1 merges when the look has come round a few times. */
export async function serve(g: Given, universeRoot: string = tmpdir()): Promise<{ whileFirst: number[]; landed: number[]; left: number[]; most: number; restarted: number; order: number[]; shared: number[] }> {
  let lines: QueueLine[] = [{ pr: 1, note: 'sim' }], waits = 0, restarted = 0, now = false, open = 0, most = 0, landing = true;
  const begun: number[] = [], landed: number[] = [], whileFirst: number[] = [], shared: number[] = [], root = mkdtempSync(join(universeRoot, 'rides-')), start = Date.UTC(2026, 11, 24);
  const files = (pr: number) => [g.files[pr - 1]!], head = (pr: number) => `${pr}`.padStart(40, 'a');
  const receipt = (pr: number) => { const dir = join(root, 'PREGATE-GREEN', `${pr}-${head(pr).slice(0, 12)}-sim`); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head: head(pr), status: 'GATES_PASS_REVIEW_REQUIRED' })); return dir; };
  let release!: () => void; const firstMerges = new Promise<void>(done => { release = done; });
  const land = async (c: Car) => {
    begun.push(c.pr); most = Math.max(most, ++open);
    if (c.pr === 1) { lines.push(...g.files.slice(1).map((_, i) => ({ pr: i + 2, note: 'sim' })).filter(l => l.pr === 2 || !g.secondWaitsToo)); await firstMerges; landing = false; } else if (landing) { whileFirst.push(c.pr); if (c.pr === 2 && g.secondWaitsToo) { lines.push({ pr: 3, note: 'sim' }); await firstMerges; } }
    open--;
    if (c.pr === 1 && g.lostInMerge) return { landed: false, held: true, detail: 'the merge was cut' };
    landed.push(c.pr); return { landed: true, mergeSha: 'm', detail: '' };
  };
  const lane = individualLane({ ledger: () => {}, now: () => start + 3_600_000, history: () => [{ at: new Date(start).toISOString(), event: 'train.landed' }], main: async () => 'm',
    build: async (_base: string, own: Car[]) => ({ merged: [...own], conflicts: [], commit: `m+${own[0]!.pr}` }),
    fast: { cut: () => false, async post() {}, check: async () => ({ verdict: 'green', detail: 'sim' }),
      unmeasured: (cars: Car[], alone: boolean) => new Map(alone ? [] : cars.map(c => [c.pr, ''])) }, // the shared train takes none of them: they wait for this lane
    verifyReceipt: async (c: Car) => ({ reviewRequired: false, receipt: c.receipt, head: c.head }), land,
    prepareLand: async (c: Car) => ({ merge: () => land(c) }), mergeBundle: () => g.bundle ?? 3, mergeRides: () => g.rides ?? 2,
  } as unknown as Parameters<typeof individualLane>[0], root);
  await serveQueue({
    queue: { read: () => lines.slice(), take: (prs: readonly number[]) => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: (back: readonly QueueLine[]) => { if (!back.some(l => l.pr === 1) || !g.lostInMerge) lines = [...back.map(l => ({ pr: l.pr, note: l.note ?? '' })), ...lines]; } },
    greenIntake: async () => {},
    resolve: async (prs: readonly number[]) => ({ cars: prs.map(pr => ({ pr, head: head(pr), files: files(pr), receipt: receipt(pr), changedLines: 1, priorRefusals: 0, reviewCleared: true }) as unknown as Car), skipped: [] }),
    runTrain: async (cars: Car[]) => { shared.push(...cars.map(c => c.pr)); landed.push(...cars.map(c => c.pr)); return { ...emptyTrainResult(), landed: cars.map(c => c.pr) }; },
    individual: lane,
    upgrade: { pending: () => now ? { from: 'old', to: 'new' } : null, restart: () => { restarted++; } },
    ledger: () => {}, wait: async () => { await Bun.sleep(5); if (begun.length && ++waits === 12) { if (g.upgrade) now = true; release(); } },
    stop: () => waits > 60 || (landed.length + (g.lostInMerge ? 1 : 0) === g.files.length),
  } as unknown as ServeDeps, parseLandTrainPolicy(loadLandTrainPolicyFile()));
  rmSync(root, { recursive: true, force: true });
  return { whileFirst, landed: [...landed].sort(), left: lines.map(l => l.pr).sort(), most, restarted, order: begun, shared };
}
type Seen = Awaited<ReturnType<typeof serve>>;
const all = (r: Seen, n: number) => !r.shared.length && r.landed.length === n && new Set(r.landed).size === n;
const CASES: { name: string; given: Given; ok(r: Seen): boolean }[] = [
  { name: 'the next car is looked at and leaves while the first one lands', given: { files: ['a.txt', 'b.txt'] }, ok: r => r.whileFirst.join() === '2' && all(r, 2) },
  { name: 'two rides are out: the third car waits for one of them', given: { files: ['a.txt', 'b.txt', 'c.txt'], secondWaitsToo: true }, ok: r => r.whileFirst.join() === '2' && r.most === 2 && all(r, 3) },
  { name: 'one ride asked for: the next look waits as before', given: { files: ['a.txt', 'b.txt'], rides: 1 }, ok: r => !r.whileFirst.length && r.most === 1 && all(r, 2) },
  { name: 'side by side is off: the next look waits as before', given: { files: ['a.txt', 'b.txt'], bundle: 0 }, ok: r => !r.whileFirst.length && r.most === 1 && all(r, 2) },
  { name: 'a car with the same file waits', given: { files: ['a.txt', 'a.txt'] }, ok: r => !r.whileFirst.length && all(r, 2) },
  { name: 'a car of the landing code lands: nothing leaves beside it', given: { files: ['src/land-graph/train/wheels.ts', 'b.txt'] }, ok: r => !r.whileFirst.length && r.most === 1 && all(r, 2) },
  { name: 'a car of the landing code waits in front: the one behind it does not pass', given: { files: ['a.txt', 'src/land-graph/train/wheels.ts', 'c.txt'] }, ok: r => !r.whileFirst.includes(2) && r.order.indexOf(2) >= 0 && all(r, 3) },
  { name: 'the car behind the lone landing-code car stays behind it', given: { files: ['a.txt', 'src/land-graph/train/wheels.ts', 'c.txt'] }, ok: r => !r.whileFirst.includes(3) && r.order.indexOf(2) < r.order.indexOf(3) && all(r, 3) },
  { name: 'a security car goes alone and keeps the car behind it back', given: { files: ['a.txt', 'src/land-graph/train/security.ts', 'c.txt'] }, ok: r => !r.whileFirst.includes(2) && !r.whileFirst.includes(3) && r.most === 1 && r.order.indexOf(2) < r.order.indexOf(3) && all(r, 3) },
  { name: 'a money car goes alone and keeps the car behind it back', given: { files: ['a.txt', 'src/land-graph/train/money.ts', 'c.txt'] }, ok: r => !r.whileFirst.includes(2) && !r.whileFirst.includes(3) && r.most === 1 && r.order.indexOf(2) < r.order.indexOf(3) && all(r, 3) },
  { name: 'a deletion car goes alone and keeps the car behind it back', given: { files: ['a.txt', 'src/land-graph/train/deletion.ts', 'c.txt'] }, ok: r => !r.whileFirst.includes(2) && !r.whileFirst.includes(3) && r.most === 1 && r.order.indexOf(2) < r.order.indexOf(3) && all(r, 3) },
  { name: 'a billing car goes alone and keeps the car behind it back', given: { files: ['a.txt', 'src/billing.ts', 'c.txt'] }, ok: r => !r.whileFirst.includes(2) && !r.whileFirst.includes(3) && r.most === 1 && r.order.indexOf(2) < r.order.indexOf(3) && all(r, 3) },
  { name: 'a cleanup car goes alone and keeps the car behind it back', given: { files: ['a.txt', 'src/cleanup.ts', 'c.txt'] }, ok: r => !r.whileFirst.includes(2) && !r.whileFirst.includes(3) && r.most === 1 && r.order.indexOf(2) < r.order.indexOf(3) && all(r, 3) },
  { name: 'a new version comes during two rides: what lands lands, no car is lost', given: { files: ['a.txt', 'b.txt', 'c.txt'], upgrade: true }, ok: r => r.restarted === 1 && [...r.landed, ...r.left].sort().join() === '1,2,3' },
  { name: 'the first merge is cut: the car beside it still lands', given: { files: ['a.txt', 'b.txt'], lostInMerge: true }, ok: r => r.landed.join() === '2' },
];
export async function wrong(): Promise<string[]> {
  const out: string[] = [];
  for (const c of CASES) { const r = await serve(c.given); if (!c.ok(r)) out.push(`${c.name}: ${JSON.stringify(r)}`); }
  return out;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'TRAIN-PICKS-WHILE-IT-LANDS', title: 'The next cars are looked at while the ones before them land', async run(ctx) {
  const bad = await wrong(); ctx.recorder.event('train-picks-while-it-lands', { ok: !bad.length, cases: CASES.length });
  return bad.length ? simWorldFailure('a ride was not beside another as it should be', bad.join('\n')) : { ok: true };
} }];
