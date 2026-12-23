// LAND-OVERLAP-ASKS-ONCE — 12-23 07:11–07:18 KST: the landing train stood still for 7 minutes 22 s while it picked eight PRs. Every
// candidate was asked against every car in flight, each time from the whole tree, and main's check and the ledger waited behind it.
// Real: pickTrain, the overlap judgment, git over a small repository, the shipped policies. Replaced: the queue file and the resolve.
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { landOverlap } from '../../../kit/land-overlap/index.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { pickTrain, serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Three PRs of their own files, one that writes a type's user while a car in flight changes the type. */
let seq = 0;
function world() {
  seq++;   // files no earlier world has read
  const w = new GitWorld({ 'src/api.ts': 'export type Row = { value: number };\n', 'src/user.ts': 'export {};\n', 'src/base.ts': `export const base = 1; // world ${seq}\n` });
  const add = (pr: number, file: string, text: string): Car => {
    const head = w.onBranch(`pr-${pr}`, { [file]: text }, `pr ${pr}`, 'main');
    return { pr, head, repo: w.land, files: [file], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true } as Car;
  };
  const cars = [1, 2, 3].map(n => add(n, `src/own-${n}.ts`, `export const own = ${n}; // ${seq}\n`));
  const user = add(4, 'src/user.ts', "import type { Row } from './api.js';\nexport const set = (x: Row) => { x.value = 1; };\n");
  const type = add(11, 'src/api.ts', 'export type Row = { readonly value: number };\n'), flying = add(12, 'src/fly.ts', 'export const fly = 1;\n');
  w.l(['fetch', '-q', 'origin']);
  let calls = 0, down = false;
  const git = (args: readonly string[], o?: { input: string }) => { calls++; return down && args.includes('cat-file') ? { status: 128, stdout: '', stderr: 'sim' } : w.landRun([...args], o); };
  return { w, add, cars, user, type, flying, git, count: () => { const n = calls; calls = 0; return n; }, down: (v: boolean) => { down = v; } };
}

async function pick(cars: readonly Car[], peers: Map<number, Car>, turn?: (n: number) => void) {
  let turns = 0, on = true;
  const beat = () => { if (!on) return; turns++; turn?.(turns); setImmediate(beat); };
  const lines = cars.map(c => ({ pr: c.pr, note: 'sim' }));
  const train = await pickTrain({
    queue: { read: () => lines, take: () => {}, requeue: () => {} },
    resolve: async () => { setImmediate(beat); return { cars: [...cars], skipped: [] }; },
    runTrain: async () => { throw Error('not run'); }, ledger: () => {}, wait: async () => {},
  } as unknown as Parameters<typeof pickTrain>[0], parseLandTrainPolicy(loadLandTrainPolicyFile()), new Set([...peers.values()].flatMap(p => [...p.files!])), new Set(peers.keys()),
  undefined, undefined, undefined, false, peers);
  on = false;
  return { prs: train.map(c => c.pr).sort(), turns };
}
const pair = (a: Car, b: Car, git: ReturnType<typeof world>['git']) => landOverlap({ files: a.files!, head: a.head }, { files: b.files!, head: b.head }, git as never);

