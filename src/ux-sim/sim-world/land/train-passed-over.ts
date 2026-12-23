// TRAIN-PASSED-OVER-GOES-FIRST — 12-23: 127 PRs were put back three times or more for a file they share with another car, one of them 122
// times. A PR of two files stands back while either file rides, and a newcomer took the free one at every pick.
// Real: pickTrain and the shipped policy. Given: the queue, what each PR changes, and when a train ends.
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { pickTrain } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Q = { pr: number; files: string[]; note?: string; score?: number; head?: string; top?: boolean };
function world(off = false, window?: number) {
  const p = parseLandTrainPolicy(loadLandTrainPolicyFile()), max = p.train.passedOverMax, policy = { ...p, intake: { ...p.intake, ...(window ? { window } : {}) }, train: { ...p.train, passedOverMax: off ? undefined : max } } as { -readonly [K in keyof LandTrainPolicy]: LandTrainPolicy[K] };
  const lines: Q[] = [], flying = new Map<number, Car>(), skips: { pr: number; reason?: string; with?: number[] }[] = [];
  const queue = { read: () => lines.map(q => ({ pr: q.pr, note: q.note ?? 'sim' })), take: (prs: number[]) => { for (const pr of prs) lines.splice(lines.findIndex(q => q.pr === pr), 1); }, requeue: () => {} };
  const car = (q: Q): Car => ({ pr: q.pr, head: q.head ?? `h${q.pr}`, files: q.files, receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true, ...(q.score ? { leverage: { score: q.score, ...(q.top ? { p0: true } : {}) } } : {}) } as unknown as Car);
  const pick = async (): Promise<number[]> => {
    const train = await pickTrain({ queue, resolve: async (prs: number[]) => ({ cars: lines.filter(q => prs.includes(q.pr)).map(car), skipped: [] }), runTrain: async () => { throw Error('not run'); }, wait: async () => {},
      ledger: (r: { event: string; skipped?: typeof skips }) => { if (r.event === 'train.intake-skip') skips.push(...r.skipped!); } } as unknown as Parameters<typeof pickTrain>[0],
    policy, new Set([...flying.values()].flatMap(c => [...c.files!])), new Set(flying.keys()), undefined, undefined, undefined, false, flying);
    for (const c of train) flying.set(c.pr, c);
    return train.map(c => c.pr);
  };
  return { lines, skips, pick, rule: (on: boolean) => { policy.train = { ...policy.train, passedOverMax: on ? max : undefined }; }, end: (...prs: number[]) => prs.forEach(pr => flying.delete(pr)), fly: (q: Q) => flying.set(q.pr, car(q)) };
}
/** #1 changes x and y. One of them always rides; at each pick a newcomer waits that needs the other. Which pick took #1? */
async function twoFiles(o: { off?: boolean; p0?: boolean; newHead?: number; picks?: number } = {}) {
  const w = world(o.off); w.fly({ pr: 100, files: ['src/x.ts'] }); w.lines.push({ pr: 1, files: ['src/x.ts', 'src/y.ts'] });
  let riding = 100; const boarded: number[][] = [];
  for (let n = 1; n <= (o.picks ?? 8); n++) {
    if (o.newHead === n) w.lines[0]!.head = 'fixed';
    const next = 100 + n; w.lines.push({ pr: next, files: [n % 2 ? 'src/y.ts' : 'src/x.ts'], ...(o.p0 ? { note: 'p0 sim' } : {}) }, { pr: 200 + n, files: [`src/own-${n}.ts`] });
    const train = await w.pick(); boarded.push(train);
    if (train.includes(1)) return { at: n, boarded, skips: w.skips };
    w.end(riding, ...train.filter(p => p >= 200)); if (train.includes(next)) riding = next;
  }
  return { at: null, boarded, skips: w.skips };
}
const CASES: Record<string, { title: string; run(): Promise<unknown> }> = {
  'TWO-FILES': { title: 'A PR of two files that a newcomer keeps passing gets its files at the fourth pick and rides at the fifth', run: async () => {
    const now = await twoFiles(), before = await twoFiles({ off: true });
    return (now.at === 5 && before.at === null && now.skips.some(s => s.pr === 104 && s.reason === 'waits-its-turn' && s.with?.[0] === 1)) || { now, before }; } },
  'OTHERS-RIDE': { title: 'While it waits for its files, every PR that shares none of them still boards at its first pick', run: async () => {
    const r = await twoFiles(); return r.boarded.every((t, i) => t.includes(201 + i)) || r; } },
  'MUST-GOES-ON': { title: 'A PR of the first rank does not wait for it', run: async () => {
    const r = await twoFiles({ p0: true }); return r.boarded.every((t, i) => t.includes(101 + i)) || r; } },
  'NEW-HEAD': { title: 'A new head is another change and starts to count again', run: async () => {
    const r = await twoFiles({ newHead: 4 }); return r.at === 8 || r; } },
  'TIE': { title: 'Two PRs put back as often: the earlier one keeps its files, the other one does not take them', run: async () => {
    const w = world(); w.fly({ pr: 100, files: ['src/x.ts'] }); w.fly({ pr: 101, files: ['src/z.ts'] }); w.lines.push({ pr: 1, files: ['src/x.ts', 'src/y.ts'] }, { pr: 2, files: ['src/y.ts', 'src/z.ts'] });
    for (let n = 0; n < 3; n++) await w.pick();
    w.end(101); const early = await w.pick(); w.end(100); const then = await w.pick(); return (!early.includes(2) && then.includes(1) && !then.includes(2)) || { early, then }; } },
  'NEXT-WINDOW': { title: 'The PR waits in the first window with nothing to board there: a PR of the next window does not take its files, and one that shares none boards', run: async () => {
    const w = world(false, 1); w.fly({ pr: 100, files: ['src/x.ts'] }); w.lines.push({ pr: 1, files: ['src/x.ts', 'src/y.ts'] });
    for (let n = 0; n < 3; n++) await w.pick();
    w.lines.push({ pr: 2, files: ['src/y.ts'] }, { pr: 3, files: ['src/own.ts'] }); const took = await w.pick(); return JSON.stringify(took) === '[3]' || took; } },
  'TOP-BY-VALUE': { title: 'A PR that is of the first rank by its value, not by its queue line, does not wait and is not moved back', run: async () => {
    const w = world(); w.fly({ pr: 100, files: ['src/x.ts'] }); w.lines.push({ pr: 1, files: ['src/x.ts', 'src/y.ts'] });
    for (let n = 0; n < 3; n++) await w.pick();
    w.lines.push({ pr: 2, files: ['src/y.ts'], score: 5, top: true }); const took = await w.pick(); return took.includes(2) || took; } },
  'STACKED-CHILD': { title: 'A stacked child that loses its place three times leads the next train, right behind its parent', run: async () => {
    const w = world(); const took: number[][] = [];
    for (let n = 1; n <= 4; n++) { if (n === 1) w.lines.push({ pr: 1, files: ['src/p.ts'] }, { pr: 2, files: ['src/p.ts', 'src/x.ts'], note: 'stack-parent:#1 sim' });
      w.lines.push({ pr: 100 + n, files: ['src/x.ts'], score: 50 }); if (!w.lines.some(q => q.pr === 1)) w.lines.unshift({ pr: 1, files: ['src/p.ts'] });
      const t = await w.pick(); took.push(t); w.end(...t); }
    return (JSON.stringify(took.map(t => t.includes(2))) === '[false,false,false,true]' && took[3]!.indexOf(1) === took[3]!.indexOf(2) - 1) || took; } },
  'OFF-AND-ON': { title: 'The rule is turned off and on again: it starts to count again', run: async () => {
    const w = world(); w.fly({ pr: 100, files: ['src/x.ts'] }); w.lines.push({ pr: 1, files: ['src/x.ts', 'src/y.ts'] });
    for (let n = 0; n < 3; n++) await w.pick();
    w.rule(false); await w.pick(); w.rule(true); w.lines.push({ pr: 2, files: ['src/y.ts'] }); const took = await w.pick(); return took.includes(2) || took; } },
  'SAME-TRAIN': { title: 'A PR that loses its place in the train to PRs of a higher score leads the train at the fourth pick', run: async () => {
    const w = world(); w.lines.push({ pr: 1, files: ['src/x.ts'] }); const took: number[][] = [];
    for (let n = 1; n <= 4; n++) { w.lines.push({ pr: 100 + n, files: ['src/x.ts'], score: 50 }); const t = await w.pick(); took.push(t); w.end(...t); }
    return JSON.stringify(took.map(t => t.includes(1))) === '[false,false,false,true]' || took; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = async (name: string): Promise<string | null> => { const r = await CASES[name]!.run(); return r === true ? null : JSON.stringify(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `TRAIN-PASSED-OVER-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = await redOf(name); ctx.recorder.event('train-passed-over', { ok: !red }); return red ? simWorldFailure('the picks differ', red) : { ok: true }; } }));
