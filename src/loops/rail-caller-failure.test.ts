import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerTriggerCommands } from './trigger-cli.js';
import { defaultConditionProbes } from './trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from './trigger-registry.js';

test('release caller reports the final rail failure rather than success', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-failed-'));
  const repo = resolve(import.meta.dir, '../..');
  let now = new Date('2026-12-23T00:00:00.000Z');
  const db = openTriggerRegistry(root, repo);
  const attempts: string[] = [];
  const timer = setInterval(() => { now = new Date(+now + 6 * 60_000); }, 300);
  try {
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date(+now - 1000), packageRoot: repo });
    setTriggerStage(db, 'rail', 'live', new Date(+now - 1000));
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now }, hqGate: null, isolate: null,
      runGraph: async (_decl, _input, runId) => { attempts.push(runId); return { status: 'failed', error: 'install refused', runId }; },
      postCard: async () => 'sent',
    });
    await program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=release-graph-exec', 'why=failure test', 'hosts=host-a', '--json'], { from: 'user' });
    expect(process.exitCode).toBe(1);
    expect(attempts).toHaveLength(3);
    expect(db.query("SELECT status, attempt FROM graph_trigger_fires WHERE graph_id = 'rail'").get()).toEqual({ status: 'exception', attempt: 3 });
  } finally {
    clearInterval(timer);
    process.exitCode = 0;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('release caller waits beyond thirty minutes for the final retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-retry-deadline-'));
  const repo = resolve(import.meta.dir, '../..');
  let now = new Date('2026-12-23T00:00:00.000Z');
  const originalNow = Date.now;
  const db = openTriggerRegistry(root, repo);
  const attempts: string[] = [];
  const timer = setInterval(() => { now = new Date(+now + 6 * 60_000); }, 300);
  try {
    Date.now = () => +now;
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date(+now - 1000), packageRoot: repo });
    setTriggerStage(db, 'rail', 'live', new Date(+now - 1000));
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now }, hqGate: null, isolate: null,
      runGraph: async (_decl, _input, runId) => { attempts.push(runId); return { status: 'failed', error: 'install refused', runId }; },
      postCard: async () => 'sent',
    });
    await program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=release-graph-exec', 'why=retry deadline', 'hosts=host-a', '--json'], { from: 'user' });
    expect(attempts).toHaveLength(3);
    expect(process.exitCode).toBe(1);
    expect(db.query("SELECT status, attempt FROM graph_trigger_fires WHERE graph_id = 'rail'").get()).toEqual({ status: 'exception', attempt: 3 });
  } finally {
    Date.now = originalNow;
    clearInterval(timer);
    process.exitCode = 0;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('a shadow rail is refused before recording a release request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-shadow-'));
  const repo = resolve(import.meta.dir, '../..');
  const now = new Date('2026-12-23T00:00:00.000Z');
  const db = openTriggerRegistry(root, repo);
  const attempts: string[] = [];
  try {
    const decl = readTriggerDecl('graphs/ops/rail.yaml', repo);
    const registered = registerTrigger(db, { ...decl, legacy: { kind: 'schedule', id: 'old-rail' } }, { now: new Date(+now - 1000), packageRoot: repo });
    expect(registered.row.stage).toBe('shadow');
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now }, hqGate: null, isolate: null,
      runGraph: async (_decl, _input, runId) => { attempts.push(runId); return { status: 'done', runId }; },
    });
    await program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=release-graph-exec', 'why=shadow', 'hosts=host-a', '--json'], { from: 'user' });
    expect(process.exitCode).toBe(1);
    expect(attempts).toHaveLength(0);
    expect(existsSync(join(root, 'loops', 'trigger-events.jsonl'))).toBe(false);
  } finally {
    process.exitCode = 0;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unregistered hand-response request is refused without leaving an event to run later', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-hand-unregistered-'));
  const repo = resolve(import.meta.dir, '../..');
  try {
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, hqGate: null, isolate: null });
    await program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=hand-response-node', 'why=unregistered', 'hosts=host-a', 'recovery_key=hand-key', '--json'], { from: 'user' });
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(root, 'loops', 'trigger-events.jsonl'))).toBe(false);
  } finally {
    process.exitCode = 0;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a retired rail refuses a release request without recording an event', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-retired-'));
  const repo = resolve(import.meta.dir, '../..');
  const now = new Date('2026-12-23T00:00:00.000Z');
  const db = openTriggerRegistry(root, repo);
  const attempts: string[] = [];
  try {
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date(+now - 1000), packageRoot: repo });
    setTriggerStage(db, 'rail', 'retired', new Date(+now - 1000));
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now }, hqGate: null, isolate: null,
      runGraph: async (_decl, _input, runId) => { attempts.push(runId); return { status: 'done', runId }; },
    });
    await program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=release-graph-exec', 'why=retired', 'hosts=host-a', '--json'], { from: 'user' });
    expect(process.exitCode).toBe(1);
    expect(attempts).toHaveLength(0);
    expect(existsSync(join(root, 'loops', 'trigger-events.jsonl'))).toBe(false);
  } finally {
    process.exitCode = 0;
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unregistered rail request is refused without leaving an event to run later', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-caller-unregistered-'));
  const repo = resolve(import.meta.dir, '../..');
  try {
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, hqGate: null, isolate: null });
    await program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=REL', 'caller=release-graph-exec', 'why=unregistered', 'hosts=host-a', '--json'], { from: 'user' });
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(root, 'loops', 'trigger-events.jsonl'))).toBe(false);
  } finally {
    process.exitCode = 0;
    rmSync(root, { recursive: true, force: true });
  }
});
