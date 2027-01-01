import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerTriggerCommands } from './trigger-cli.js';
import { defaultConditionProbes } from './trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from './trigger-registry.js';

test('release caller waits through cooldown for its own rail outcome', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-cooldown-'));
  const repo = resolve(import.meta.dir, '../..');
  let now = new Date('2026-12-23T00:00:00.000Z');
  const db = openTriggerRegistry(root, repo);
  const inputs: Array<Record<string, unknown>> = [];
  try {
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date(+now - 1000), packageRoot: repo });
    setTriggerStage(db, 'rail', 'live', new Date(+now - 1000));
    mkdirSync(join(root, 'ops-graphs'), { recursive: true });
    const stamp = join(root, 'ops-graphs', 'rail.done');
    writeFileSync(stamp, 'done');
    utimesSync(stamp, now, now);
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now }, hqGate: null, isolate: null,
      runGraph: async (_decl, input, runId) => { inputs.push(input as unknown as Record<string, unknown>); return { status: 'done', runId }; },
    });
    let completed = false;
    const pending = program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=release-graph-exec', 'why=cooldown test', 'hosts=host-a', '--json'], { from: 'user' }).then(() => { completed = true; });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(completed).toBe(false);
    expect(inputs).toHaveLength(0);
    now = new Date(+now + 61 * 60_000);
    await pending;
    expect(process.exitCode ?? 0).toBe(0);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ actor: 'REL', why: 'cooldown test', hosts: 'host-a' });
    expect(db.query("SELECT status FROM graph_trigger_fires WHERE graph_id = 'rail'").get()).toEqual({ status: 'dispatched' });
  } finally {
    process.exitCode = 0;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('release caller reports final failure after cooldown and retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-cooldown-failure-'));
  const repo = resolve(import.meta.dir, '../..');
  let now = new Date('2026-12-23T00:00:00.000Z');
  const db = openTriggerRegistry(root, repo);
  const attempts: string[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date(+now - 1000), packageRoot: repo });
    setTriggerStage(db, 'rail', 'live', new Date(+now - 1000));
    mkdirSync(join(root, 'ops-graphs'), { recursive: true });
    const stamp = join(root, 'ops-graphs', 'rail.done');
    writeFileSync(stamp, 'done');
    utimesSync(stamp, now, now);
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now }, hqGate: null, isolate: null,
      runGraph: async (_decl, _input, runId) => { attempts.push(runId); return { status: 'failed', error: 'install refused', runId }; },
      postCard: async () => 'sent',
    });
    let completed = false;
    const pending = program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=release-graph-exec', 'why=cooldown failure', 'hosts=host-a', '--json'], { from: 'user' }).then(() => { completed = true; });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(completed).toBe(false);
    expect(attempts).toHaveLength(0);
    timer = setInterval(() => { now = new Date(+now + 6 * 60_000); }, 300);
    await pending;
    expect(process.exitCode).toBe(1);
    expect(attempts).toHaveLength(3);
    expect(db.query("SELECT status, attempt FROM graph_trigger_fires WHERE graph_id = 'rail'").get()).toEqual({ status: 'exception', attempt: 3 });
  } finally {
    if (timer) clearInterval(timer);
    process.exitCode = 0;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('release caller stays pending until the exact cooldown expiry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-expiry-'));
  const repo = resolve(import.meta.dir, '../..');
  const start = Date.parse('2026-12-23T00:00:00.000Z');
  let now = new Date(start);
  const db = openTriggerRegistry(root, repo);
  const inputs: Array<Record<string, unknown>> = [];
  try {
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date(start - 1000), packageRoot: repo });
    setTriggerStage(db, 'rail', 'live', new Date(start - 1000));
    mkdirSync(join(root, 'ops-graphs'), { recursive: true });
    const stamp = join(root, 'ops-graphs', 'rail.done');
    writeFileSync(stamp, 'done');
    utimesSync(stamp, now, now);
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now }, hqGate: null, isolate: null,
      runGraph: async (_decl, input, runId) => { inputs.push(input as unknown as Record<string, unknown>); return { status: 'done', runId }; },
    });
    let completed = false;
    const pending = program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=release-graph-exec', 'why=expiry boundary', 'hosts=host-a', '--json'], { from: 'user' }).then(() => { completed = true; });
    now = new Date(start + 59_000);
    await new Promise(resolve => setTimeout(resolve, 1300));
    expect(completed).toBe(false);
    expect(inputs).toHaveLength(0);
    now = new Date(start + 60_000);
    await pending;
    expect(process.exitCode ?? 0).toBe(0);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ actor: 'REL', why: 'expiry boundary', hosts: 'host-a' });
    expect(db.query("SELECT status FROM graph_trigger_fires WHERE graph_id = 'rail'").get()).toEqual({ status: 'dispatched' });
  } finally {
    process.exitCode = 0;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('a numeric-looking recovery key stays text through the rail caller', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-key-'));
  const repo = resolve(import.meta.dir, '../..');
  const now = new Date('2026-12-23T00:00:00.000Z');
  const db = openTriggerRegistry(root, repo);
  const inputs: Array<Record<string, unknown>> = [];
  try {
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date(+now - 1000), packageRoot: repo });
    setTriggerStage(db, 'rail', 'live', new Date(+now - 1000));
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now }, hqGate: null, isolate: null,
      runGraph: async (_decl, input, runId) => { inputs.push(input as unknown as Record<string, unknown>); return { status: 'done', runId }; },
    });
    await program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=hand-response-node', 'why=recovery', 'hosts=host-a', 'recovery_key=0', '--json'], { from: 'user' });
    expect(process.exitCode ?? 0).toBe(0);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ recovery_key: '0' });
  } finally {
    process.exitCode = 0;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('hand-response caller waits through cooldown for its own rail outcome', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-hand-response-cooldown-'));
  const repo = resolve(import.meta.dir, '../..');
  let now = new Date('2026-12-23T00:00:00.000Z');
  const db = openTriggerRegistry(root, repo);
  const inputs: Array<Record<string, unknown>> = [];
  try {
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date(+now - 1000), packageRoot: repo });
    setTriggerStage(db, 'rail', 'live', new Date(+now - 1000));
    mkdirSync(join(root, 'ops-graphs'), { recursive: true });
    const stamp = join(root, 'ops-graphs', 'rail.done');
    writeFileSync(stamp, 'done');
    utimesSync(stamp, now, now);
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now }, hqGate: null, isolate: null,
      runGraph: async (_decl, input, runId) => { inputs.push(input as unknown as Record<string, unknown>); return { status: 'done', runId }; },
    });
    let completed = false;
    const pending = program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=hand-response-node', 'why=hand cooldown test', 'hosts=host-a', 'recovery_key=hand-key', '--json'], { from: 'user' }).then(() => { completed = true; });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(completed).toBe(false);
    expect(inputs).toHaveLength(0);
    now = new Date(+now + 61 * 60_000);
    await pending;
    expect(process.exitCode ?? 0).toBe(0);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ actor: 'REL', recovery_key: 'hand-key' });
    expect(db.query("SELECT status FROM graph_trigger_fires WHERE graph_id = 'rail'").get()).toEqual({ status: 'dispatched' });
  } finally {
    process.exitCode = 0;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
