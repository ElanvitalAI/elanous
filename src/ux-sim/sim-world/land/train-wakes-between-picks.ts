// TRAIN-WAKES-WHILE-IT-PICKS — 12-23 10:50 to 13:12 KST: 106 PRs stood aside for their cheap check, none was called back, while the train took
// PRs of a long queue without a pause. #51113 was GREEN again at 13:05:32 and never boarded.
// Real: serveQueue, pickTrain and the shipped policy. Given: the queue, what each PR changes, how each ride ends, and when a check ends.
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { greenMark, serveQueue, type ServeDeps, type TrainAsides } from '../../../land-graph/train/queue.js';
import { emptyTrainResult, type CheckResult, type CheckVerdict } from '../../../land-graph/train/body.js';
import { fastParts, withRatchets } from '../../../land-graph/train/fast-parts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface Line { pr: number; note: string }
interface Case {
  queue: number[]; rides: number; cars?: number; turns?: number; /** how many of the newest in a row · absent = as shipped */ fresh?: number; /** when the check of this PR ended, in minutes */ green?(pr: number): number;
  /** the first ride of this PR ends in «stands aside for its check» */ aside(pr: number): boolean;
  /** has the check of this PR ended after so many rides? */ ended(pr: number, rides: number): boolean;
  /** the value of this PR */ score?(pr: number): number; /** reading the PRs that stand aside fails */ unreadable?: boolean;
  /** p0 PRs · must-land PRs that come into the queue after the first ride */ p0?: number[]; must?: number[];
}
async function serve(c: Case): Promise<{ rides: number[][]; events: Record<string, unknown>[]; asides: TrainAsides[] }> {
  const base = parseLandTrainPolicy(loadLandTrainPolicyFile()), cars = c.cars ?? 1;
  const policy = { ...base, intake: { ...base.intake, workers: 2 },
    train: { ...base.train, maxCars: cars, minCars: cars, wokenInARow: c.turns ?? base.train.wokenInARow, freshFirst: c.fresh ?? base.train.freshFirst } } as LandTrainPolicy;
  let lines: Line[] = c.queue.map(pr => ({ pr, note: (c.p0?.includes(pr) ? 'p0' : 'sim') + (c.green ? greenMark(Date.UTC(2026, 11, 24, 0, c.green(pr))) : '') }));
  const rides: number[][] = [], events: Record<string, unknown>[] = [], asides: TrainAsides[] = [], away = new Set<number>(), done = new Set<number>();
  const car = (pr: number): Car => ({ pr, head: `h${pr}`, files: [`src/f${pr}.ts`], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true, leverage: { score: c.score?.(pr) ?? (pr >= 900 ? 50 : 1) } }) as unknown as Car;
  let ticks = 0;
  const over = () => rides.length >= c.rides;
  await serveQueue({
    queue: { read: () => lines.slice(), take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines = [...back.map(l => ({ pr: l.pr, note: l.note ?? '' })), ...lines]; } },
    resolve: async prs => {
      if (c.unreadable && prs.length && prs.every(pr => away.has(pr))) throw Error('GitHub cooldown');
      return over() ? { cars: [], skipped: [] } : { cars: prs.map(car), skipped: [] };
    },
    runTrain: async train => {
      const prs = train.map(x => x.pr); rides.push(prs);
      const aside = prs.filter(pr => c.aside(pr) && !done.has(pr)), landed = prs.filter(pr => !aside.includes(pr));
      for (const pr of aside) { away.add(pr); done.add(pr); }
      for (const pr of landed) away.delete(pr);
      if (rides.length === 1) for (const pr of c.must ?? []) lines.push({ pr, note: 'sim' });
      return { ...emptyTrainResult(), status: 'done', landed: landed.map(pr => ({ pr, head: `h${pr}`, train: 0, mergeSha: 'm' })), culprits: [], refused: [],
        sentBack: aside.map(pr => ({ pr, why: `job-${pr} queued`, park: { head: `h${pr}`, jobKey: `job-${pr}` } })) };
    },
    mustLandList: () => c.must ?? [],
    cheapPending: (key: string) => !c.ended(Number(key.slice(4)), rides.length),
    asides: (state: TrainAsides) => { asides.push(state); }, ledger: (e: Record<string, unknown>) => { events.push(e); }, wait: async () => { ticks++; }, stop: () => over() || ticks > 200,
  } satisfies ServeDeps, policy);
  return { rides, events, asides };
}
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

