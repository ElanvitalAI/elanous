// TRIGGER-TIMEOUT-KILL-REACH (0.4.3):
// Verifies that trigger run_timeout termination reaches the actual tick PID inside a detached
// graph cmd-node `/bin/bash` process group (which leads its own PGID separate from run-launch):
//   1. runLaunchChild catches SIGTERM and aborts runGraph's AbortSignal -> realRunBash stopGroup
//      signals the detached bash process group AND its grandchild tick PID.
//   2. stopLaunch / stopActiveGraphNode also reads activeNode from graph-runs/<graphId>/<runId>.json,
//      verifies PID start time (never touching a reused PID), and kills the detached node group even
//      if run-launch already exited (`lost`) or could not forward SIGTERM.
//   3. graphs/policies/trigger-registry.yaml aligns land-graph run_timeout to its goal_deadline_min (1800 s = 30 min since
//      LAND-TICK-CELL-LINK-SWEEP-BUDGET bounded the tick · was 2700 s = 45 min).
import { afterEach, describe, expect, test } from 'bun:test';
import { oldFormText } from '../graph-v2/graph-document.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { psProcessStartMs, START_TOLERANCE_MS } from '../harness/harness-stop.js';
import { realRunBash } from '../graph-runner/runner.js';
import {
  claimLaunch,
  launchAlive,
  loadRunTimeoutPolicy,
  readActiveGraphNode,
  readLaunch,
  runLaunchChild,
  stopActiveGraphNode,
  stopLaunch,
} from './trigger-launch.js';
import { openTriggerRegistry } from './trigger-registry.js';

const dirs: string[] = [];
const spawnedPids: number[] = [];
const procs: ChildProcess[] = [];

function pidRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(pred: () => boolean, limitMs = START_TOLERANCE_MS): Promise<boolean> {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    if (pred()) return true;
    await Bun.sleep(25);
  }
  return pred();
}

