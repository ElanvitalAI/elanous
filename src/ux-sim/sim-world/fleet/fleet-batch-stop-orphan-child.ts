// Done when: a fleet batch running two child harnesses (fake long-lived processes that ignore SIGTERM, each with a
// grandchild) is interrupted with SIGINT → within 10s the child trees are 0, orphans (ppid=1) are 0, and both capsule
// worktrees are removed (or the batch records why one was kept).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriverPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const STOP_DEADLINE_MS = 10_000;

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

const parentOf = (pid: number): number | null => {
  try { return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim()) || null; } catch { return null; }
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@sim', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

/** Fake long-lived harness: ignores SIGTERM, spawns a grandchild that also ignores SIGTERM, records both pids. */
function stubbornHarnessScript(markers: readonly string[]): string {
  return [
    `const fs=require('node:fs');const {spawn}=require('node:child_process');`,
    `process.on('SIGTERM',()=>{});`,
    `const g=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'});`,
    `const prompt=process.argv.slice(1).join(' ');const marker=${JSON.stringify(markers)}.find(x=>prompt.includes(x));`,
    `if(!marker)throw new Error('marker goal missing from prompt');`,
    `fs.writeSync(1,JSON.stringify({reply:'working',sessionId:'sim-session'})+'\\n');`,
    `const tmp=marker+'.tmp';fs.writeFileSync(tmp,JSON.stringify([process.pid,g.pid]));fs.renameSync(tmp,marker);`,
    `setInterval(()=>{},1000);`,
  ].join('');
}

export async function runFleetBatchStopOrphanChild(ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'>): Promise<{
  readonly elapsedMs: number; readonly liveTrees: number; readonly orphans: number; readonly worktreesLeft: number;
  readonly worktreeReasons: readonly string[]; readonly states: readonly string[];
}> {
  const repo = join(ctx.universeRoot, 'fleet-batch-stop-repo');
  const markers = [join(ctx.universeRoot, 'h1.json'), join(ctx.universeRoot, 'h2.json')];
  const base = loadWorkerFleetPolicy();
  const driverPolicy: FleetDriverPolicy = {
    ...base.drivers['child-harness']!, defaultRuntime: 'sh',
    runtimes: { sh: [process.execPath, '-e', stubbornHarnessScript(markers), '{goal}'] },
    workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
  };
  const fleet = createWorkerFleet({
    store: new WorkerRegistryStore(':memory:'),
    drivers: [createChildHarnessFleetDriver(realChildHarnessHost, { salvagePushPolicy: null, afterDone: null })],
    policy: { ...base, drivers: { ...base.drivers, 'child-harness': driverPolicy } },
  });
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  const controller = new AbortController();
  let interruptedAt = 0;
  const pids: number[] = [];
  try {
    const result = await runFleetBatch({
      goals: markers.map((goal, i) => ({ id: `h${i + 1}`, goal })), kind: 'child-harness', owner: 'sim', params: { repo },
      fleet, host: { hostname: 'sim', totalRamMb: 32_768, freeRamMb: 32_768, cpus: 32 },
      policy: loadFleetBatchPolicy(), signal: controller.signal,
      sleep: async (ms) => {
        if (!interruptedAt && markers.every(existsSync)) {
          await Bun.sleep(10);
          interruptedAt = Date.now();
          ctx.recorder.step('sigint');
          controller.abort(new Error('SIGINT'));
        }
        await Bun.sleep(Math.min(ms, 10));
      },
    });
    for (const marker of markers) if (existsSync(marker)) pids.push(...(JSON.parse(readFileSync(marker, 'utf8')) as number[]));
    const deadline = interruptedAt + STOP_DEADLINE_MS;
    while (pids.some(alive) && Date.now() < deadline) await Bun.sleep(20);
    const survivors = pids.filter(alive);
    return {
      elapsedMs: Date.now() - interruptedAt,
      liveTrees: survivors.length,
      orphans: survivors.filter((pid) => parentOf(pid) === 1).length,
      worktreesLeft: result.worktreesLeft,
      worktreeReasons: markers.map((_, i) => existsSync(join(repo, '.worktrees', 'capsule', `h${i + 1}`)) ? `h${i + 1}: kept` : `h${i + 1}: removed`),
      states: result.envelopes.map((e) => e.state),
    };
  } finally {
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* already stopped */ } }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-STOP-ORPHAN-CHILD',
  title: 'SIGINT on a fleet batch reaps both child harness trees (SIGTERM-ignoring) within 10s with no orphans',
  async run(ctx) {
    const observed = await runFleetBatchStopOrphanChild(ctx);
    ctx.recorder.event('fleet-batch.stop-orphan-child.observed', { ...observed });
    const checks = [
      { ok: observed.states.length === 2 && observed.states.every((s) => s === 'stopped'), reason: 'batch did not stop both children', observed: observed.states.join(',') },
      { ok: observed.liveTrees === 0, reason: 'child process tree survived SIGINT', observed: String(observed.liveTrees) },
      { ok: observed.orphans === 0, reason: 'orphan child (ppid=1) survived SIGINT', observed: String(observed.orphans) },
      { ok: observed.elapsedMs < STOP_DEADLINE_MS, reason: 'stop exceeded 10s', observed: `${observed.elapsedMs}ms` },
      { ok: observed.worktreesLeft === 0, reason: 'capsule worktree left without a recorded reason', observed: observed.worktreeReasons.join(',') },
    ];
    for (const check of checks) ctx.recorder.event('fleet-batch.stop-orphan-child.done-when', { ...check });
    const failed = checks.find((check) => !check.ok);
    return failed ? { ok: false, reason: failed.reason, diff: `${failed.reason}; observed ${failed.observed}` } : { ok: true };
  },
}];
