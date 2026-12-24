// UNREAD-IS-NOT-OVERLAP — 12-24 08:38–08:47 KST: one PR in flight emptied eight windows, and PRs that share no file waited for one another at every pick. One file
// of main had imported a file that was not there, for 77 minutes, and a PR cut in those minutes was «unread» against all others.
// Real: the overlap judgement, git over a small repository, pickTrain, the shipped policies. Given: the queue file, the resolve, which lane chooses.
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { landOverlap } from '../../../kit/land-overlap/index.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { pickTrain } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

/** 1, 2: their own file. 3: the file of 2. 4: imports what 1 changes. 5: writes an import of a file that is not there. */
function world() {
  const w = new GitWorld({ 'src/broken.ts': "import './not-there.js';\n", 'src/a.ts': 'export type A = { value: number };\n', 'src/b.ts': 'export const b = 1;\n', 'src/c.ts': 'export {};\n', 'src/d.ts': 'export {};\n' });
  const add = (pr: number, file: string, text: string): Car => ({ pr, head: w.onBranch(`pr-${pr}`, { [file]: text }, `pr ${pr}`, 'main'), repo: w.land, files: [file], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true } as Car);
  const cars = [add(1, 'src/a.ts', 'export type A = { value: string };\n'), add(2, 'src/b.ts', 'export const b = 2;\n'), add(3, 'src/b.ts', 'export const b = 3;\n'),
    add(4, 'src/c.ts', "import type { A } from './a.js';\nexport const c = (x: A) => x.value;\n"), add(5, 'src/d.ts', "import './gone.js';\n")];
  w.l(['fetch', '-q', 'origin']);
  const verdict = (a: number, b: number) => landOverlap({ files: cars[a - 1]!.files!, head: cars[a - 1]!.head }, { files: cars[b - 1]!.files!, head: cars[b - 1]!.head }, ((args: string[], o?: { input: string }) => w.landRun([...args], o)) as never).verdict;
  return { w, cars, verdict };
}
async function pick(cars: readonly Car[], o: { alone?: boolean; off?: boolean; flying?: Car } = {}) {
  const lines = cars.map(c => ({ pr: c.pr, note: 'sim' })), rows: Record<string, any>[] = [], base = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const policy = o.off ? { ...base, individual: { ...base.individual!, unreadRides: false } } : base, peers = new Map(o.flying ? [[o.flying.pr, o.flying]] : []);
  const train = await pickTrain({
    queue: { read: () => lines, take: () => {}, requeue: () => {} }, resolve: async () => ({ cars: [...cars], skipped: [] }), runTrain: async () => { throw Error('not run'); },
    ledger: (r: Record<string, unknown>) => { rows.push(r); }, wait: async () => {},
  } as unknown as Parameters<typeof pickTrain>[0], policy, new Set([...peers.values()].flatMap(p => [...p.files!])), new Set(peers.keys()), undefined, undefined, undefined, false, peers, o.alone ? free => free.filter(() => true) : undefined);
  return { took: train.map(c => c.pr).sort().join(), unread: rows.filter(r => r.event === 'train.overlap-unread').flatMap(r => r.rides), left: rows.filter(r => r.event === 'train.intake-skip').flatMap(r => r.skipped).map((s: any) => `${s.pr} ${s.reason} ${s.with ?? ''} ${s.why.includes('could not be read') ? 'unread' : 'read'}`) };
}
async function run() {
  const x = world(), [one, two, three, four, five] = x.cars as [Car, Car, Car, Car, Car];
  try {
    return {
      // the import that is broken in main ties nobody together; a file or a type in common still does
      strangers: x.verdict(1, 2), sameFile: x.verdict(2, 3), imports: x.verdict(4, 1), mainBroken: await pick([one, two]),
      // the one that writes a broken import itself is unread: alone it may ride beside others, in a bundle it may not
      ownBroken: x.verdict(5, 1), alone: await pick([one, five, two, three, four], { alone: true }), bundle: await pick([one, five, two]), off: await pick([one, five, two], { alone: true, off: true }),
      // whoever empties a window is named, with what could not be read
      emptied: await pick([five], { flying: one }), emptiedByFile: await pick([three], { flying: two }),
    };
  } finally { x.w.dispose(); }
}
const WANT = {
  strangers: 'disjoint', sameFile: 'overlapping', imports: 'overlapping', mainBroken: { took: '1,2', unread: [], left: [] },
  ownBroken: 'touching', alone: { took: '1,2,5', unread: [{ pr: 5, with: [1] }, { pr: 2, with: [5] }], left: ['3 overlap 2 read', '4 overlap 1 read'] },
  bundle: { took: '1,2', unread: [], left: ['5 overlap 1 read'] }, off: { took: '1,2', unread: [], left: ['5 overlap 1 read'] },
  emptied: { took: '', unread: [], left: ['5 busy-files 1 unread'] }, emptiedByFile: { took: '', unread: [], left: ['3 busy-files 2 read'] },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'UNREAD-IS-NOT-OVERLAP', title: 'A broken import of main ties no two PRs together, and an overlap that could not be read holds nobody who is checked alone', async run(ctx) {
  const got = await run(); ctx.recorder.event('land.unread-overlap', got);
  return JSON.stringify(got) === JSON.stringify(WANT) ? { ok: true } : { ok: false, reason: 'the wrong PRs waited or rode', diff: JSON.stringify({ got, want: WANT }) };
} }];