afterEach(() => {
  for (const pid of spawnedPids.splice(0)) {
    try { process.kill(-pid, 'SIGKILL'); } catch {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  }
  for (const p of procs.splice(0)) {
    if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL');
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('TRIGGER-TIMEOUT-KILL-REACH', () => {
  test('done-when: SIGTERM on runLaunchChild aborts realRunBash detached group and kills grandchild tick PID', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trigger-kill-reach-e4-'));
    dirs.push(dir);
    const db = openTriggerRegistry(join(dir, 'triggers.db'));
    const graphPath = join(dir, 'fake-graph.yaml');
    writeFileSync(graphPath, 'graph_id: sim-kill-reach\n');
    const tickPidFile = join(dir, 'tick.pid');
    const runId = 'run-kill-reach-1';

    claimLaunch(db, {
      runId,
      graphId: 'sim-kill-reach',
      window: '2026-12-01T18:00:00Z',
      attempt: 1,
      launchKey: 'sim-kill-reach@2026-12-01T18:00:00Z#1',
      graphPath,
      startedAt: new Date().toISOString(),
      timeoutSec: loadRunTimeoutPolicy().defaultSec,
      inputJson: JSON.stringify({ graphId: 'sim-kill-reach' }),
    });

    let bashPid: number | undefined;
    let tickPid: number | undefined;
    const bashRunner = realRunBash((pid) => {
      bashPid = pid;
      spawnedPids.push(pid);
      return true;
    }, 500);

    try {
      const childPromise = runLaunchChild(db, runId, dir, async (_path, _input, _id, signal) => {
        try {
          await bashRunner(
            `sleep 120 & echo $! > ${JSON.stringify(tickPidFile)}; wait`,
            { cwd: dir, env: process.env, signal },
          );
          return { status: 'done' };
        } catch (error) {
          return { status: 'failed', error: error instanceof Error ? error.message : String(error) };
        }
      });

      const wrotePid = await waitUntil(() => existsSync(tickPidFile) && readFileSync(tickPidFile, 'utf8').trim().length > 0);
      expect(wrotePid).toBe(true);
      tickPid = Number.parseInt(readFileSync(tickPidFile, 'utf8').trim(), 10);
      spawnedPids.push(tickPid);
      expect(Number.isSafeInteger(tickPid) && tickPid > 1).toBe(true);
      expect(bashPid).toBeDefined();
      expect(pidRunning(tickPid)).toBe(true);

      // Simulate trigger run_timeout delivering SIGTERM to the run-launch process.
      process.emit('SIGTERM', 'SIGTERM');

      const res = await childPromise;
      expect(res.status).toBe('failed');
      const tickDead = await waitUntil(() => !pidRunning(tickPid!));
      const bashDead = await waitUntil(() => !pidRunning(bashPid!));
      expect(tickDead).toBe(true);
      expect(bashDead).toBe(true);
      expect(readLaunch(db, runId)?.status).toBe('failed');
    } finally {
      db.close();
    }
  });

  test('stopLaunch + stopActiveGraphNode kills detached activeNode process group even when runner PID is already gone, and refuses reused PID', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trigger-kill-active-node-'));
    dirs.push(dir);
    const tickPidFile = join(dir, 'detached-tick.pid');
    const detachedBash = spawn('/bin/bash', ['-c', `sleep 120 & echo $! > ${JSON.stringify(tickPidFile)}; wait`], {
      cwd: dir,
      detached: true,
      stdio: 'ignore',
    });
    procs.push(detachedBash);
    expect(detachedBash.pid).toBeDefined();
    const bashPid = detachedBash.pid!;
    spawnedPids.push(bashPid);

    const wrote = await waitUntil(() => existsSync(tickPidFile) && readFileSync(tickPidFile, 'utf8').trim().length > 0);
    expect(wrote).toBe(true);
    const tickPid = Number.parseInt(readFileSync(tickPidFile, 'utf8').trim(), 10);
    spawnedPids.push(tickPid);
    expect(pidRunning(tickPid)).toBe(true);

    let startMs: number | null = null;
    for (let i = 0; i < 25 && startMs === null; i++) {
      startMs = psProcessStartMs(bashPid);
      if (startMs === null) await Bun.sleep(20);
    }
    expect(startMs).not.toBeNull();

    const runDir = join(dir, 'graph-runs', 'land-graph');
    mkdirSync(runDir, { recursive: true });
    const runFile = join(runDir, 'run-active-1.json');

    // 1. Mismatched pidStartedAt (simulating PID reuse) must NEVER be signaled (fail-closed).
    writeFileSync(runFile, JSON.stringify({
      activeNode: { nodeId: 'tick', pid: bashPid, pidStartedAt: new Date(startMs! - 3_600_000).toISOString() },
    }));
    const reused = stopActiveGraphNode(dir, 'land-graph', 'run-active-1', psProcessStartMs, START_TOLERANCE_MS, undefined, 250);
    expect(reused.signaled).toBe(false);
    expect(pidRunning(tickPid)).toBe(true);

    // 2. Matching pidStartedAt on activeNode -> stopLaunch kills the detached bash + grandchild tick PID even when runner PID is gone.
    writeFileSync(runFile, JSON.stringify({
      activeNode: { nodeId: 'tick', pid: bashPid, pidStartedAt: new Date(startMs!).toISOString() },
    }));
    expect(readActiveGraphNode(dir, 'land-graph', 'run-active-1')).toMatchObject({ nodeId: 'tick', pid: bashPid });
    const detail = stopLaunch(999_999, new Date().toISOString(), psProcessStartMs, START_TOLERANCE_MS, undefined, {
      stateRoot: dir,
      graphId: 'land-graph',
      runId: 'run-active-1',
      killGraceMs: 250,
    });
    expect(detail).toContain(`active node group ${bashPid}`);
    const tickDead = await waitUntil(() => !pidRunning(tickPid));
    const bashDead = await waitUntil(() => !launchAlive(bashPid, new Date(startMs!).toISOString(), psProcessStartMs, START_TOLERANCE_MS));
    expect(tickDead).toBe(true);
    expect(bashDead).toBe(true);
  });

  test('policy: land-graph run_timeout is aligned to its goal_deadline_min (1800 s = 30 min)', () => {
    const policy = loadRunTimeoutPolicy();
    expect(policy.perGraph['land-graph']).toBe(1800);
    expect(oldFormText(readFileSync(join(import.meta.dir, '..', '..', 'graphs', 'triggers', 'land-graph.yaml'), 'utf8'), join(import.meta.dir, '..', '..', 'graphs', 'triggers', 'land-graph.yaml'))).toMatch(/goal_deadline_min: 30\b/u);
  });
});
