import * as checkpoint from '../../../worker/spot-checkpoint.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import { expect, test, spyOn } from 'bun:test';
import { EventEmitter } from 'node:events';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { Command } from 'commander';
import { debug } from '../../../debug/log.js';
import { LogStore, StoreSink } from '../../../mss/logging/log-store.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import { resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { facts, tmp, cleanupDirs, POLICY } from '../../../worker/workdir-contract.sim.fixtures.js';
import { readSupervisorLogsFromStore, loadSupervisorMetrics, formatSupervisorMetrics } from '../../../agent-mission/supervisor-metrics.js';
import { registerSupervisorMetricsCommand } from '../../../agent-mission/supervisor-metrics-cli.js';

const expected = JSON.parse(readFileSync(join(import.meta.dir, 'GOAL-CHILD-HARNESS-OBS-METRICS-PROOF.expect.json'), 'utf8'));

test('C1/U1: three real driver runs → info logs → metrics CLI; timeout and crash retain reasons', async () => {
  const root = tmp('child-observation-');
  const store = new LogStore(join(root, 'logs.db'));
  const sink = new StoreSink(store, 'child-observation', { installExitHandlers: false });
  const off = debug.registerSink(sink);
  const policy = loadWorkerFleetPolicy();
  const driverPolicy = policy.drivers['child-harness']!;
  let now = 0;
  try {
    for (const scene of ['happy', 'timeout', 'crash'] as const) {
      const workdir = resolveElanWorkdirContract(facts({ repo: root, runtimeRoot: process.cwd(), run: scene }), POLICY);
      let child: EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill(): boolean };
      const driver = createChildHarnessFleetDriver({
        git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
        rssBytes: () => null,
        start(_argv, _cwd, env) {
          child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(),
            kill: () => { queueMicrotask(() => child.emit('close', null, 'SIGTERM')); return true; } });
          queueMicrotask(() => child.emit('spawn'));
          if (scene !== 'timeout') setTimeout(() => {
            now += expected[scene].elapsedMs;
            if (scene === 'happy') {
              const dir = join(env.ELANOUS_STATE_DIR!, 'graph-runs', 'si-pipeline');
              mkdirSync(dir, { recursive: true });
              writeFileSync(join(dir, 'walk.json'), JSON.stringify({ path: ['implement', 'no-changes'] }));
              child.stdout.emit('data', Buffer.from(JSON.stringify({ stage: 'no-changes', ok: true, graphRunId: 'walk' }) + '\n'));
            }
            child.emit('close', scene === 'happy' ? 0 : null, scene === 'crash' ? 'SIGKILL' : null);
          }, 0);
          return child as unknown as ChildProcess;
        },
      }, { now: () => new Date(now), salvagePushPolicy: null, afterDone: null });
      const { ref } = await driver.spawn({ goal: scene, owner: 'sim', params: { repo: root, workdir,
        brainEnv: { ELANOUS_LLM_MODEL: 'fixture-brain' } } }, driverPolicy, () => {}, policy);
      if (scene === 'timeout') {
        now += expected.timeout.elapsedMs;
        await driver.stop(ref, 'goal timeout: synthetic deadline');
      }
      await driver.cleanup!(ref, driverPolicy);
      await driver.collect(ref, driverPolicy, 'done');
      await driver.collect(ref, driverPolicy, 'done'); // repeated collection must not double-count a harvest
    }
    sink.flush();
    const read = readSupervisorLogsFromStore(store.path);
    const rows = [...read(0, Date.now())].reverse();
    const harvest = rows.filter(r => r.event === 'harvest');
    expect(harvest.map(r => r.data?.ok)).toEqual(expected.ok);
    expect(rows.filter(r => r.event === 'spawn')).toHaveLength(expected.spawn);
    expect(rows.filter(r => r.event === 'node').map(r => r.data?.node)).toEqual(expected.nodes);
    expect(rows.filter(r => r.event === 'abort').map(r => r.data?.reason)).toEqual(expected.abort);
    expect(store.queryAll({ exactCategories: ['child-harness'] }).every(r => r.level === 'info')).toBe(true);
    const report = loadSupervisorMetrics('7d', 0, Date.now(), read);
    expect(report.childHarness).toEqual([{ host: hostname(), brain: 'fixture-brain', ...expected.metrics }]);
    expect(formatSupervisorMetrics(report)).toContain('success 1/3 (33.3%) · lost minutes 5.00');
    const cli = new Command();
    let output = '';
    registerSupervisorMetricsCommand(cli, { read, write: text => { output += text; } });
    await cli.parseAsync(['metrics', '--json'], { from: 'user' });
    expect(JSON.parse(output).childHarness).toEqual(report.childHarness);
    // Replayed rows and an incomplete capsule cannot inflate completed-run metrics.
    const replay = loadSupervisorMetrics('7d', 0, Date.now(), () => [...rows, ...rows]);
    expect(replay.childHarness).toEqual(report.childHarness);
  } finally { off(); sink.flush(); store.close(); cleanupDirs(); }
});


