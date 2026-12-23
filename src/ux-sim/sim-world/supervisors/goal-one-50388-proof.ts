// GOAL-ONE-50388-PROOF — liveSeedResume preserves checkpoint on rev-list timeout or unreadable base
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCheckpoint, nodeHarvest, nodePlace, readCheckpointState, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, snapshotCheckpoint, spotCheckpointPolicyPath, type SpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOAL = 'ONE-50388-CELL';
const T0 = Date.parse('2026-12-23T00:00:00Z');
const ID = ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setupWorld(root: string, name: string) {
  const baseDir = join(root, name);
  const origin = join(baseDir, 'origin.git'), seed = join(baseDir, 'seed'), store = join(baseDir, 'store'), dir = join(baseDir, 'conductor');
  for (const d of [origin, seed, dir]) mkdirSync(d, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'README.md'), 'base\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'base');
  git(seed, 'push', '-q', origin, 'main');
  const repo = (h: string) => join(baseDir, h);
  for (const h of ['a', 'b', 'hq']) execFileSync('git', ['clone', '-q', origin, repo(h)], { stdio: 'ignore' });
  const shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const checkpoint: SpotCheckpointPolicy = { ...shipped, hq: { ...shipped.hq, store } };
  const launches: Array<{ host: string; batch: string; goal: string }> = [];
  const dead = new Set<string>();
  let up = ['a'], minute = 0, waited = 0, pushBlocked = false;
  const live = { policy: checkpoint, storeAbs: store, remoteRepo: '~/fleet-repo', url: (h: string) => (pushBlocked ? join(baseDir, 'unreachable-remote') : repo(h)) };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    batches: {}, pregates: {},
    goals: { [GOAL]: { id: GOAL, title: GOAL, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: '', why: '', route: 'goal', status: 'verified', attempts: 0, at: new Date(T0).toISOString(), triedHosts: [], goal: `${GOAL}: make the parts.` } },
  }));
  const ports = {
    boards: () => ['sim'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
    hosts: (purpose: string) => (purpose === 'ta-launch' ? up : []), accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, batch: string, goals: readonly BatchGoalRow[]) => { launches.push({ host, batch, goal: goals[0]!.goal }); return { ok: true, detail: 'launched' }; },
    readBatch: (host: string) => (dead.has(host) ? { unreachable: 'ssh: connection timed out' } : null),
    pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => true, mail: () => false,
    preemptible: () => true, goingAway: () => false,
    fetchCheckpoints: (h: string) => (dead.has(h) ? { ok: false as const, detail: 'timed out' } : liveFetchCheckpoints(h, { ...live, objectsFromAbs: repo('hq') })),
    seedResume: (h: string, row: Parameters<NonNullable<ConductorPorts['seedResume']>>[1]) => liveSeedResume(h, row, live),
  } as unknown as ConductorPorts;
  const deps = (): ConductorDeps => ({ now: new Date(T0 + (minute + waited) * 60_000), dir, runId: 'sim', policy: loadFleetConductorPolicy(), ports, checkpoint });
  const loseA = () => {
    dead.add('a');
    waited += loadFleetConductorPolicy().placement.bodyLease!.oldBuildMin;
    for (let i = 0; i < 4; i++) { minute = 10 + i * 10; nodeHarvest(deps()); }
  };
  const work = (h: string, part: string) => {
    const l = launches.filter(x => x.host === h).at(-1)!, cwd = join(baseDir, `body-${l.batch}`);
    if (!existsSync(cwd)) {
      git(repo(h), 'worktree', 'add', '--detach', '-q', cwd, 'origin/main');
      const from = /`git merge --ff-only ([0-9a-f]{40})`/.exec(l.goal)?.[1];
      if (from) git(cwd, 'merge', '-q', '--ff-only', from);
    }
    writeFileSync(join(cwd, part), part);
    snapshotCheckpoint({
      goalId: GOAL, baseSha: git(cwd, 'merge-base', 'HEAD', 'origin/main'), reason: 'interval', refPrefix: checkpoint.capsule.refPrefix,
      git: (args, env = {}) => execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }),
      tmpIndex: join(baseDir, `index-${l.batch}`), force: true,
    });
    return git(cwd, 'ls-files', '-co').split('\n').filter(f => f !== 'README.md').sort();
  };
  return {
    baseDir, dir, store, repo, live, launches, checkpoint,
    at(m: number, hosts = up) { minute = m; up = hosts; },
    setPushBlocked(v: boolean) { pushBlocked = v; },
    place: () => nodePlace(deps()),
    pull: () => nodeCheckpoint(deps()),
    loseA,
    work,
    events: () => (existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { kind: string }).kind) : []),
    hasCheckpoint: () => Boolean(readCheckpointState({ dir }).goals[GOAL]),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-50388-PROOF',
    title: 'liveSeedResume preserves checkpoint on rev-list timeout or unreadable base',
    async run(ctx) {
      // 1. Unreadable ck.base while push fails: checkpoint must be preserved and retried when push recovers.
      const w1 = setupWorld(ctx.universeRoot, 'unreadable-base');
      w1.place();
      w1.work('a', 'one');
      w1.at(3);
      w1.pull();
      w1.loseA();
      const ckPath = join(w1.dir, 'checkpoints.json');
      const ckState = JSON.parse(readFileSync(ckPath, 'utf8')) as { goals: Record<string, { base: string | null }> };
      ckState.goals[GOAL]!.base = 'e'.repeat(40);
      writeFileSync(ckPath, JSON.stringify(ckState));
      w1.setPushBlocked(true);
      w1.at(50, ['b']);
      w1.place();
      const preservedAfterBadBase = w1.hasCheckpoint();
      const eventsAfterBadBase = w1.events();
      w1.setPushBlocked(false);
      w1.at(60, ['b']);
      w1.place();
      const filesAfterRetry = w1.work('b', 'two');

      // 2. rev-list timeout / signal kill (status === null) while push fails: checkpoint must be preserved.
      const w2 = setupWorld(ctx.universeRoot, 'rev-list-signal');
      w2.place();
      w2.work('a', 'one');
      w2.at(3);
      w2.pull();
      const ck2 = readCheckpointState({ dir: w2.dir }).goals[GOAL]!;
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      const shimDir = join(w2.baseDir, 'bin');
      mkdirSync(shimDir, { recursive: true });
      const shimGit = join(shimDir, 'git');
      writeFileSync(shimGit, `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "rev-list" ]; then kill -KILL $$; fi\ndone\nexec "${realGit}" "$@"\n`);
      chmodSync(shimGit, 0o755);
      const repoRoot = join(import.meta.dir, '../../../..');
      const probeOut = execFileSync(process.execPath, [
        '-e',
        `import { liveSeedResume } from ${JSON.stringify(join(repoRoot, 'src/kit/fleet-conductor/spot-checkpoint-hq.ts'))};
         const res = liveSeedResume('b', ${JSON.stringify(ck2)}, {
           policy: ${JSON.stringify(w2.checkpoint)},
           storeAbs: ${JSON.stringify(w2.store)},
           remoteRepo: '~/fleet-repo',
           url: () => ${JSON.stringify(join(w2.baseDir, 'unreachable-remote'))},
         });
         console.log(JSON.stringify(res));`,
      ], { encoding: 'utf8', env: { ...process.env, PATH: `${shimDir}:${process.env.PATH ?? ''}` } }).trim();
      const probe = JSON.parse(probeOut) as { ok: boolean; broken?: boolean };

      // 3. Actual object loss (missing ck.head) must still report broken: true.
      const missingRes = liveSeedResume('b', { ...ck2, head: 'f'.repeat(40) }, w2.live);

      const got = {
        preservedAfterBadBase,
        abandonedOnBadBase: eventsAfterBadBase.includes('resume-abandoned'),
        seedFailedOnBadBase: eventsAfterBadBase.includes('resume-seed-failed'),
        filesAfterRetry,
        signalBroken: Boolean(probe.broken),
        missingBroken: !missingRes.ok && missingRes.broken === true,
      };
      const want = {
        preservedAfterBadBase: true,
        abandonedOnBadBase: false,
        seedFailedOnBadBase: true,
        filesAfterRetry: ['one', 'two'],
        signalBroken: false,
        missingBroken: true,
      };
      ctx.recorder.event('goal-one-50388', { got });
      if (JSON.stringify(got) === JSON.stringify(want)) return { ok: true as const };
      return simWorldFailure('GOAL-ONE-50388-PROOF mismatch', JSON.stringify({ got, want }));
    },
  },
];