const CASES: Record<string, { title: string; run(): Promise<unknown> }> = {
  'LONG-QUEUE': { title: 'With 110 PRs in the queue, a PR whose check ends during the third ride boards the fourth', run: async () => {
    const r = await serve({ queue: [500, ...range(1, 110)], rides: 12, cars: 2, aside: pr => pr === 500, ended: (_pr, n) => n >= 3 });
    return (r.rides[0]!.includes(500) && r.rides[3]!.includes(500) && r.events.some(e => e.event === 'train.unpark' && e.pr === 500)
      && r.asides.some(a => !a.called && a.waiting[0]?.pr === 500) && !!r.asides.at(-1)!.called && !r.asides.at(-1)!.waiting.length) || { rides: r.rides, asides: r.asides }; } },
  'NOT-YET': { title: 'A PR whose check still runs is left where it is', run: async () => {
    const r = await serve({ queue: [500, ...range(1, 110)], rides: 12, cars: 2, aside: pr => pr === 500, ended: () => false });
    return (r.rides.flat().filter(pr => pr === 500).length === 1 && !r.events.some(e => e.event === 'train.unpark')
      && !r.asides.at(-1)!.called && r.asides.at(-1)!.waiting[0]?.pr === 500) || { rides: r.rides, asides: r.asides }; } },
  'ONE-IN-THREE': { title: 'When six PRs come back from their check together, every third place still goes to the PR that waits longest', run: async () => {
    // #900 to #905 have the higher value: each rides, stands aside, and all six checks end after the sixth ride. #1 to #6 are ordinary and older.
    const at = async (turns?: number) => {
      const r = await serve({ queue: [...range(900, 6), ...range(1, 6)], rides: 16, turns, aside: pr => pr >= 900, ended: (_pr, n) => n >= 6 }), seen = new Set<number>();
      const again = r.rides.map(([pr]) => { const second = seen.has(pr!); seen.add(pr!); return { pr: pr!, second }; }), last = again.map(x => x.second).lastIndexOf(true);
      return { rides: again.map(x => x.pr), woken: again.filter(x => x.second).length, between: again.slice(0, last).filter(x => x.pr < 900).map(x => x.pr), again };
    };
    const now = await at(), never = await at(1_000);
    const threeInARow = now.again.some((x, i) => x.second && now.again[i + 1]?.second && now.again[i + 2]?.second);
    return (now.woken === 6 && never.woken === 6 && !threeInARow && now.between.length >= 2 && now.between.every((pr, i) => pr === i + 1) && never.between.length < now.between.length) || { now, never }; } },
  'MUST-FIRST': { title: 'A woken p0 PR passes the other p0 PRs, and no must-land PR', run: async () => {
    const r = await serve({ queue: [700, 701, 702, ...range(1, 20)], p0: [700, 701, 702], must: [800, 801], rides: 6, aside: pr => pr === 700, ended: () => true });
    return r.rides.flat().join() === '700,800,801,700,701,702' || r.rides; } },
  'GATES-NOT-RUN': { title: 'A GREEN from before a new ratchet lands only when the ratchet was measured, also when the ride is red with the type error of main', run: async () => {
    const ride = async (gates: CheckVerdict, desk: CheckVerdict) => {
      let asked = 0; const part = (verdict: CheckVerdict): CheckResult => ({ verdict, detail: 'sim', signature: '"types"', failingFiles: ['src/main.ts'] });
      const result = await fastParts({ gates: async () => part(gates), types: async () => part('red'), now: () => 0 }, new Set(), 1000);
      return `${withRatchets(result, gates, () => { asked++; return { verdict: desk, detail: 'desk' }; }).detail} ${asked}`;
    };
    const got = [await ride('unmeasured', 'unmeasured'), await ride('unmeasured', 'red'), await ride('unmeasured', 'green'), await ride('green', 'red')];
    return JSON.stringify(got) === JSON.stringify(['desk 1', 'desk 1', 'sim 1', 'sim 0']) || got; } },
  'FRESH-FIRST': { title: 'The PRs that turned GREEN last ride first, every sixth place is the oldest one\'s, and must-land PRs pass them all', run: async () => {
    // #1 is the oldest GREEN. The place in the queue says nothing: the line of an old one is the last. The value of all is the same.
    const base = { queue: [...range(2, 109), 1], green: (pr: number) => pr, rides: 12, aside: () => false, ended: () => false };
    const now = (await serve(base)).rides.flat(), before = (await serve({ ...base, fresh: 0 })).rides.flat(), must = (await serve({ ...base, must: [800] })).rides.flat();
    return (now.join() === '110,109,108,107,106,1,105,104,103,102,101,2' && before.join() === range(2, 12).join() && must[1] === 800) || { now, before, must }; } },
  'OLDEST-KEEPS-ITS-PLACE': { title: 'Every PR that turned GREEN later is worth more: the sixth ride is the oldest one\'s all the same', run: async () => {
    const r = await serve({ queue: [...range(2, 109), 1], green: pr => pr, score: pr => pr, rides: 12, aside: () => false, ended: () => false });
    return (r.rides[5]?.join() === '1' && r.rides[11]?.join() === '2' && r.rides.filter(ride => ride[0]! > 90).length === 10) || r.rides; } },
  'WAKING-FAILS': { title: 'The PRs that stand aside cannot be read: the train goes on with the others, and says so', run: async () => {
    const r = await serve({ queue: [500, ...range(1, 110)], rides: 12, cars: 2, aside: pr => pr === 500, ended: () => true, unreadable: true });
    return (r.rides.length === 12 && new Set(r.rides.flat()).size === 24 && r.events.some(e => e.event === 'train.unpark-error')) || { rides: r.rides, events: r.events.slice(-5) }; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = async (name: string): Promise<string | null> => { const r = await CASES[name]!.run(); return r === true ? null : JSON.stringify(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `TRAIN-WAKES-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = await redOf(name); ctx.recorder.event('train-wakes', { ok: !red }); return red ? simWorldFailure('the rides differ', red) : { ok: true }; } }));
