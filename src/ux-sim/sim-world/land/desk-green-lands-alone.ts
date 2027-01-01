// DESK-GREEN-LANDS-ALONE and ONLY-ITS-OWN-ARE-MEASURED. S: the system lands the PRs of its share. Q: on 12-24, in 47 minutes, it checked 20 times and landed
// nothing: every GREEN of the desk was measured once more on servers that gave no result, and three of the six it found GREEN were the hand line's. What may
// it skip? A: the second measurement of a young GREEN, and every measurement of a PR it may not land.
// TRAIN-MAIN-MOVED-ELSEWHERE: the merge put a PR back whenever main had moved at all (#53474), which it always has; now it asks where.
// Observation: `individual.check` with what was not measured; `train.parked` with the reason. Decision: the desk's receipt and its age; the door that lands.
// Recovery: an older GREEN is asked for again; a PR that is not ours waits and rides once the share reaches it. Hand-off: types and build to main's checks.
// Real: the live fast check, the desk's store, the serve loop, the door's words, the shipped policy. Given: the receipt's age, the queue, the share.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cheapChecks } from '../../../kit/gate-desk/cheap-check.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { deskAlone } from '../../../land-graph/train/fast-parts.js';
import { livePaths, livePorts, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { lastTimedParks, serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import { executeDirectLandGitFirst } from '../../../land-guard/direct-land-git.js';
import { notOurs, systemOwns } from '../../../land-graph/train/system-share.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40), MAIN = 'b'.repeat(40), OLDER = 'c'.repeat(40), MIN = 60_000;
const car = (pr: number): Car => ({ pr, head: HEAD, receipt: 'GREEN', files: [`src/own-${pr}.ts`], changedLines: 1, priorRefusals: 0, reviewCleared: true });

async function young(root: string, ageMin: number, on: string) {
  const state = join(root, `age-${ageMin}`); mkdirSync(state, { recursive: true });
  const store = liveDeskStore(state), kinds = loadJobKinds(), at = Date.now() - ageMin * MIN;
  cheapChecks(store, kinds, on, [{ pr: 1, head: HEAD }], at);
  const job = store.list('cheap-check-')[0]!, receiptPath = join(state, 'green.json'), ended = new Date(at).toISOString();
  writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head: HEAD, main: on, rc: 0, verdict: 'GREEN', failures: [] }));
  store.write({ ...job, status: 'done', endedAt: ended, updatedAt: ended, result: { rc: 0, receiptPath, outTail: '' } });
  const ports = livePorts(parseLandTrainPolicy(loadLandTrainPolicyFile()), { ...livePaths(), repo: state, stateRoot: state, ledgerFile: join(state, 'train.jsonl') }, () => {});
  const r = await ports.fast!.check('d'.repeat(40), MAIN, [car(1)], undefined);
  return { verdict: r.verdict, left: r.unmeasured ?? null, waits: Object.keys(r.waiting ?? {}) };
}

/** #175 is outside the share while it is off, #102 brings a kind a person lands, #103 cannot be read. The share then turns on. */
async function own() {
  let share = 60, round = 0; const lines: QueueLine[] = [175, 102, 103, 101].map(pr => ({ pr, note: 'sim' })), rides: number[][] = [], rows: Record<string, unknown>[] = [];
  const base = parseLandTrainPolicy(loadLandTrainPolicyFile()), policy = () => ({ ...base, systemSharePct: share });
  await serveQueue({
    queue: { read: () => [...lines], take: prs => { for (const pr of prs) { const i = lines.findIndex(l => l.pr === pr); if (i >= 0) lines.splice(i, 1); } }, requeue: back => { lines.unshift(...back); } },
    notOurs: c => c.pr === 103 ? 'the changed files of it cannot be read' : notOurs(c, c.pr === 175 && share < 100 ? 0 : share, () => c.pr === 102 ? ['protected'] : [], () => 1),
    resolve: async prs => ({ cars: prs.map(car), skipped: [] }), currentPolicy: policy,
    runTrain: async cars => { rides.push(cars.map(c => c.pr).sort()); return { ...emptyTrainResult(), status: 'done', landed: cars.map(c => ({ pr: c.pr, head: c.head, train: 0 })) }; },
    ledger: r => { rows.push(r); }, now: () => round * 30_000, wait: async () => { await new Promise(r => setTimeout(r, 1)); if (++round === 4) share = 100; }, stop: () => round >= 12,
  }, policy());
  const parked = [...new Set(rows.filter(r => r.event === 'train.parked').map(r => `${r.pr} ${String(r.why).split(':')[0]}`))].sort();
  return { rides, parked, left: lines.map(l => l.pr) };
}

