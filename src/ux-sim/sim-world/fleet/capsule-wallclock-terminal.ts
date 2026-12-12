import { execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadRunLedger, queryUnfinishedRunLedgers, runLedgerDir } from '../../../self-implement/run-ledger.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', ...args],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function trial(ctx: SimWorldScenarioContext, mode: 'wallclock' | 'ordinary'): Promise<string | null> {
  const run = `run-${randomUUID()}`;
  const root = join(ctx.universeRoot, mode);
  const repo = join(root, 'source');
  const remote = join(root, 'remote.git');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'Base']);
  git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  const batchPolicy = loadFleetBatchPolicy();
  const fleetPolicy = loadWorkerFleetPolicy();
  const salvage = loadSalvagePushPolicy(workerFleetPolicyPath());
  git(repo, ['remote', 'add', salvage.remote, remote]);
  git(repo, ['push', '-q', salvage.remote, 'main']);
  let clock = 0;
  let worktree = '';
  let stateRoot = '';
  let capsuleId = '';
  const progress: string[] = [];
  const host: ChildHarnessHost = {
    git,
    start(_argv, cwd, env) {
      worktree = cwd;
      stateRoot = env.ELANOUS_STATE_DIR!;
      capsuleId = env.ELANOUS_LOOP_NAME!.slice('fleet-capsule:'.length);
      const dir = runLedgerDir(stateRoot);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${run}.jsonl`), [
        { runId: run, event: 'start', data: { actor: `fleet-capsule:${capsuleId}` } },
        { runId: run, event: 'node-enter', data: { node: 'implement', round: 2 } },
      ].map((row) => JSON.stringify(row)).join('\n') + '\n');
      writeFileSync(join(cwd, 'unfinished.txt'), 'uncommitted capsule work\n');
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(), stderr: new EventEmitter(), pid: null,
        kill() { queueMicrotask(() => child.emit('close', 143)); return true; },
      });
      if (mode === 'ordinary') queueMicrotask(() => child.emit('close', 1));
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    prExists: () => true,
    openDraftPr: () => 'https://github.com/simkit/capsule/pull/101',
  };
  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createChildHarnessFleetDriver(host, { afterDone: null, rulesGatePolicy: null, salvagePushPolicy: salvage });
    const fleet = createWorkerFleet({ store, policy: fleetPolicy, drivers: [driver] });
    const result = await runFleetBatch({
      goals: [{ id: mode, goal: 'Preserve the work' }], kind: 'child-harness',
      params: { repo, runtime: fleetPolicy.drivers['child-harness']!.defaultRuntime },
      fleet, owner: 'simkit', policy: batchPolicy, onProgress: (line) => progress.push(line),
      host: { hostname: mode, cpus: batchPolicy.cpuPerCapsule, load1: 0,
        totalRamMb: batchPolicy.osReserveMb + batchPolicy.capsuleRssMb + batchPolicy.testPeakMb,
        freeRamMb: batchPolicy.osReserveMb + batchPolicy.capsuleRssMb + batchPolicy.testPeakMb },
      now: () => clock,
      sleep: async () => { clock = batchPolicy.goalTimeoutMin * 60_000 - (batchPolicy.wallclockFinalizeReserveMs ?? 0) + 1; },
    });
    const ledger = loadRunLedger(run, runLedgerDir(stateRoot)) ?? [];
    const terminals = ledger.filter((row) => row.event === 'terminal');
    const unfinished = queryUnfinishedRunLedgers({ dir: runLedgerDir(stateRoot), goalsDir: root, noCache: true }).entries.filter((entry) => entry.runId === run);
    const ref = `refs/heads/${salvage.branchPrefix}${capsuleId}`;
    const branch = git(remote, ['for-each-ref', '--format=%(objectname)', ref]).trim();
    const saved = branch ? git(remote, ['show', `${ref}:unfinished.txt`]) : null;
    ctx.recorder.event('capsule.wallclock', { mode, state: result.envelopes[0]?.state, terminals, progress,
      unfinished: unfinished.map((e) => ({ runId: e.runId, lifecycle: e.lifecycle })), branch: Boolean(branch), saved });
    if (mode === 'wallclock') {
      if (terminals.length !== 1 || terminals[0]!.data.reason !== 'wallclock-cap'
        || terminals[0]!.data.phase !== 'implement' || terminals[0]!.data.round !== 2
        || !String(terminals[0]!.data.diffStat).includes('unfinished.txt') || unfinished.length !== 0
        || saved !== 'uncommitted capsule work\n' || !progress.some((line) => line.includes('[started]'))
        || !progress.some((line) => line.includes('wallclock-cap')) || result.envelopes[0]?.workerId === null)
        return `wallclock: ${JSON.stringify({ terminals, unfinished, saved, progress, result: result.envelopes[0] })}`;
    } else if (terminals.length !== 0 || !branch || !existsSync(worktree) && !saved) {
      return `ordinary: ${JSON.stringify({ terminals, branch, saved })}`;
    }
    return null;
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CAPSULE-WALLCLOCK-NO-TERMINAL',
  title: 'A wallclock capped capsule ends in the ledger and keeps its dirty work on a remote ref',
  async run(ctx) {
    const failures = [await trial(ctx, 'wallclock'), await trial(ctx, 'ordinary')].filter(Boolean);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
