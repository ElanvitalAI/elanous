// TRAIN-WAITS-OUT-GITHUB — 12-23 01:12–01:27Z: GitHub was closed for 15 minutes and a train sent all its cars back to the start.
// Real: the shipped train graph, its body and policy, the governor's cooldown file and its reader. Given: the cars, a virtual clock, GitHub.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cooldownPath } from '../../../kit/gh-governor/index.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { githubPauseMs } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000, START = Date.parse('2026-12-23T01:12:12.000Z'), PRS = [51011, 50765, 51128, 50783, 51113, 50696];
const sha = (n: number) => n.toString(16).padStart(40, '0');
interface World { /** minutes GitHub is closed, from the start or from the end of the check */ closed: number; after?: 'check'; /** reads fail on, without a cooldown */ broken?: boolean; stopAfterMin?: number;
  /** three failed reads after the check, then GitHub closes */ glitch?: boolean; /** cars in one train; GitHub closes during every check */ perTrain?: number }
async function run(root: string, w: World) {
  let clock = START, main = 1, checks = 0, until = 0, glitch = 0, lateReads = 0; const landed: number[] = [], rows: Record<string, unknown>[] = [], stop = new AbortController();
  const close = () => { until = clock + w.closed * MIN; const file = cooldownPath(root); mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ until, at: clock, durationSec: w.closed * 60, reason: 'GraphQL: API rate limit already exceeded for user ID 1.', firstHitBy: 'OP', label: 'pr close', hits: 1 })); };
  if (!w.after && !w.glitch) close();
  const ports: TrainPorts = {
    async main() { return sha(0xa000 + main); }, async build(_m, cars) { return { commit: sha(0xb000 + checks), merged: [...cars], conflicts: [] }; },
    async check() { checks++; clock += 5 * MIN; if (w.after === 'check' && (!until || w.perTrain)) close(); if (w.glitch && !until) glitch = clock + 130_000; return { verdict: 'green', detail: 'sim', signature: '' }; },
    async land(c) { landed.push(c.pr); return { landed: true, detail: 'sim', mergeSha: sha(0xa000 + ++main) }; },
    async verifyReceipt(c) { if (stop.signal.aborted) lateReads++; if (glitch && clock >= glitch) { glitch = 0; close(); return { reviewRequired: false, head: c.head, receipt: c.receipt }; }
      return clock < glitch || clock < until || (w.broken && until) ? { why: 'Pull request commit could not be verified', reboard: { to: null }, transient: true } : { reviewRequired: false, head: c.head, receipt: c.receipt }; },
    readPauseMs: () => githubPauseMs(root, clock),
    async wait(ms) { clock += ms; if (w.stopAfterMin && clock - START >= w.stopAfterMin * MIN) stop.abort(); }, now: () => clock, ledger: e => { rows.push(e); },
  };
  const cars: Car[] = PRS.map(pr => ({ pr, head: sha(pr), files: [`src/k/${pr}.ts`], changedLines: 40, priorRefusals: 0, receipt: `GREEN/${pr}` }));
  const shipped = parseLandTrainPolicy(readFileSync(join(policiesDir(), 'land-train.yaml'), 'utf8'));
  const r = await runLandTrain(cars, ports, w.perTrain ? { ...shipped, train: { ...shipped.train, maxCars: w.perTrain, minCars: 1, minCarsBacklog: 1 } } : shipped, { root, signal: stop.signal });
  const n = (event: string) => rows.filter(x => x.event === event).length;
  return { landed: landed.length, back: r.sentBack.length, checks, waits: n('train.read-pause'), retries: n('train.verify-retry'), lateReads, min: Math.round((clock - START) / MIN) };
}
const is = (got: object, want: object): string | null => { const g = JSON.stringify(got), w = JSON.stringify({ ...got, ...want }); return g === w ? null : g; };
const CASES: Record<string, [string, (root: string) => Promise<string | null>]> = {
  'GOES-ON-IN-PLACE': ['GitHub is closed for 14 minutes at the first read: one wait for all six cars, and all six land', async root => is(await run(root, { closed: 14 }), { landed: 6, back: 0, checks: 1, waits: 1, retries: 0 })],
  'AT-THE-MERGE': ['GitHub closes while the check runs: the train waits before the merge and lands on the same check', async root => is(await run(root, { closed: 15, after: 'check' }), { landed: 6, back: 0, checks: 1, waits: 1, retries: 0 })],
  'TOO-LONG': ['A pause past the limit of the policy: the cars go back as before', async root => is(await run(root, { closed: 60 }), { landed: 0, back: 6, waits: 0 })],
  'JUST-TOO-LONG': ['A pause of 21 minutes, one more than the policy waits: the re-reads bring what is left under the limit, and the cars still go back', async root => is(await run(root, { closed: 21 }), { landed: 0, back: 6, waits: 0, retries: 3 })],
  'STILL-UNREADABLE': ['The pause ends and the reads still fail: one round of re-reads for the whole train, then back, and never a landing without a read', async root => is(await run(root, { closed: 5, broken: true }), { landed: 0, back: 6, waits: 1, retries: 3 })],
  'RE-READS-SPENT-THEN-CLOSED': ['Three re-reads are spent on a short fault, then GitHub closes for 15 minutes: the train still waits for it', async root => is(await run(root, { closed: 15, glitch: true }), { landed: 6, back: 0, checks: 1, waits: 1, retries: 3 })],
  'EACH-TRAIN-WAITS': ['Two trains of one run each meet a 15-minute pause: the second one has its own wait', async root => is(await run(root, { closed: 15, after: 'check', perTrain: 3 }), { landed: 6, back: 0, checks: 2, waits: 2, retries: 0 })],
  'STOPPED-WHILE-WAITING': ['The train is told to stop while it waits: it reads and waits no more and lands nothing', async root => { const r = await run(root, { closed: 15, stopAfterMin: 3 }); return r.landed === 0 && r.min === 3 && r.retries === 0 && r.lateReads === 0 ? null : JSON.stringify(r); }],
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string, root: string): Promise<string | null> => CASES[name]![1](join(root, name));
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `TRAIN-WAITS-OUT-GITHUB-${name}`, title: CASES[name]![0],
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('train.read-pause', { ok: !red }); return red ? simWorldFailure(red) : { ok: true }; },
}));
