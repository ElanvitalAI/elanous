// GOAL-CASE-REPAIR-5EBA6202-18699-1-PROOF — Preserve git merge stdout/stderr and original error in repair spawn refusal
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriverPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => k !== 'ELANOUS_UNIVERSE_HEAD_SHA' && k !== 'ELANOUS_UNIVERSE_PATCH_HASH' && k !== 'ELANOUS_CAPSULE_SHIP'),
);

const fleetPolicy = (base: FleetDriverPolicy): FleetDriverPolicy => ({
  ...base,
  runtimes: { ...base.runtimes, 'graph-repair': ['sh', '-c', 'true', '{goal_file}'], sh: ['sh', '-c', 'true', '{goal_file}'] },
  workspaceDir: '.worktrees/capsule',
  salvageDir: '.worktrees/capsule-salvage',
});

function setupConflictRepo(dir: string): { repo: string; mainSha: string; prSha: string } {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'tracked.txt'), 'base\n');
  git(dir, 'add', 'tracked.txt');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'pr-branch');
  writeFileSync(join(dir, 'tracked.txt'), 'pr change\n');
  git(dir, 'commit', '-q', '-am', 'pr change');
  const prSha = git(dir, 'rev-parse', 'HEAD').trim();
  git(dir, 'checkout', '-q', 'main');
  writeFileSync(join(dir, 'tracked.txt'), 'main change\n');
  git(dir, 'commit', '-q', '-am', 'main change');
  const mainSha = git(dir, 'rev-parse', 'HEAD').trim();
  return { repo: dir, mainSha, prSha };
}

function setupUnrelatedRepo(dir: string): { repo: string; mainSha: string; prSha: string } {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'main.txt'), 'main\n');
  git(dir, 'add', 'main.txt');
  git(dir, 'commit', '-q', '-m', 'main');
  const mainSha = git(dir, 'rev-parse', 'HEAD').trim();
  git(dir, 'checkout', '--orphan', 'orphan-pr');
  git(dir, 'rm', '-rf', '-q', '.');
  writeFileSync(join(dir, 'pr.txt'), 'orphan\n');
  git(dir, 'add', 'pr.txt');
  git(dir, 'commit', '-q', '-m', 'orphan');
  const prSha = git(dir, 'rev-parse', 'HEAD').trim();
  git(dir, 'checkout', '-q', 'main');
  return { repo: dir, mainSha, prSha };
}

