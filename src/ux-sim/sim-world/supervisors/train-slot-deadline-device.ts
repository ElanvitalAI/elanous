// Fake process and clock exercise the actual shard budget and process termination path.
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { loadLandChecksPolicy } from '../../../land-graph/land-checks-remote.js';
import { loadLandTrainPolicyFile, runShard, sh, type LivePaths, type ShDevices } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';

export async function deadlineTrial(root: string, budget: number) {
  let time = 0;
  const steps: Array<[string, number]> = [];
  const timers = new Map<number, { at: number; fn: () => void }>();
  let id = 0;
  const child = new EventEmitter() as EventEmitter & { pid: number; stdout: EventEmitter & { destroy(): void }; stderr: EventEmitter & { destroy(): void }; kill(): void };
  child.pid = 42;
  Object.assign(child, { exitCode: null });
  child.stdout = Object.assign(new EventEmitter(), { destroy() {} });
  child.stderr = Object.assign(new EventEmitter(), { destroy() {} });
  child.kill = () => {};
  const devices = {
    spawn: () => child,
    setTimeout: (fn: () => void, delay: number) => { const n = ++id; timers.set(n, { at: time + delay, fn }); return n; },
    clearTimeout: (n: number) => { timers.delete(n); },
    kill: (_pid: number, signal: string) => { steps.push([signal, time]); return true; },
  } as unknown as ShDevices;
  const at = new Date().toISOString();
  const readiness = { at, verdict: 'ready' as const, kind: 'relay' as const, failed: [],
    passed: ['base', 'gate_mirror', 'pty_spawn', 'root_disk', 'root_scratch'], reason: 'Synthetic measurement', repoLagH: 0 };
  const host: HostFact = { host: 'fake-gate', roles: ['gate', 'test-shard'], preemptible: true, paid: false, paidApproved: true,
    hq: false, health: 'healthy', priority: 0, ncpu: 8, load1: 0, loadAt: at,
    memAvailGb: 30, readiness, capability: healMeasurements(readiness, {}), note: null,
    source: 'ledger', guardian: { capacity: { memGb: 32 } } };
  const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
  const promise = runShard(paths, parseLandTrainPolicy(loadLandTrainPolicyFile()), 'tsc', { host: '', spot: true }, 'commit', 'main',
    [{ pr: 1, head: 'h1', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }], undefined, undefined,
    { fast: true, timeoutMs: budget, now: () => time, gates: [host.host], resources: { facts: [host], ranked: [host.host], slots: loadLandChecksPolicy().slots! },
      execute: async (cmd, args, opts) => {
        const pending = sh(cmd, args, opts, devices);
        // The fake child ignores TERM; callbacks execute at their logical scheduled instants.
        while (timers.size) {
          const [key, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0]!;
          timers.delete(key); time = timer.at; timer.fn();
        }
        const result = await pending; steps.push(['result', time]); return result;
      } });
  const result = await promise;
  return { steps, verdict: result.verdict };
}
