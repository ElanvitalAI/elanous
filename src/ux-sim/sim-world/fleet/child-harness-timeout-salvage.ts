import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const CELL = 'CHILD-HARNESS-TIMEOUT-SALVAGE';
const TRIALS = ['timeout', 'supervisor-stop', 'push-failure', 'read-failure'] as const;
const COMMITTED = 'Original capsule commit\n';
const REWORK = 'Uncommitted capsule rework\n';
const PR = 101;

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', ...args],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function trial(ctx: SimWorldScenarioContext, name: typeof TRIALS[number]): Promise<string | undefined> {
  ctx.recorder.step(name);
  const root = join(ctx.universeRoot, name);
  const repo = join(root, 'source');
  const remote = join(root, 'remote.git');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'Base']);
  git(root, ['init', '-q', '--bare', '-b', 'main', remote]);

  const policy = loadFleetBatchPolicy();
  const fleetPolicy = loadWorkerFleetPolicy();
  const salvagePolicy = loadSalvagePushPolicy(workerFleetPolicyPath());
  git(repo, ['remote', 'add', salvagePolicy.remote, remote]);
  git(repo, ['push', '-q', salvagePolicy.remote, 'main']);
  git(repo, ['remote', 'set-head', salvagePolicy.remote, 'main']);
  const abort = new AbortController();
  let clock = 0;
  let worktree = '';
  let originalCommit = '';
  const pushes: string[] = [];
  const drafts: string[] = [];
  const host: ChildHarnessHost = {
    git(cwd, args) {
      if (args.includes('push')) {
        const refspec = args.at(-1)!;
        pushes.push(refspec);
        ctx.recorder.event('salvage.push-attempt', { name, refspec });
        if (name === 'push-failure') throw new Error('Injected push write failure');
      }
      if (args[0] === 'status' && cwd === worktree && name === 'read-failure') {
        throw new Error('Injected worktree read failure');
      }
      return git(cwd, args);
    },
    start(_argv, cwd) {
      worktree = cwd;
      writeFileSync(join(cwd, 'committed.txt'), COMMITTED);
      git(cwd, ['add', 'committed.txt']);
      git(cwd, ['commit', '-qm', 'Capsule commit']);
      originalCommit = git(cwd, ['rev-parse', 'HEAD']).trim();
      writeFileSync(join(cwd, 'rework.txt'), REWORK);
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill() { queueMicrotask(() => child.emit('close', 143)); return true; },
      });
      queueMicrotask(() => child.emit('spawn'));
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    prExists: () => true,
    openDraftPr(_cwd, { head, base }) {
      drafts.push(head);
      ctx.recorder.event('salvage.draft-pr', { name, head, base, number: PR });
      return `https://github.com/simkit/capsule/pull/${PR}`;
    },
  };

  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createChildHarnessFleetDriver(host, { afterDone: null, rulesGatePolicy: null, salvagePushPolicy: salvagePolicy,
      shipToHqPolicy: null, stopGraceMs: 0, env: {} });
    const fleet = createWorkerFleet({ store, policy: fleetPolicy, drivers: [driver] });
    const { envelopes } = await runFleetBatch({
      goals: [{ id: CELL, goal: 'Preserve capsule work' }],
      kind: 'child-harness',
      params: { repo, runtime: fleetPolicy.drivers['child-harness']!.defaultRuntime },
      owner: 'simkit',
      fleet,
      host: { hostname: name, cpus: policy.cpuPerCapsule, load1: 0,
        totalRamMb: policy.osReserveMb + policy.capsuleRssMb + policy.testPeakMb,
        freeRamMb: policy.osReserveMb + policy.capsuleRssMb + policy.testPeakMb },
      policy,
      signal: abort.signal,
      now: () => clock,
      sleep: async () => {
        if (name === 'supervisor-stop') abort.abort('Stopped by supervisor');
        else clock += policy.goalTimeoutMin * 60_000 + 1;
      },
    });
    const envelope = envelopes[0]!;
    const id = envelope.workerId?.replace(/^capsule:/, '');
    const branch = `capsule/${id}`;
    const ref = `refs/heads/${branch}`;
    const branchTip = git(remote, ['for-each-ref', '--format=%(objectname)', ref]).trim();
    const worktreeKept = worktree !== '' && existsSync(worktree);
    ctx.recorder.event('salvage.envelope', { name, envelope, pushAttempts: pushes.length, drafts: drafts.length, worktreeKept });
    if (name === 'timeout') {
      const published = branchTip && {
        committed: git(remote, ['show', `${ref}:committed.txt`]),
        rework: git(remote, ['show', `${ref}:rework.txt`]),
        parent: git(remote, ['rev-parse', `${ref}^`]).trim(),
      };
      ctx.recorder.event('salvage.published', { name, branch, published });
      if (envelope.state === 'continue' && envelope.outputPr === `${repo}#${PR}`
        && envelope.summary.includes(`CHILD_CLOCK_CONTINUE pr=${PR} head=${branchTip} branch=${branch}`)
        && pushes.length === 1 && pushes[0] === `HEAD:${ref}` && drafts.length === 1 && drafts[0] === branch
        && published && published.committed === COMMITTED && published.rework === REWORK && published.parent === originalCommit) return;
    } else if (name === 'supervisor-stop') {
      if (envelope.state === 'stopped' && envelope.summary.includes('Stopped by supervisor')
        && !branchTip && pushes.length === 0 && drafts.length === 0) return;
    } else if (name === 'push-failure') {
      const preserved = worktreeKept && git(worktree, ['show', 'HEAD:committed.txt']) === COMMITTED
        && readFileSync(join(worktree, 'rework.txt'), 'utf8') === REWORK;
      ctx.recorder.event('salvage.preserved', { name, preserved });
      if (envelope.state === 'timeout' && envelope.summary.includes('salvage push failed: Injected push write failure')
        && !branchTip && pushes.length === 1 && drafts.length === 0 && preserved) return;
    } else if (envelope.state === 'timeout' && envelope.summary.includes('salvage push failed: Injected worktree read failure')
      && !branchTip && pushes.length === 0 && drafts.length === 0) {
      return;
    }
    return `${name}: ${JSON.stringify({ envelope, pushes, drafts, branchTip, worktreeKept })}`;
  } finally {
    store.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Fleet goal timeouts salvage capsule work and record failures',
  async run(ctx) {
    const failures: string[] = [];
    for (const name of TRIALS) {
      const diff = await trial(ctx, name);
      if (diff) failures.push(diff);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
