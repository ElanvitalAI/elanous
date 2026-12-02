// RUNSHELL-WORKER-KIND-SCRIPT (0.4.4 P1) — E4 proof test:
// 1. Background RunShell script capsule (`kind: 'script'`) runs non-blocking (turn-life log proves main turn unblocks before script finishes)
// 2. start / observe / stop / done events match exact shell worker `WorkerEvent` contract (`state`, `output`, `result`)
// 3. Registered in Nexus `WorkerRegistryStore` (`kind: 'script'`) AND projected as an `els` tab in `UnifiedWorkerRegistry`
// 4. `stop()` terminates long-running script cleanly via `terminateTree`
// 5. `sim world worker WORKER-MIXED` passes for seeds 1..5 across `--engine both` with all 5 worker kinds including `script`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUnifiedWorkerRegistry, type WorkerCompletionEvent } from '../els/worker-registry.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { startScriptWorker, type ScriptWorkerTurnLifeEntry } from './script-worker.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'script-worker-e4-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('E4: RunShell script runs as non-blocking background capsule, registers kind=script, projects els tab, and emits shell-identical WorkerEvents', async () => {
  const dir = makeTmpDir();
  const registry = new WorkerRegistryStore(':memory:');
  const elsRegistry = createUnifiedWorkerRegistry();
  const completions: WorkerCompletionEvent[] = [];
  elsRegistry.onCompletion((ev) => completions.push(ev));
  const turnLife: ScriptWorkerTurnLifeEntry[] = [];

  try {
    const handle = startScriptWorker({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => { console.log("SCRIPT_CAPSULE_OK"); }, 80);'],
      cwd: dir,
      title: 'echo-capsule',
      host: 'sim-host-a',
      parent: 'turn-main-1',
      owner: 'SEAT-SIM',
      registry,
      elsRegistry,
      onTurnLife: (e) => turnLife.push(e),
    });

    // Main turn is unblocked immediately while the script is still running in the background!
    const midObs = handle.observe();
    expect(midObs.kind).toBe('script');
    expect(midObs.state).toBe('working');
    expect(turnLife.map((e) => e.phase)).toEqual(['script-spawned', 'main-turn-unblocked', 'script-observed']);

    // Registered in Nexus WorkerRegistryStore with kind='script' AND visible as an els tab in UnifiedWorkerRegistry.
    const regRow = registry.getWorker(handle.workerId);
    expect(regRow?.kind).toBe('script');
    expect(regRow?.actualState).toBe('working');
    const elsTabs = elsRegistry.list();
    expect(elsTabs.some((t) => t.id === handle.paneId && t.kind === 'script' && t.state === 'working')).toBe(true);

    // Wait for background script completion.
    const doneObs = await handle.wait();
    expect(doneObs.state).toBe('done');
    expect(doneObs.exitCode).toBe(0);
    expect(doneObs.stdout).toContain('SCRIPT_CAPSULE_OK');

    // Verify exact WorkerEvent lifecycle matching shell workers: state(working) -> output(stdout) -> state(done) -> result(ok=true).
    const eventKinds = doneObs.events.map((e) => e.event.kind);
    expect(eventKinds[0]).toBe('state');
    expect(eventKinds).toContain('output');
    expect(eventKinds.slice(-2)).toEqual(['state', 'result']);
    expect(doneObs.events.at(-1)?.event).toMatchObject({ kind: 'result', ok: true });

    // turn-life log proves main-turn-unblocked strictly preceded script-done.
    const unblockedIdx = turnLife.findIndex((e) => e.phase === 'main-turn-unblocked');
    const doneIdx = turnLife.findIndex((e) => e.phase === 'script-done');
    expect(unblockedIdx).toBe(1);
    expect(doneIdx).toBeGreaterThan(unblockedIdx);

    // Nexus registry + els tab completion event both updated to terminal 'done'.
    expect(registry.getWorker(handle.workerId)?.actualState).toBe('done');
    expect(completions.some((c) => c.workerId === handle.paneId && c.kind === 'script' && c.outcome === 'done')).toBe(true);
  } finally {
    elsRegistry.dispose();
    registry.close();
  }
});

test('E4: stop() terminates a long-running script capsule cleanly and emits terminal failed + completion event', async () => {
  const dir = makeTmpDir();
  const registry = new WorkerRegistryStore(':memory:');
  const elsRegistry = createUnifiedWorkerRegistry();
  const completions: WorkerCompletionEvent[] = [];
  elsRegistry.onCompletion((ev) => completions.push(ev));

  try {
    const handle = startScriptWorker({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 60000);'],
      cwd: dir,
      host: 'sim-host-a',
      registry,
      elsRegistry,
    });

    expect(handle.observe().state).toBe('working');
    await handle.stop('user-cancel');
    const finalObs = await handle.wait();
    expect(finalObs.state).toBe('failed');
    expect(finalObs.turnLife.some((e) => e.phase === 'script-stop-requested')).toBe(true);
    expect(finalObs.events.at(-1)?.event).toMatchObject({ kind: 'result', ok: false });
    expect(registry.getWorker(handle.workerId)?.actualState).toBe('failed');
    expect(completions.some((c) => c.workerId === handle.paneId && c.outcome === 'failed')).toBe(true);
  } finally {
    elsRegistry.dispose();
    registry.close();
  }
});

test('E4: sim world worker WORKER-MIXED passes for seeds 1..5 across --engine both including kind=script', async () => {
  const root = makeTmpDir();
  for (const seed of [1, 2, 3, 4, 5]) {
    const summary = await runSimWorlds({
      worldId: 'worker',
      seed,
      engine: 'both',
      only: 'WORKER-MIXED',
      expectBaseFile: null,
      stateRoot: root,
      runId: `script-mixed-s${seed}`,
      isolate: 'inline',
    });
    expect(summary.ok).toBe(true);
    expect(summary.scenarios.map((s) => `${s.scenario}:${s.engine}:${s.verdict}`)).toEqual([
      'WORKER-MIXED:legacy:pass',
      'WORKER-MIXED:graph:pass',
    ]);
  }
});