test('checkpoint: a synthetic timer reaches the real driver snapshot and logs its durable ref', async () => {
  const root = tmp('child-checkpoint-observation-');
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.name', 'sim']);
  git(root, ['config', 'user.email', 'sim@example.invalid']);
  git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base']);
  const ticks: Array<() => void> = [];
  const original = checkpoint.startCapsuleCheckpointer;
  const clock = spyOn(checkpoint, 'startCapsuleCheckpointer').mockImplementation(input => original({ ...input,
    timers: { every: (_ms, fn) => { ticks.push(fn); return () => {}; } } }));
  const rows: Array<Record<string, unknown>> = [];
  const off = debug.registerSink({ name: 'checkpoint-proof', emit: row => {
    if (row.category === 'child-harness' && row.event === 'checkpoint') rows.push(row.data as Record<string, unknown>);
  } });
  let child!: EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill(): boolean };
  try {
    const ship = loadShipToHqPolicy(workerFleetPolicyPath());
    const policy = loadWorkerFleetPolicy();
    const driverPolicy = policy.drivers['child-harness']!;
    const workdir = resolveElanWorkdirContract(facts({ repo: root, runtimeRoot: process.cwd() }), POLICY);
    const driver = createChildHarnessFleetDriver({ git, rssBytes: () => null,
      start(_argv, cwd) {
        writeFileSync(join(cwd, 'work.txt'), 'durable checkpoint work');
        child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(),
          kill: () => { queueMicrotask(() => child.emit('close', null, 'SIGTERM')); return true; } });
        queueMicrotask(() => child.emit('spawn'));
        return child as unknown as ChildProcess;
      },
    }, { shipToHqPolicy: ship, env: { [ship.env]: ship.value }, afterDone: null });
    const { ref } = await driver.spawn({ goal: 'checkpoint', owner: 'sim', params: { repo: root, workdir } }, driverPolicy, () => {}, policy);
    try {
      ticks[0]!();
      expect(rows).toHaveLength(expected.checkpoint.count);
      expect(rows[0]?.reason).toBe(expected.checkpoint.reason);
      expect(git(root, ['show', `${rows[0]!.head}:work.txt`]).trim()).toBe(expected.checkpoint.content);
    } finally {
      await driver.stop(ref, 'checkpoint proof complete');
      await driver.cleanup!(ref, driverPolicy);
    }
  } finally { clock.mockRestore(); off(); cleanupDirs(); }
});

test('metrics separates brain/host pairs and refuses malformed or unfinished samples', () => {
  const data = [
    { capsuleId: 'one', host: 'host-a', brain: 'brain-a', ok: true, elapsedMs: 60000 },
    { capsuleId: 'two', host: 'host-a', brain: 'brain-b', ok: false, elapsedMs: 120000 },
    { capsuleId: 'three', host: 'host-b', brain: 'brain-a', ok: false, elapsedMs: 180000 },
    { capsuleId: 'four', host: 'host-b', brain: null, ok: true, elapsedMs: -1 },
  ];
  const report = loadSupervisorMetrics('7d', 0, 1, () => data.map(d => ({
    tsMs: 0, category: 'child-harness', event: 'harvest', data: d,
  })).concat([{ tsMs: 0, category: 'child-harness', event: 'spawn', data: data[0]! }]));
  expect(report.childHarness).toEqual(expected.groups);
});