/** LOOKS-AT-ITS-OWN: a look reads two PRs. While the share is off, three stand in front of two of the system and one that waits for a person. The worker is
 *  replaced: what it set aside stays aside for that head and is not even read. A new head of it, a read by DIRECTOR, and the hand line's PRs once the share is 100, are looked at. */
async function looks() {
  let share = 60, read = false; const base = parseLandTrainPolicy(loadLandTrainPolicyFile()), policy = { ...base, intake: { ...base.intake, window: 2 } }, heads = new Map([[102, HEAD]]), head = (pr: number) => heads.get(pr) ?? HEAD;
  const lines: QueueLine[] = [175, 176, 177, 102, 101, 103].map(pr => ({ pr, note: `p1 head=${head(pr).slice(0, 12)}` })), rows: Record<string, unknown>[] = [], out: Record<string, unknown> = {};
  const life = async (rounds = 6) => {
    let round = 0; const looked: number[][] = [], from = rows.length;
    await serveQueue({
      queue: { read: () => [...lines], take: prs => { for (const pr of prs) { const i = lines.findIndex(l => l.pr === pr); if (i >= 0) lines.splice(i, 1); } }, requeue: back => { lines.unshift(...back); } },
      notOurs: c => notOurs(c, [175, 176, 177].includes(c.pr) && share < 100 ? 0 : share, () => c.pr === 102 ? ['protected'] : [], () => 1), outside: pr => !systemOwns(pr, [175, 176, 177].includes(pr) && share < 100 ? 0 : share), recentTimedParks: () => lastTimedParks(rows.map(r => JSON.stringify(r)).join('\n')),
      resolve: async prs => { looked.push([...prs]); return { cars: prs.map(pr => ({ ...car(pr), head: head(pr) })), skipped: [] }; }, currentPolicy: () => ({ ...policy, systemSharePct: share }),
      headsNow: prs => new Map(prs.map(pr => [pr, head(pr)])), readNow: () => read,
      runTrain: async cars => ({ ...emptyTrainResult(), status: 'done', landed: cars.map(c => ({ pr: c.pr, head: c.head, train: 0 })) }),
      ledger: r => { rows.push({ at: new Date().toISOString(), ...r }); }, now: () => round * 30_000, wait: async () => { await new Promise(r => setTimeout(r, 1)); round++; }, stop: () => round >= rounds,
    }, { ...policy, systemSharePct: share });
    const mine = rows.slice(from); return { look: looked[0] ?? [], theirs: mine.filter(r => r.event === 'train.hand-line-waits').map(r => r.waiting), aside: mine.filter(r => r.event === 'train.parked').map(r => r.pr), rode: mine.filter(r => r.event === 'train.take').flatMap(r => r.prs as number[]) };
  };
  out.first = await life(); out.replaced = await life();
  heads.set(102, OLDER); lines[lines.findIndex(l => l.pr === 102)] = { pr: 102, note: `p1 head=${OLDER.slice(0, 12)}` }; out.newHead = await life();
  read = true; out.read = (await life()).look;
  share = 100; out.larger = (await life()).rode;
  return out;
}

/** HOLD-LIFTED-WAKES: 101 has a land hold and 103 a review that failed. Neither is read at each look; the hold is lifted in the fourth round and 101 rides then. */
async function lifted() {
  const base = parseLandTrainPolicy(loadLandTrainPolicyFile()), policy = { ...base, systemSharePct: 100 }, lines: QueueLine[] = [101, 103].map(pr => ({ pr, note: `p1 head=${HEAD.slice(0, 12)}` })), reads: Record<number, number[]> = { 101: [], 103: [] }, rode: string[] = [];
  let round = 0; const held = () => round < 3;
  await serveQueue({
    queue: { read: () => [...lines], take: prs => { for (const pr of prs) { const i = lines.findIndex(l => l.pr === pr); if (i >= 0) lines.splice(i, 1); } }, requeue: back => { lines.unshift(...back); } },
    resolve: async prs => { const on = prs.filter(pr => pr === 101 && !held()); for (const pr of prs) if (reads[pr]!.at(-1) !== round) reads[pr]!.push(round);
      return { cars: on.map(pr => ({ ...car(pr), head: HEAD })), skipped: prs.filter(pr => !on.includes(pr)).map(pr => ({ pr, why: pr === 101 ? 'held: hold by OP: read first' : 'review fail on this head', hold: { head: HEAD } })) }; },
    headsNow: prs => new Map(prs.map(pr => [pr, HEAD])), heldPrs: () => new Set(held() ? [101] : []), reviewSettled: pr => pr === 103,
    runTrain: async cars => { rode.push(`${cars.map(c => c.pr).join()} in round ${round}`); return { ...emptyTrainResult(), status: 'done', landed: cars.map(c => ({ pr: c.pr, head: c.head, train: 0 })) }; },
    ledger: () => {}, now: () => round * 30_000, wait: async () => { await new Promise(r => setTimeout(r, 1)); round++; }, stop: () => round >= 8,
  }, policy);
  return { held: reads[101], failed: reads[103], rode };
}

