// MISSION-WORKSPACE-DEPS — a mission's agent starts only in a folder whose packages load. When they cannot be installed no agent starts,
// the failure is named, and the shipped conductor sends the goal to another host without spending an attempt.
// Real: the launch script, git, bun install (one local package, no network), harvest and autopsy. Replaced: GitHub (a bare repository)
// and the agent (a shell that loads the package).
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, missionLaunchScript, missionStartupFailure, nodeAutopsy, nodeHarvest, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const run = (cwd: string, argv: readonly string[]): string => {
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${argv.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (cwd: string): void => {
  run(cwd, ['git', 'add', '-A']);
  run(cwd, ['git', '-c', 'user.email=s@example.invalid', '-c', 'user.name=s', 'commit', '-qm', 'step']);
};
const manifest = (extra: Record<string, string> = {}) => JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { greeter: 'file:./greeter', ...extra } }, null, 2);

/** The status the shipped conductor gives a goal whose mission ended this way. */
function judged(root: string, summary: string): GoalRow {
  const dir = join(root, 'loop-agents', 'fleet-conductor'), now = new Date('2026-12-22T05:20:00Z'), at = '2026-12-22T05:14:00.000Z';
  mkdirSync(dir, { recursive: true });
  const goal: GoalRow = { id: 'CELL', title: 'Cell', version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'placed',
    attempts: 0, at, triedHosts: ['bad-host'], goal: 'Do it.', host: 'bad-host', batch: 'b1' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { CELL: goal },
    batches: { b1: { id: 'b1', host: 'bad-host', goals: ['CELL'], at, state: 'placed', account: null, executionPath: 'mission', missionDoor: 'native', hostClass: 'local' } } }));
  const no = () => { throw new Error('port not in this scene'); };
  const ports: ConductorPorts = { boards: no, throughput: no, boardList: no, boardSet: no, brain: no, readBatch: no, pregateStart: no, pregatePoll: no, prReady: no, mail: no,
    prView: () => null, hosts: () => ['bad-host', 'good-host'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    launch: no, launchMission: no, readMission: () => ({ status: 'failed', summary }) };
  const d = { now, dir, policy: loadFleetConductorPolicy(), ports, runId: 'sim-run' };
  nodeHarvest(d);
  nodeAutopsy(d);
  return readLedger(d).goals.CELL!;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-WORKSPACE-DEPS',
  title: 'A mission agent never starts in a folder without its packages',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'mission-deps-'));
    try {
      const seed = join(root, 'seed'), remote = join(root, 'remote.git'), shipped = loadFleetConductorPolicy();
      mkdirSync(join(seed, 'greeter'), { recursive: true });
      run(seed, ['git', 'init', '-q', '-b', 'main']);
      writeFileSync(join(seed, 'greeter', 'package.json'), JSON.stringify({ name: 'greeter', version: '1.0.0', main: 'index.js' }));
      writeFileSync(join(seed, 'greeter', 'index.js'), "module.exports = 'package loaded';\n");
      writeFileSync(join(seed, '.gitignore'), 'node_modules\n');
      writeFileSync(join(seed, 'package.json'), manifest());
      run(seed, ['bun', 'install']);
      commit(seed);
      run(root, ['git', 'clone', '-q', '--bare', seed, remote]);
      const policy = { ...shipped, placement: { ...shipped.placement, remoteRepo: join(root, 'fleet-checkout'), repoUrl: remote } };
      const store = join(root, 'store'), bare = join(root, 'home-bare'), home = join(root, 'home'), installed = join(home, '.local/share/elanous/current/node_modules');
      mkdirSync(bare); mkdirSync(installed, { recursive: true });
      symlinkSync(resolve(import.meta.dir, '../../../..'), join(installed, 'elanous')); // the host's installed build
      const launch = (name: string, pr: number | null, HOME = home) => {
        const w = join(root, name);
        mkdirSync(w);
        const script = missionLaunchScript({ pathEnv: 'true', work: JSON.stringify(w), checkout: fleetMissionCheckoutScript(policy, pr, join(root, 'no-hq')),
          command: `echo started > "$w/agent"; bun -e "console.log(require('greeter'))" > "$w/said" 2>&1; git status --porcelain > "$w/dirty"; echo {} > "$w/receipt.tmp"` });
        const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, SSH_AUTH_SOCK: '', HOME, ELANOUS_WORKTREE_DEPS_DIR: store } });
        const read = (file: string): string | null => existsSync(join(w, file)) ? readFileSync(join(w, file), 'utf8').trim() : null;
        const linked = lstatSync(join(w, 'tree', 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
        return { linked, agent: read('agent'), said: read('said'), dirty: read('dirty'), conflicts: read('conflicts.txt'), log: r.stderr };
      };

      const fresh = launch('fresh', null);
      if (fresh.said !== 'package loaded' || fresh.dirty !== '') return simWorldFailure(`the agent started without its packages: ${JSON.stringify(fresh)}`, 'fresh');

      const second = launch('second', null);
      if (second.said !== 'package loaded' || !second.linked) return simWorldFailure(`the second folder was not linked to the host's store: ${JSON.stringify(second)}`, 'second');
      const plain = launch('plain', null, bare);
      if (plain.said !== 'package loaded' || plain.linked) return simWorldFailure(`a host without the door left the folder empty: ${JSON.stringify(plain)}`, 'plain');
      if (existsSync(join(root, 'fleet-checkout.deps-lock'))) return simWorldFailure('the install lock was not released', 'lock');

      // A repair of a PR that conflicts in package.json, on a host that can only install: nobody but the agent can make it installable.
      const change = (dependencies: Record<string, string>, ref: string): void => {
        writeFileSync(join(seed, 'package.json'), manifest(dependencies));
        commit(seed);
        run(seed, ['git', 'push', '-q', remote, ref]);
      };
      run(seed, ['git', 'checkout', '-qb', 'pr']);
      change({ greet: 'file:./greet', other: 'file:./other' }, 'HEAD:refs/pull/7/head');
      run(seed, ['git', 'checkout', '-q', 'main']);
      change({ greet: 'file:./greet', absent: 'file:./absent' }, 'main'); // a package no host can install, under the lockfile the store knows
      const conflicted = launch('conflicted', 7, bare);
      if (conflicted.agent !== 'started' || conflicted.conflicts !== 'package.json') return simWorldFailure(`a manifest conflict never reached its agent: ${JSON.stringify(conflicted)}`, 'conflicted');

      const broken = launch('broken', null);
      if (broken.agent !== null) return simWorldFailure('an agent started in a folder whose packages could not be installed', 'broken-started');
      const summary = missionStartupFailure(`failed\n${broken.log}`) ?? '';
      if (!/mission workspace preparation failed: dependencies of \.: .*absent/u.test(summary)) return simWorldFailure(`the failure is not named: ${summary}`, 'unnamed');
      const goal = judged(root, summary);
      ctx.recorder.event('mission-workspace-deps', { fresh: fresh.said, conflicted: conflicted.agent, broken: broken.agent, status: goal.status, attempts: goal.attempts, cls: goal.cls });
      if (goal.status !== 'verified' || goal.attempts !== 0 || goal.cls !== 'infra') return simWorldFailure(`the goal paid for its host: ${JSON.stringify({ status: goal.status, attempts: goal.attempts, cls: goal.cls, why: goal.why })}`, 'counted');
      const capsule = judged(join(root, 'capsule'), 'CELL-1: worktree dependencies unavailable (node_modules) at /w: install exited 1');
      if (capsule.status !== 'verified' || capsule.attempts !== 0) return simWorldFailure(`a capsule paid for its host: ${capsule.status} ${capsule.attempts}`, 'capsule-counted');
      return { ok: true };
    } finally {
      const open = (dir: string): void => { // the store is sealed read-only
        chmodSync(dir, 0o755);
        for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) open(join(dir, entry.name));
      };
      if (existsSync(join(root, 'store'))) open(join(root, 'store'));
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