function makeFleet(repo: string, host: typeof realChildHarnessHost, dbPath: string) {
  const store = new WorkerRegistryStore(dbPath);
  const basePolicy = loadWorkerFleetPolicy();
  const policy = fleetPolicy(basePolicy.drivers['child-harness']!);
  const driver = createChildHarnessFleetDriver(host, {
    salvagePushPolicy: null,
    shipToHqPolicy: null,
    rulesGatePolicy: null,
    afterDone: null,
    env: cleanEnv,
  });
  const fleet = createWorkerFleet({
    store,
    drivers: [driver],
    policy: { ...basePolicy, drivers: { ...basePolicy.drivers, 'child-harness': policy } },
  });
  return { fleet, store };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-5EBA6202-18699-1-PROOF',
    title: 'Preserve git merge stdout/stderr and original error in repair spawn refusal',
    async run(ctx) {
      const root = join(ctx.universeRoot, ctx.engine, 'repair-merge-diag');
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { recursive: true });

      // C1: failing repair merge with conflict details on stdout
      const c1Repo = setupConflictRepo(join(root, 'c1'));
      const c1 = makeFleet(
        c1Repo.repo,
        {
          ...realChildHarnessHost,
          repairPrHead: () => ({ view: { base: c1Repo.mainSha, branch: 'pr-branch', head: c1Repo.prSha, state: 'OPEN', crossRepository: false } }),
        },
        join(root, 'c1.db'),
      );
      const c1Res = await c1.fleet.spawn({ target: 'child-harness', goal: 'repair c1', owner: 'test', params: { repo: c1Repo.repo, repairPr: 101 } });
      c1.store.close();
      if (c1Res.ok) return simWorldFailure('repair unexpectedly spawned', 'C1 spawn must be refused');
      ctx.recorder.event('c1-stdout', { ok: c1Res.ok, refused: c1Res.refused });
      if (c1Res.ok || !c1Res.refused?.includes('CONFLICT (content): Merge conflict in tracked.txt')) {
        return simWorldFailure(`expected stdout conflict diagnostic in refused, got: ${c1Res.refused ?? 'ok'}`, 'C1 stdout conflict diagnostic preserved');
      }

      // W1: failing repair merge with diagnostic on stderr (and realChildHarnessHost.git stderr preservation)
      const w1Repo = setupConflictRepo(join(root, 'w1'));
      let realStderrMsg = '';
      try {
        realChildHarnessHost.git(w1Repo.repo, ['merge', '-q', '--no-edit', 'deadbeef']);
      } catch (err) {
        realStderrMsg = err instanceof Error ? err.message : String(err);
      }
      if (!realStderrMsg.includes('not something we can merge')) {
        return simWorldFailure(`expected realChildHarnessHost.git stderr diagnostic, got: ${realStderrMsg}`, 'W1 realChildHarnessHost.git stderr diagnostic');
      }
      const w1 = makeFleet(
        w1Repo.repo,
        {
          ...realChildHarnessHost,
          repairPrHead: () => ({ view: { base: w1Repo.mainSha, branch: 'pr-branch', head: w1Repo.prSha, state: 'OPEN', crossRepository: false } }),
          git(cwd, args, timeoutMs, env) {
            if (args.includes('merge')) {
              throw Object.assign(new Error('Command failed: git merge'), {
                stdout: '',
                stderr: 'fatal: simulated merge stderr diagnostic\n',
                status: 1,
              });
            }
            return realChildHarnessHost.git(cwd, args, timeoutMs, env);
          },
        },
        join(root, 'w1.db'),
      );
      const w1Res = await w1.fleet.spawn({ target: 'child-harness', goal: 'repair w1', owner: 'test', params: { repo: w1Repo.repo, repairPr: 102 } });
      w1.store.close();
      if (w1Res.ok) return simWorldFailure('repair unexpectedly spawned', 'W1 spawn must be refused');
      ctx.recorder.event('w1-stderr', { ok: w1Res.ok, refused: w1Res.refused });
      if (w1Res.ok || !w1Res.refused?.includes('fatal: simulated merge stderr diagnostic')) {
        return simWorldFailure(`expected stderr diagnostic in refused, got: ${w1Res.refused ?? 'ok'}`, 'W1 stderr diagnostic preserved');
      }

      // W2: cleanup failure must not replace original merge failure
      const w2Repo = setupConflictRepo(join(root, 'w2'));
      let w2MergeAttempted = false;
      const w2 = makeFleet(
        w2Repo.repo,
        {
          ...realChildHarnessHost,
          repairPrHead: () => ({ view: { base: w2Repo.mainSha, branch: 'pr-branch', head: w2Repo.prSha, state: 'OPEN', crossRepository: false } }),
          git(cwd, args, timeoutMs, env) {
            if (args.includes('merge')) w2MergeAttempted = true;
            if (w2MergeAttempted && args[0] === 'worktree' && args[1] === 'remove') throw new Error('cleanup worktree remove failed');
            return realChildHarnessHost.git(cwd, args, timeoutMs, env);
          },
        },
        join(root, 'w2.db'),
      );
      const w2Res = await w2.fleet.spawn({ target: 'child-harness', goal: 'repair w2', owner: 'test', params: { repo: w2Repo.repo, repairPr: 103 } });
      w2.store.close();
      if (w2Res.ok) return simWorldFailure('repair unexpectedly spawned', 'W2 spawn must be refused');
      ctx.recorder.event('w2-cleanup-fail', { ok: w2Res.ok, refused: w2Res.refused });
      if (w2Res.ok || !w2Res.refused?.includes('CONFLICT (content): Merge conflict in tracked.txt') || w2Res.refused.includes('cleanup worktree remove failed')) {
        return simWorldFailure(`expected original merge error without cleanup replacement, got: ${w2Res.refused ?? 'ok'}`, 'W2 cleanup failure does not replace original error');
      }

      // W3: both stdout and stderr empty -> meaningful fallback message
      const w3Repo = setupConflictRepo(join(root, 'w3'));
      const w3 = makeFleet(
        w3Repo.repo,
        {
          ...realChildHarnessHost,
          repairPrHead: () => ({ view: { base: w3Repo.mainSha, branch: 'pr-branch', head: w3Repo.prSha, state: 'OPEN', crossRepository: false } }),
          git(cwd, args, timeoutMs, env) {
            if (args.includes('merge')) throw Object.assign(new Error(''), { stdout: '', stderr: '', status: 1 });
            return realChildHarnessHost.git(cwd, args, timeoutMs, env);
          },
        },
        join(root, 'w3.db'),
      );
      const w3Res = await w3.fleet.spawn({ target: 'child-harness', goal: 'repair w3', owner: 'test', params: { repo: w3Repo.repo, repairPr: 104 } });
      w3.store.close();
      if (w3Res.ok) return simWorldFailure('repair unexpectedly spawned', 'W3 spawn must be refused');
      ctx.recorder.event('w3-empty-streams', { ok: w3Res.ok, refused: w3Res.refused });
      if (w3Res.ok || !w3Res.refused?.includes('git merge') || !w3Res.refused.includes('failed')) {
        return simWorldFailure(`expected meaningful fallback message when streams are empty, got: ${w3Res.refused ?? 'ok'}`, 'W3 meaningful fallback when both streams empty');
      }

      return { ok: true };
    },
  },
];