/** #53474: GREEN at 07:22, at the merge main had moved. `moved` = the files main changed meanwhile, null = git cannot say. */
function atTheMerge(root: string, moved: string[] | null, fromTrain = true) {
  mkdirSync(root, { recursive: true }); const lease = join(root, 'lease.json'); let writes = 0;
  writeFileSync(lease, JSON.stringify({ holder: 'sim-hq', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }));
  const r = executeDirectLandGitFirst({ repo: root, pr: 1, expectedHead: HEAD, snapshotRow: null, guardMain: OLDER, visit: 1, reguardMax: 2, fromTrain, subject: 'fix (#1)', body: 'b',
    hqDeps: { config: { hostName: 'sim-hq', standby: '' }, hostPath: join(root, 'host'), localPath: join(root, 'local.json'), store: fileLeaseStore(lease, () => 200), now: () => 200, log: () => {} },
    git: (_repo, args) => {
      const range = String(args.at(-1)), say = (stdout: string, ok = true) => ({ ok, status: ok ? 0 : 1, stdout, stderr: '' });
      if (args[0] === 'ls-remote') return say(`${HEAD}\trefs/pull/1/head\n`);
      if (args[0] === 'rev-parse') return say(`${MAIN}\n`);
      if (args[0] === 'merge-base') return say(`${OLDER}\n`);
      if (args[0] !== 'diff') return say('');
      return range.includes('...') ? say('src/own.ts\n') : moved ? say(`${moved.join('\n')}\n`) : say('', false);
    },
    gh: () => { writes++; return { ok: true, status: 0, stdout: 'merged', stderr: '' }; } });
  return `${r.outcome} ${writes}`;
}

const scene = (id: string, title: string, run: (root: string) => Promise<unknown>, want: unknown): SimWorldScenario => ({ id, title, async run(ctx) {
  const got = await run(join(ctx.universeRoot, id)); ctx.recorder.event('land.system-lane', { id, got });
  return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: `${id} differs`, diff: JSON.stringify({ got, want }) };
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('DESK-GREEN-LANDS-ALONE', 'One PR with a desk GREEN of ten minutes is not measured again; an older GREEN, two PRs or a new rule of main are', async root => {
    const green = { verdict: 'green' as const, detail: 'k', greenAt: 0 };
    return { now: await young(root, 10, MAIN), old: await young(root, 40, OLDER), two: deskAlone(green, 2, 0, MIN), newRule: deskAlone({ ...green, overRatchet: [1] }, 1, 0, MIN), off: deskAlone(green, 1, 0, 0) };
  }, { now: { verdict: 'green', left: 'types and build: left to the checks after landing', waits: [] }, old: { verdict: 'unmeasured', left: null, waits: ['1'] }, two: null, newRule: null, off: null }),
  scene('ONLY-ITS-OWN-ARE-MEASURED', 'A PR the system may not land takes no check and waits; one it cannot read goes on; the share reaches the first one and it rides', () => own(),
    { rides: [[101, 103], [175]], parked: ['102 person', '175 shadow'], left: [102] }),
  scene('LOOKS-AT-ITS-OWN', 'The hand line\'s PRs take no place in a look and one row names them, and what waits for a person is not looked at again by the next worker', () => looks(),
    { first: { look: [102, 101], theirs: [[175, 176, 177]], aside: [102], rode: [101, 103] }, replaced: { look: [], theirs: [[175, 176, 177]], aside: [], rode: [] }, newHead: { look: [102], theirs: [[175, 176, 177]], aside: [102], rode: [] }, read: [102], larger: [175, 176, 177] }),
  scene('HOLD-LIFTED-WAKES', 'A PR behind a hold is read when the hold is lifted and rides at once; one whose review failed is read once more, not at each look', () => lifted(),
    { held: [0, 3], failed: [0, 1], rode: ['101 in round 3'] }),
  scene('TRAIN-MAIN-MOVED-ELSEWHERE', 'At the merge main has moved: on other files the PR of the train lands, on its own file or unreadable it is measured again', async root =>
    [['src/other.ts'], ['src/other.ts', 'src/own.ts'], null].map((moved, i) => atTheMerge(join(root, String(i)), moved)), ['landed 1', 'requeue 0', 'requeue 0']),
];
