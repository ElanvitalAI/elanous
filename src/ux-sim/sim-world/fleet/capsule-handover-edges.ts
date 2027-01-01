// CAPSULE-HANDOVER-EDGES: a goal changes hosts while its work is in flight. The conductor's place, harvest, checkpoint and ship nodes,
// the checkpoint snapshot, HQ's store and every git repository are real; hosts, silence and the clock are synthetic.
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCheckpoint, nodeHarvest, nodePlace, readCheckpointState, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, snapshotCheckpoint, spotCheckpointPolicyPath, type SpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

const GOAL = 'HANDOVER-CELL', T0 = Date.parse('2026-12-22T00:00:00Z');
const ID = ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Hosts a, b and c with their own checkouts, and an HQ that only reaches them over git. Local and preemptible hosts behave alike here. */
function world(root: string, preemptible: boolean) {
  const origin = join(root, 'origin.git'), seed = join(root, 'seed'), store = join(root, 'store'), dir = join(root, 'conductor');
  for (const d of [origin, seed, dir]) mkdirSync(d, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main'); git(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'README.md'), 'base\n'); git(seed, 'add', '-A'); git(seed, 'commit', '-qm', 'base'); git(seed, 'push', '-q', origin, 'main');
  const repo = (h: string) => join(root, h);
  for (const h of ['a', 'b', 'c', 'hq']) execFileSync('git', ['clone', '-q', origin, repo(h)], { stdio: 'ignore' });
  const shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const checkpoint: SpotCheckpointPolicy = { ...shipped, hq: { ...shipped.hq, store } };
  const live = { policy: checkpoint, storeAbs: store, remoteRepo: '~/fleet-repo', url: repo };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals: { [GOAL]: { id: GOAL, title: GOAL, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0',
    done: '', why: '', route: 'goal', status: 'verified', attempts: 0, at: new Date(T0).toISOString(), triedHosts: [], goal: `# ${GOAL} — make the parts\n\nMake the parts.` } } }));
  const launches: Array<{ host: string; batch: string; goal: string }> = [], shippedFrom: string[] = [];
  const dead = new Set<string>(), finished = new Map<string, string>();
  let up = ['a'], minute = 0, waited = 0, forged = false;
  const ports = {
    boards: () => ['sim'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
    hosts: (purpose: string) => purpose === 'ta-launch' ? up : [], accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, batch: string, goals: readonly BatchGoalRow[]) => { launches.push({ host, batch, goal: goals[0]!.goal }); return { ok: true, detail: 'launched' }; },
    readBatch: (host: string, batch: string) => dead.has(host) ? { unreachable: 'ssh: connection timed out' } : finished.get(`${host}/${batch}`) ?? null,
    pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => true, mail: () => false,
    preemptible: () => preemptible, goingAway: () => false,
    shipToHq: (row: { host: string }) => { shippedFrom.push(row.host); return { ok: true, pr: 100 + shippedFrom.length, head: 'a'.repeat(40) }; },
    fetchCheckpoints: (h: string) => dead.has(h) ? { ok: false as const, detail: 'timed out' } : liveFetchCheckpoints(h, { ...live, objectsFromAbs: repo('hq') }),
    seedResume: (h: string, row: Parameters<NonNullable<ConductorPorts['seedResume']>>[1]) => liveSeedResume(h, forged ? { ...row, head: 'f'.repeat(40) } : row, live),
  } as unknown as ConductorPorts;
  const deps = (): ConductorDeps => ({ now: new Date(T0 + (minute + waited) * 60_000), dir, runId: 'sim', policy: loadFleetConductorPolicy(), ports, checkpoint });
  return { launches, shippedFrom,
    wait(m: number) { waited += m; }, at(m: number, hosts = up) { minute = m; up = hosts; }, die: (h: string) => dead.add(h), revive: (h: string) => dead.delete(h), forge: () => { forged = true; },
    place: () => nodePlace(deps()), harvest: async () => { nodeHarvest(deps()); await nodeShipRound(deps()); }, pull: () => nodeCheckpoint(deps()),
    goal: () => readLedger(deps()).goals[GOAL]!, checkpointHost: () => readCheckpointState({ dir }).goals[GOAL]?.host,
    events: () => existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string }).map(e => e.kind) : [],
    /** The body of the newest launch on `h` starts as its goal text says, writes one part, and names it in a checkpoint. */
    work(h: string, part: string) {
      const l = launches.filter(x => x.host === h).at(-1)!, cwd = join(root, `body-${l.batch}`);
      if (!existsSync(cwd)) {
        git(repo(h), 'worktree', 'add', '--detach', '-q', cwd, 'origin/main');
        const from = /`git merge --ff-only ([0-9a-f]{40})`/.exec(l.goal)?.[1];
        if (from) git(cwd, 'merge', '-q', '--ff-only', from);
      }
      writeFileSync(join(cwd, part), part);
      snapshotCheckpoint({ goalId: GOAL, baseSha: git(cwd, 'merge-base', 'HEAD', 'origin/main'), reason: 'interval', refPrefix: checkpoint.capsule.refPrefix,
        git: (args, env = {}) => execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }), tmpIndex: join(root, `index-${l.batch}`), force: true });
      return git(cwd, 'ls-files', '-co').split('\n').filter(f => f !== 'README.md').sort();
    },
    finish(h: string) {
      const l = launches.filter(x => x.host === h).at(-1)!;
      finished.set(`${h}/${l.batch}`, JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: GOAL, state: 'done', summary: `CAPSULE_SHIP ${GOAL} branch=capsule/${l.batch} head=cccccccccccccccccccccccccccccccccccccccc` }] }));
    } };
}
type World = ReturnType<typeof world>;
/** `h` goes silent without a notice, long enough for the conductor to call its batch lost: nobody confirms that the old body stopped, so
 *  a new one waits as long as a body of an old build may run (BODY-LEASE). */
