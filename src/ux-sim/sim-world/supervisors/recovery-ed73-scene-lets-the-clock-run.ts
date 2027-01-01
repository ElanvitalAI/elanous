import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { sweepOpRevival } from '../../../kit/op-mandate/nexus-watch.js';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { acquireTickLock, tickGuardPolicy } from '../../../loops/trigger-tick-guard.js';
import type { SimWorldScenario } from '../types.js';

export async function exercise(root: string) {
  const repo = resolve(import.meta.dir, '../../../..');
  const ledger = join(root, 'elan/organs/op/ceo-ticks.jsonl');
  mkdirSync(root, { recursive: true });
  const db = openTriggerRegistry(root);
  try { registerTrigger(db, readTriggerDecl('graphs/triggers/op-ceo-tick.yaml', repo)); } finally { db.close(); }
  const now = new Date();
  const proc = { startMs: () => now.getTime(), command: () => 'eln loop trigger tick', kill: () => assert.fail('live holder'), toleranceMs: 0 };
  const lock = acquireTickLock(root, { now, proc, policy: tickGuardPolicy(), self: { pid: 123, pidStartedAt: now.toISOString(), at: now.toISOString() } });
  assert.ok(lock.acquired);
  try {
    assert.equal(existsSync(ledger), false, 'the CEO has never ticked');
    const spawn = async (command: string) => {
      const args = Array.from(command.matchAll(/"(?:[^"\\]|\\.)*"/g), m => JSON.parse(m[0]) as string).slice(1);
      const cli = new Command().exitOverride();
      registerTriggerCommands(cli.command('loop'), { stateRoot: root, root: repo, now: () => new Date(), tickLockProcess: proc, hqGate: null, isolate: null, launcher: null });
      await cli.parseAsync(args, { from: 'user' });
      return { code: Number(process.exitCode ?? 0) };
    };
    assert.equal((await sweepOpRevival({ stateRoot: root, spawn })).status, 'restarted');
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, 1, 'the actual CEO graph writes exactly one row despite the overlapping pass');
    assert.ok(Date.parse(rows[0].at) >= now.getTime(), 'the product timestamps its own row');
    assert.equal((await sweepOpRevival({ stateRoot: root, spawn })).status, 'recovered');
    assert.equal(readFileSync(ledger, 'utf8').trim().split('\n').length, 1);
  } finally { lock.release(); }

  // A failed external launch leaves the product's own episode ledger to enforce the retry window.
  const retryRoot = join(root, 'retry');
  mkdirSync(retryRoot, { recursive: true });
  const retryDb = openTriggerRegistry(retryRoot);
  try { registerTrigger(retryDb, readTriggerDecl('graphs/triggers/op-ceo-tick.yaml', repo)); } finally { retryDb.close(); }
  let calls = 0;
  const failedSpawn = async () => { calls++; return { code: 1 }; };
  const first = new Date();
  assert.equal((await sweepOpRevival({ stateRoot: retryRoot, now: first, spawn: failedSpawn })).status, 'restarted');
  // source: graphs/policies/op-mandate.yaml revival.tick_every_min (15 minutes)
  assert.equal((await sweepOpRevival({ stateRoot: retryRoot, now: new Date(first.getTime() + 14 * 60_000), spawn: failedSpawn })).status, 'stale');
  assert.equal(calls, 1);
  // source: graphs/policies/op-mandate.yaml revival.tick_every_min (15 minutes)
  assert.equal((await sweepOpRevival({ stateRoot: retryRoot, now: new Date(first.getTime() + 15 * 60_000), spawn: failedSpawn })).status, 'restarted');
  assert.equal(calls, 2);

  // Repeat the failed launch in a separate universe: only the first external launch fails.
  // The retry enters the same CLI as production, with the clock shared by the watch and trigger.
  const liveRoot = join(root, 'moving-clock');
  mkdirSync(liveRoot, { recursive: true, mode: 0o700 });
  const liveDb = openTriggerRegistry(liveRoot);
  try { registerTrigger(liveDb, readTriggerDecl('graphs/triggers/op-ceo-tick.yaml', repo)); } finally { liveDb.close(); }
  const start = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
  let clock = start;
  let launches = 0;
  const retrySpawn = async (command: string) => {
    launches++;
    if (launches === 1) return { code: 1, error: 'external launch unavailable' };
    const args = Array.from(command.matchAll(/"(?:[^"\\]|\\.)*"/g), m => JSON.parse(m[0]) as string).slice(1);
    const cli = new Command().exitOverride();
    registerTriggerCommands(cli.command('loop'), { stateRoot: liveRoot, root: repo, now: () => clock, hqGate: null, isolate: null, launcher: null });
    const previousStateRoot = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = liveRoot;
    try { await cli.parseAsync(args, { from: 'user' }); }
    finally {
      if (previousStateRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousStateRoot;
    }
    return { code: Number(process.exitCode ?? 0) };
  };
  assert.equal((await sweepOpRevival({ stateRoot: liveRoot, now: clock, spawn: retrySpawn })).status, 'restarted');
  const watchLedger = join(liveRoot, 'elan/organs/op/nexus-watch.jsonl');
  const watchRows = () => readFileSync(watchLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual({ at: watchRows()[0].at, act: watchRows()[0].act, ok: watchRows()[0].ok },
    { at: start.toISOString(), act: 'restart', ok: false }, 'the watch records the failed launch');
  clock = new Date(start.getTime() + 14 * 60_000);
  assert.equal((await sweepOpRevival({ stateRoot: liveRoot, now: clock, spawn: retrySpawn })).status, 'stale');
  assert.equal(launches, 1, 'no launch before the 15-minute retry window');
  clock = new Date(start.getTime() + 15 * 60_000);
  assert.equal((await sweepOpRevival({ stateRoot: liveRoot, now: clock, spawn: retrySpawn })).status, 'restarted');
  assert.equal(launches, 2, 'the failed launch is retried at the policy boundary');
  const firesDb = openTriggerRegistry(liveRoot);
  try {
    const fires = listFires(firesDb, 'op-ceo-tick');
    assert.equal(fires.length, 1, 'the product records the retried CEO trigger');
    assert.equal(fires[0].dispatchedAt, clock.toISOString(), 'the trigger ledger uses the simulated retry time');
  } finally { firesDb.close(); }
  const liveLedger = join(liveRoot, 'elan/organs/op/ceo-ticks.jsonl');
  assert.equal(readFileSync(liveLedger, 'utf8').trim().split('\n').length, 1, 'the retry runs the CEO graph');
  assert.equal((await sweepOpRevival({ stateRoot: liveRoot, now: clock, spawn: retrySpawn })).status, 'recovered');
  assert.equal((await sweepOpRevival({ stateRoot: liveRoot, now: clock, spawn: retrySpawn })).status, 'ok');
  assert.equal(launches, 2, 'the failure does not recur after recovery');
  assert.deepEqual(watchRows().map(row => [row.act, row.at, row.ok ?? null]), [
    ['restart', start.toISOString(), false],
    ['restart', clock.toISOString(), true],
    ['recovered', clock.toISOString(), null],
  ], 'the episode records one failure, one successful retry and recovery');
  assert.equal(readFileSync(liveLedger, 'utf8').trim().split('\n').length, 1, 'recovery does not run the graph again');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECOVERY-ED73-SCENE-LETS-THE-CLOCK-RUN',
  title: 'Recovery retries the stale CEO through the shipped trigger',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const code = `import { exercise } from ${JSON.stringify(import.meta.path)}; await exercise(${JSON.stringify(root)});`;
    const bwrapArgs = [
      'bwrap', '--unshare-net', '--ro-bind', '/', '/', '--bind', root, root,
      '--proc', '/proc', '--dev', '/dev', '--setenv', 'HOME', root,
      '--setenv', 'ELANOUS_STATE_DIR', root, '--setenv', 'ELANOUS_STATE_DIR_SOURCE', 'test',
      '--setenv', 'TMPDIR', root, process.execPath, '-e', code,
    ];
    const sandbox = Bun.spawn(bwrapArgs, { stdout: 'pipe', stderr: 'pipe' });
    const [out, err, status] = await Promise.all([new Response(sandbox.stdout).text(), new Response(sandbox.stderr).text(), sandbox.exited]);
    assert.equal(status, 0, `${out}\n${err}`);
    ctx.recorder.event('recovery', { status: 'recovered' });
    return { ok: true };
  },
}];
