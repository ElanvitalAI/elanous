import { afterAll, afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachEls, type AttachFrame } from './attach-client.js';
import { requestEls } from './client.js';
import { extractPodRunId, stopPodTabViaHarness, type PodTabStopContext } from './pod-tab-worker.js';
import { elsSocketPath, startElsServer } from './server.js';
import { guardElsProcesses, reapElsProcesses } from './test-support/els-process-guard.js';
import type { HarnessStopDeps, HarnessStopResult } from '../harness/harness-stop.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

guardElsProcesses();
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await reapElsProcesses();
});

const priorSkipLoginEnv = process.env.ELANOUS_SKIP_LOGIN_ENV;
process.env.ELANOUS_SKIP_LOGIN_ENV = '1';
afterAll(() => {
  if (priorSkipLoginEnv === undefined) delete process.env.ELANOUS_SKIP_LOGIN_ENV;
  else process.env.ELANOUS_SKIP_LOGIN_ENV = priorSkipLoginEnv;
});

// Source: pod-tab.test.ts:34 — 45 s stays inside the 60 s real-PTY gate bound under 3-parallel trains.
const until = async (check: () => boolean, ms = 45_000): Promise<void> => {
  const stop = Date.now() + ms;
  while (!check()) {
    if (Date.now() > stop) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

const makeFakeKubectl = (dir: string): string => {
  const bin = join(dir, 'kubectl');
  writeFileSync(bin, [
    '#!/bin/sh',
    'printf "ELS_POD_S4_REAL_LINE_1\\nELS_POD_S4_REAL_LINE_2\\n"',
    'while :; do printf "ELS_POD_S4_HEARTBEAT\\n"; sleep 1; done',
    '',
  ].join('\n'));
  chmodSync(bin, 0o755);
  return bin;
};

const makeHarnessStopDeps = (runId: string, calls: string[][]): HarnessStopDeps => ({
  readPidRecord: () => null,
  readGoalPath: () => null,
  scanProcesses: () => ({ status: 'ok', candidates: [] }),
  processStartMs: () => null,
  kill: () => {},
  sleep: async () => {},
  kubeContexts: () => ['test-k8s'],
  kubectl: (args) => {
    calls.push([...args]);
    if (args.includes('delete') && args.includes('job') && args.includes(`elanous.run=${runId}`)) {
      return { status: 0, stdout: 'job.batch/eln-pod-live\n', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  },
  namespace: 'elanous-test',
  graceMs: 0,
});

test('extractPodRunId extracts only verified harness runIds and refuses unverified pod names', () => {
  const fullId = 'run-12345678-1234-4234-8234-123456789abc';
  expect(extractPodRunId(['kubectl', 'logs', '-f', 'pod-a', '-l', `elanous.run=${fullId}`])).toBe(fullId);
  expect(extractPodRunId(['kubectl', 'logs', '-f', 'pod-a', '--selector=elanous.child-run=run-child-1'])).toBe('run-child-1');
  expect(extractPodRunId(['kubectl', 'logs', '-f', `eln-${fullId}-0`])).toBe(fullId);
  expect(extractPodRunId(['kubectl', 'logs', '-f', 'arbitrary-pod-name'])).toBeNull();
});

test('stopPodTabViaHarness fails closed without a runId and invokes harness stop label-only Job deletion when bound', async () => {
  const runId = 'run-12345678-1234-4234-8234-123456789abc';
  const calls: string[][] = [];
  const deps = makeHarnessStopDeps(runId, calls);

  const unbound = await stopPodTabViaHarness({
    paneId: 'p1',
    runId: null,
    command: ['kubectl', 'logs', '-f', 'plain-pod'],
    place: { host: 'local', runtime: 'pod' },
  }, deps, ['test-k8s']);
  expect(unbound).toBeNull();
  expect(calls).toEqual([]);

  const bound = await stopPodTabViaHarness({
    paneId: 'p2',
    runId,
    command: ['kubectl', 'logs', '-f', 'eln-pod', '-l', `elanous.run=${runId}`],
    place: { host: 'local', runtime: 'pod' },
    reason: 'operator stop',
  }, deps, ['test-k8s']);
  expect(bound?.jobsDeleted).toBe(1);
  expect(bound?.jobDeletes[0]).toEqual({ context: 'test-k8s', outcome: 'deleted', matchedBy: 'elanous.run', deleted: 1 });
  expect(calls[0]).toContain(`elanous.run=${runId}`);
});

test('real els server registers Pod tab in UnifiedWorkerRegistry + WorkerRegistryStore and stops via harness stop', async () => {
  const root = mkdtempSync(join(tmpdir(), 'els-s4-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const binDir = mkdtempSync(join(tmpdir(), 'els-s4bin-'));
  cleanups.push(() => rmSync(binDir, { recursive: true, force: true }));

  const runId = 'run-abcdef01-2345-4678-89ab-cdef01234567';
  const mirror = new WorkerRegistryStore(join(root, 'worker-registry.sqlite'));
  cleanups.push(() => mirror.close());

  const calls: string[][] = [];
  const deps = makeHarnessStopDeps(runId, calls);
  const stopResults: { ctx: PodTabStopContext; result: HarnessStopResult | null }[] = [];
  const stopPromises: Promise<void>[] = [];

  const started = await startElsServer({
    stateRoot: root,
    workerRegistryMirror: mirror,
    onPodStop: (ctx) => {
      const p = stopPodTabViaHarness(ctx, deps, ['test-k8s']).then((result) => {
        stopResults.push({ ctx, result });
      });
      stopPromises.push(p);
      return p;
    },
  });
  if ('exitCode' in started) throw new Error(started.message);
  cleanups.push(() => started.close());

  const socket = elsSocketPath(root);
  const created = await requestEls(socket, {
    op: 'new',
    ws: 'OP',
    cwd: root,
    command: [makeFakeKubectl(binDir), 'logs', '-f', 'eln-pod', '-l', `elanous.run=${runId}`],
  });
  expect(created.exitCode).toBe(0);
  const { pane } = JSON.parse(created.message) as { pane: string };

  // Stream observation on real PTY
  const frames: AttachFrame[] = [];
  const view = attachEls(socket, pane, { cols: 90, rows: 20 }, { onFrame: (f) => frames.push(f), onEnd: () => {} });
  cleanups.push(() => view.detach());
  await until(() => frames.some((f) => f.screen.includes('ELS_POD_S4_REAL_LINE_2')));

  // Registered in both UnifiedWorkerRegistry (place.runtime=pod) and WorkerRegistryStore
  const unifiedRow = started.workerRegistry.list().find((r) => r.id === pane);
  expect(unifiedRow).toMatchObject({ id: pane, kind: 'pod', place: { host: 'local', runtime: 'pod' }, state: 'working' });
  expect(mirror.getWorker(pane)?.actualState).toBe('working');

  // Soft memo stays in inbox without PTY injection
  const memo = await requestEls(socket, { op: 'do', pane, text: 'S4_REAL_MEMO', from: 'OP' });
  expect(memo.exitCode).toBe(0);
  expect(memo.message).toContain('memo');

  // Stop through unified registry -> triggers harness stop owner path + closes pane
  expect(started.workerRegistry.stop(pane, 'test stop')).toBe(true);
  await Promise.all(stopPromises);
  expect(stopResults).toHaveLength(1);
  expect(stopResults[0]?.ctx.runId).toBe(runId);
  expect(stopResults[0]?.result?.jobsDeleted).toBe(1);
  expect(mirror.getWorker(pane)?.actualState).toBe('failed');
}, 60_000); // Source: pod-tab.test.ts — real PTY + server lifecycle allowance.

test('S4 sim-world ELS-POD-TAB-S4-SH passes for seeds 1..5 across --engine both', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-pod-s4-'));
  cleanups.push(() => rmSync(stateRoot, { recursive: true, force: true }));

  for (const seed of [1, 2, 3, 4, 5]) {
    const summary = await runSimWorlds({
      worldId: 'els',
      seed,
      engine: 'both',
      only: 'ELS-POD-TAB-S4-SH',
      expectBaseFile: null,
      stateRoot,
      runId: `pod-s4-seed-${seed}`,
      isolate: 'inline',
    });
    expect(summary.ok).toBe(true);
    expect(summary.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`)).toEqual([
      'ELS-POD-TAB-S4-SH@legacy:pass',
      'ELS-POD-TAB-S4-SH@graph:pass',
    ]);
    for (const engine of ['legacy', 'graph'] as const) {
      const eventsLog = readFileSync(
        join(stateRoot, 'sim-world', `pod-s4-seed-${seed}`, `ELS-POD-TAB-S4-SH@${engine}`, 'events.jsonl'),
        'utf8',
      );
      expect(eventsLog).toContain('els-pod-tab:s4-sh');
      expect(eventsLog).toContain('els-pod-tab:s4-failures');
      expect(eventsLog).toContain('elanous.run');
    }
  }
}, 30_000); // Source: device.test.ts inline sim-world budget for loaded gate host.