const CASES: Record<string, (x: ReturnType<typeof world>) => Promise<unknown>> = {
  // U1: inject the same overlap into the live serve intake, not the pick helper or a shadow calculation.
  'SERVE-INTAKE': async x => {
    const base = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const policy = { ...base, intake: { ...base.intake, workers: 2 }, train: { ...base.train, minCars: 1, maxCars: 4 } };
    const all = [x.type, ...x.cars, x.user];
    let lines: QueueLine[] = [{ pr: x.type.pr, note: 'sim' }], turns = 0, ticking = false, finished = false;
    const rides: number[][] = [], events: Record<string, unknown>[] = [];
    let release!: () => void;
    const firstRide = new Promise<void>(resolve => { release = resolve; });
    const beat = () => { if (ticking) { turns++; setImmediate(beat); } };
    const timeout = setTimeout(() => { finished = true; lines = []; ticking = false; release(); }, 3000);
    try {
      await serveQueue({
        queue: { read: () => lines.slice(), take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); } },
        resolve: async prs => ({ cars: all.filter(c => prs.includes(c.pr)), skipped: [] }),
        runTrain: async train => {
          rides.push(train.map(c => c.pr).sort((a, b) => a - b));
          if (rides.length === 1) {
            lines.push(...[...x.cars, x.user].map(c => ({ pr: c.pr, note: 'sim' })));
            ticking = true; setImmediate(beat); await firstRide;
          } else { ticking = false; finished = true; lines = []; release(); }
          return { ...emptyTrainResult(), status: 'done' };
        },
        ledger: e => { events.push(e); }, wait: () => new Promise(r => setImmediate(r)), stop: () => finished,
      }, policy);
    } finally { clearTimeout(timeout); ticking = false; }
    const skip = events.find(e => e.event === 'train.intake-skip' && Array.isArray(e.skipped)
      && e.skipped.some((s: { pr?: number; reason?: string }) => s.pr === x.user.pr && s.reason === 'busy-files'));
    return (JSON.stringify(rides) === '[[11],[1,2,3]]' && turns >= 3 && !!skip) || { rides, turns, events };
  },
  // other work gets the process between two questions, and the type's user still waits for the car that changes the type
  'PICK': async x => { const r = await pick([...x.cars, x.user], new Map([[11, x.type], [12, x.flying]]));
    return (r.prs.join() === '1,2,3' && r.turns >= 7) || r; },
  // edge: a car that departs while the questions are asked is asked too
  'JOINS-MEANWHILE': async x => { const peers = new Map([[12, x.flying]]); const r = await pick([...x.cars, x.user], peers, n => { if (n === 2) peers.set(11, x.type); });
    return r.prs.join() === '1,2,3' || r; },
  // edge: the car that overlapped leaves while the questions are asked. Its candidate is then asked against every other car, and each
  // of those questions too gives the process back first.
  'PEER-LEAVES': async x => {
    const others = [21, 22, 23].map(n => x.add(n, `src/away-${n}.ts`, `export const away = ${n}; // ${n}\n`)), peers = new Map([[11, x.type], [12, x.flying], ...others.map(c => [c.pr, c] as const)]);
    x.w.l(['fetch', '-q', 'origin']); const r = await pick([x.user, ...x.cars], peers, n => { if (n === 3) peers.delete(11); });
    const left = [...peers.values()].flatMap(p => [x.user, ...x.cars].map(c => pair(c, p, x.git))); return (r.prs.join() === '1,2,3,4' && r.turns >= 18 && left.length === 16 && x.count() === 0) || { r, reads: x.count() }; },
  // edge: the same two commits asked about a file and about a root it reads are two questions
  'OWN-AND-ROOTS': async x => {
    const ask = (file: string, root: string) => landOverlap({ files: [file], roots: [root], head: x.user.head }, { files: x.type.files!, head: x.type.head }, x.git as never).verdict;
    const own = ask('src/user.ts', 'src/base.ts'), root = ask('src/base.ts', 'src/user.ts'); return (own === 'overlapping' && root === 'disjoint') || { own, root }; },
  'ASKED-AGAIN': async x => { const first = pair(x.user, x.type, x.git), a = x.count(), again = pair(x.user, x.type, x.git), b = x.count();
    return (first.verdict === 'overlapping' && JSON.stringify(first) === JSON.stringify(again) && a > 0 && b === 0) || { first, a, b }; },
  // edge: the files could not be read: that is no answer, so it is asked again and never remembered
  'GIT-DOWN': async x => { x.down(true); const lost = pair(x.cars[0]!, x.flying, x.git).verdict; x.down(false); const now = pair(x.cars[0]!, x.flying, x.git).verdict;
    return (lost === 'touching' && now === 'disjoint') || { lost, now }; },
  // edge: a new head of the same PR is a new question
  'NEW-HEAD': async x => { const before = pair(x.cars[0]!, x.type, x.git).verdict;
    const head = x.w.onBranch('pr-1', { 'src/own-1.ts': "import type { Row } from './api.js';\nexport const own = (r: Row) => r.value;\n" }); x.w.l(['fetch', '-q', 'origin']);
    const after = pair({ ...x.cars[0]!, head }, x.type, x.git).verdict; return (before === 'disjoint' && after === 'overlapping') || { before, after }; },
};
export const CASE_NAMES = Object.keys(CASES);
export async function redOf(name: string): Promise<string | null> {
  const x = world();
  try { const r = await CASES[name]!(x); return r === true ? null : JSON.stringify(r); } finally { x.w.dispose(); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `LAND-OVERLAP-ASKS-ONCE-${name}`, title: `The train asks a pair of commits once and lets other work in between: ${name}`,
  async run() { const red = await redOf(name); return red ? simWorldFailure(red) : { ok: true }; },
}));