async function lose(w: World, h: string, from: number) { w.die(h); w.wait(loadFleetConductorPolicy().placement.bodyLease!.oldBuildMin); for (let i = 0; i < 4; i++) { w.at(from + i * 10); await w.harvest(); } }
const count = (w: World, kind: string) => w.events().filter(k => k === kind).length;

const scenes: ReadonlyArray<{ id: string; title: string; run: (root: string) => Promise<{ got: unknown; want: unknown }> }> = [{
  id: 'CAPSULE-HANDOVER-NO-NOTICE', title: 'A host dies without a notice and the next host continues from the last checkpoint',
  async run(root) {
    const w = world(root, true); w.place(); w.work('a', 'one'); w.at(3); w.pull();
    await lose(w, 'a', 10); w.at(50, ['b']); w.place(); const files = w.work('b', 'two');
    return { got: { files, launches: w.launches.map(l => l.host), attempts: w.goal().attempts, why: [count(w, 'batch-lost'), count(w, 'resume-seeded')] },
      want: { files: ['one', 'two'], launches: ['a', 'b'], attempts: 0, why: [1, 1] } };
  },
}, {
  id: 'CAPSULE-HANDOVER-TWICE', title: 'Two handovers in a row keep the work of both earlier bodies',
  async run(root) {
    const w = world(root, true); w.place(); w.work('a', 'one'); w.at(3); w.pull();
    await lose(w, 'a', 10); w.at(50, ['b']); w.place(); w.work('b', 'two'); w.at(53); w.pull();
    await lose(w, 'b', 60); w.at(100, ['c']); w.place(); const files = w.work('c', 'three'); w.finish('c'); w.at(110); await w.harvest();
    return { got: { files, launches: w.launches.map(l => l.host), shipped: w.shippedFrom, attempts: w.goal().attempts },
      want: { files: ['one', 'three', 'two'], launches: ['a', 'b', 'c'], shipped: ['c'], attempts: 0 } };
  },
}, {
  id: 'CAPSULE-HANDOVER-OLD-BODY-RETURNS', title: 'The first host comes back and finishes after the goal moved: one body delivers, one pull request',
  async run(root) {
    const w = world(root, true); w.place(); w.work('a', 'one'); w.at(3); w.pull();
    await lose(w, 'a', 10); w.at(50, ['b']); w.place(); w.work('b', 'two');
    w.revive('a'); w.finish('a'); w.at(60, ['a', 'b']); await w.harvest(); w.pull(); w.place();
    const during = { host: w.goal().host, status: w.goal().status, checkpoint: w.checkpointHost() };
    w.finish('b'); w.at(70); await w.harvest(); w.place();
    return { got: { during, shipped: w.shippedFrom, launches: w.launches.map(l => l.host) },
      want: { during: { host: 'b', status: 'placed', checkpoint: 'b' }, shipped: ['b'], launches: ['a', 'b'] } };
  },
}, {
  id: 'CAPSULE-HANDOVER-BROKEN-CHECKPOINT', title: 'A checkpoint HQ cannot hand over does not hold its goal forever',
  async run(root) {
    const w = world(root, true); w.place(); w.work('a', 'one'); w.at(3); w.pull(); w.forge();
    await lose(w, 'a', 10); for (let i = 0; i < 6; i++) { w.at(50 + i * 10, ['b']); w.place(); }
    const text = w.launches.at(-1)!.goal;
    return { got: { launches: w.launches.map(l => l.host), resumes: text.includes('RESUME FROM CHECKPOINT'), gaveUp: count(w, 'resume-abandoned') },
      want: { launches: ['a', 'b'], resumes: false, gaveUp: 1 } };
  },
}, {
  id: 'CAPSULE-HANDOVER-FIXED-HOST', title: 'A host nobody may take back can still die: its work is on HQ too',
  async run(root) {
    const w = world(root, false); w.place(); w.work('a', 'one'); w.at(3); w.pull();
    await lose(w, 'a', 10); w.at(50, ['b']); w.place(); const files = w.work('b', 'two');
    return { got: { files, launches: w.launches.map(l => l.host) }, want: { files: ['one', 'two'], launches: ['a', 'b'] } };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(s => ({ id: s.id, title: s.title, async run(ctx) {
  const { got, want } = await s.run(ctx.universeRoot); ctx.recorder.event('capsule.handover', { got });
  return JSON.stringify(got) === JSON.stringify(want) ? { ok: true as const } : { ok: false as const, reason: s.title, diff: JSON.stringify({ got, want }) };
} }));
