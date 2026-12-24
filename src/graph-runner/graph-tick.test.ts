import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
	import { writePeerEdit, type PeerEditRecord } from '../nexus/api/graph-peer-edit.js';
import { graphTick } from './graph-tick.js';
import { runScheduledGraphTick } from './graph-cli.js';
import { createScheduleSource } from '../workflow-runtime/triggers/schedule-source.js';
import { decideGraphApproval, latestGraphRun, runGraph } from './runner.js';
import { claimGraphTriggerDispatchLease } from '../loops/graph-trigger-dispatch-lease.js';
import type { DecisionEntry } from '../decisions/decision-ledger.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture(): { graph: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'graph-tick-'));
  dirs.push(root);
  const graph = join(root, 'graph.yaml');
  writeFileSync(join(root, 'recipes.yaml'), 'a:\n  command: "printf a"\ngate:\n  approval: "Publish?"\nb:\n  command: "printf b"\n');
  writeFileSync(graph, `graph_id: tick-test
version: 1
entry_node: a
terminal_nodes: [done, failed]
nodes:
  - { node_id: a, kind: agent, recipe: 'cmd:a', max_visits: 1 }
  - { node_id: gate, kind: judge, recipe: 'approval:gate', max_visits: 1 }
  - { node_id: b, kind: agent, recipe: 'cmd:b', max_visits: 1 }
  - { node_id: done, kind: gate, max_visits: 1 }
  - { node_id: failed, kind: gate, max_visits: 1 }
edges:
  - { from: a, to: gate }
  - from: gate
    on: outcome
    map: { ok: b, fail: failed }
  - { from: b, to: done }
`);
  return { graph, root };
}

const ok = async () => ({ stdout: '', stderr: '', exitCode: 0 });

function tick(path: string, options: Parameters<typeof graphTick>[1] = {}) {
  return graphTick(path, { ...options, registryRoot: options.registryRoot ?? options.deps?.root });
}

const peerEdit: PeerEditRecord = { editedBy: 'peer:12345678', version: 'peer-v1', at: '2026-10-08T12:00:00Z' };

function mineFixture(): { graph: string; mineDir: string; root: string } {
  const { graph, root } = fixture();
  const mineDir = join(root, 'mine');
  mkdirSync(mineDir);
  const mineGraph = join(mineDir, 'g1.yaml');
  copyFileSync(graph, mineGraph);
  writeFileSync(mineGraph, readFileSync(mineGraph, 'utf8').replace('graph_id: tick-test', 'graph_id: g1'));
  copyFileSync(join(root, 'recipes.yaml'), join(mineDir, 'recipes.yaml'));
  return { graph: mineGraph, mineDir, root };
}

test('unapproved peer edit refuses a mine graph before creating a run ledger', async () => {
  const { graph, mineDir, root } = mineFixture();
  writePeerEdit(mineDir, 'g1', peerEdit);
  const calls: string[] = [];
  const result = await tick(graph, { mineDir, startIfIdle: true, deps: { root,
    runBash: async (body: string) => { calls.push(body); return ok(); } } });
  expect(result).toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(calls).toEqual([]);
  expect(latestGraphRun('g1', root)).toBeNull();
  expect(existsSync(join(root, 'graph-runs', 'g1'))).toBe(false);
});

test('changing graph_id in a peer-edited mine file cannot evade the file identity gate', async () => {
  const { graph, mineDir, root } = mineFixture();
  writePeerEdit(mineDir, 'g1', peerEdit);
  writeFileSync(graph, readFileSync(graph, 'utf8').replace('graph_id: g1', 'graph_id: g2'));
  const calls: string[] = [];
  const result = await tick(graph, { mineDir, startIfIdle: true, deps: { root,
    runBash: async (body: string) => { calls.push(body); return ok(); } } });
  expect(result).toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(calls).toEqual([]);
  expect(existsSync(join(root, 'graph-runs'))).toBe(false);
  expect(latestGraphRun('g2', root)).toBeNull();
});

test('a mine alias checks the real target filename even when its YAML declares the alias id', async () => {
  const { graph, mineDir, root } = mineFixture();
  writeFileSync(graph, readFileSync(graph, 'utf8').replace('graph_id: g1', 'graph_id: g2'));
  writePeerEdit(mineDir, 'g1', peerEdit);
  const alias = join(mineDir, 'g2.yaml');
  symlinkSync(graph, alias);
  expect(await tick(alias, { mineDir, startIfIdle: true, deps: { root, runBash: ok } }))
    .toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(existsSync(join(root, 'graph-runs'))).toBe(false);
});

test('a mine filename distinct from graph_id also checks the declared id marker', async () => {
  const { graph, mineDir, root } = mineFixture();
  writePeerEdit(mineDir, 'g2', peerEdit);
  writeFileSync(graph, readFileSync(graph, 'utf8').replace('graph_id: g1', 'graph_id: g2'));
  expect(await tick(graph, { mineDir, startIfIdle: true, deps: { root, runBash: ok } }))
    .toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(existsSync(join(root, 'graph-runs'))).toBe(false);
});

test('an unrelated mine filename without an edit marker retains declared-id execution', async () => {
  const { graph, mineDir, root } = mineFixture();
  writeFileSync(graph, readFileSync(graph, 'utf8').replace('graph_id: g1', 'graph_id: g2'));
  const result = await tick(graph, { mineDir, startIfIdle: true, deps: { root, runBash: ok } });
  expect(result).toMatchObject({ action: 'started', status: 'awaiting-approval' });
  expect(latestGraphRun('g2', root)?.runId).toBe(result.runId);
});

test('matching owner approval permits a mine graph to start', async () => {
  const { graph, mineDir, root } = mineFixture();
  writePeerEdit(mineDir, 'g1', { ...peerEdit, approved: { version: peerEdit.version, at: '2026-10-08T13:00:00Z' } });
  const calls: string[] = [];
  const result = await tick(graph, { mineDir, startIfIdle: true, deps: { root,
    runBash: async (body: string) => { calls.push(body); return ok(); } } });
  expect(result).toMatchObject({ action: 'started', status: 'awaiting-approval' });
  expect(latestGraphRun('g1', root)?.runId).toBe(result.runId);
  expect(calls).toEqual(['printf a']);
});

test('production graph tick persists its run-bound dispatch lease and releases ownership after execution', async () => {
  const { graph, root } = fixture();
  const triggerId = 'scheduled-graph-tick';
  const dedupeKey = 'timer-window-2026-11-10T12:00Z';
  const result = await tick(graph, { startIfIdle: true, triggerId, dedupeKey, registryRoot: root,
    deps: { root, runBash: ok } });
  expect(result).toMatchObject({ action: 'started', status: 'awaiting-approval' });
  if (!result.runId) throw new Error('production graph tick returned no run ID');

  const db = new Database(join(root, 'graph-trigger-registry.db'));
  try {
    const row = db.query(`SELECT graph_id AS graphId, run_id AS runId, state_root AS stateRoot,
        dispatch_owner AS owner, dispatch_lease_expires_at AS expiresAt
      FROM graph_trigger_dispatch_leases WHERE trigger_id = ? AND dedupe_key = ?`)
      .get(triggerId, dedupeKey) as { graphId: string; runId: string; stateRoot: string; owner: string | null; expiresAt: number | null } | null;
    expect(row).not.toBeNull();
    if (!row) throw new Error('production graph tick did not persist its dispatch lease');
    expect(row.graphId).toBe('tick-test');
    expect(row.runId).toBe(result.runId);
    expect(row.stateRoot).toBe(root);
    expect(row.owner).toBeNull();
    expect(row.expiresAt).toBeNull();
  } finally { db.close(); }
});

test('expired graph tick lease reclaims a live stale lock and resumes the originally bound run ID', async () => {
  const { graph, root } = fixture();
  const triggerId = 'scheduled-graph-tick';
  const dedupeKey = 'retry-after-claim-before-persist';
  const runId = 'graph-original-delivery-run';
  const stale = claimGraphTriggerDispatchLease({ triggerId, dedupeKey, graphId: 'tick-test', runId },
    { registryRoot: root, stateRoot: root, now: () => 100, leaseMs: 10 });
  expect(stale.claimed).toBe(true);
  if (!stale.claimed) throw new Error('stale dispatch lease was not created');
  const lock = join(root, 'graph-runs', 'tick-test', '.tick.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner'), `${process.pid}\n${stale.lease.owner}`);

  const result = await tick(graph, { startIfIdle: true, triggerId, dedupeKey, registryRoot: root,
    deps: { root, runBash: ok } });
  expect(result).toMatchObject({ action: 'started', runId, status: 'awaiting-approval' });
  expect(latestGraphRun('tick-test', root)?.runId).toBe(runId);
});

test('peer edit blocks a pending mine run from advancing even after graph approval', async () => {
  const { graph, mineDir, root } = mineFixture();
  const calls: string[] = [];
  const deps = { root, runBash: async (body: string) => { calls.push(body); return ok(); } };
  const started = await tick(graph, { mineDir, startIfIdle: true, deps });
  decideGraphApproval('g1', started.runId!, 'approved', 'owner', root);
  const before = readFileSync(join(root, 'graph-runs', 'g1', `${started.runId}.json`), 'utf8');
  writePeerEdit(mineDir, 'g1', peerEdit);
  expect(await tick(graph, { mineDir, deps })).toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(readFileSync(join(root, 'graph-runs', 'g1', `${started.runId}.json`), 'utf8')).toBe(before);
  expect(calls).toEqual(['printf a']);
});

test('a peer edit during asynchronous execution stops the active tick and blocks the next tick', async () => {
  const { graph, mineDir, root } = mineFixture();
  const calls: string[] = [];
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const executing = new Promise<void>((resolve) => { entered = resolve; });
  const deps = { root, runBash: async (body: string) => {
    calls.push(body);
    if (body === 'printf a') { entered(); await held; }
    return ok();
  } };
  const active = tick(graph, { mineDir, startIfIdle: true, deps });
  await executing;
  writePeerEdit(mineDir, 'g1', peerEdit);
  release();
  expect(await active).toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  const before = latestGraphRun('g1', root);
  expect(before?.nodes.map(node => node.nodeId)).toEqual(['a']);
  expect(await tick(graph, { mineDir, deps })).toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(latestGraphRun('g1', root)).toEqual(before);
  writePeerEdit(mineDir, 'g1', { ...peerEdit, approved: { version: peerEdit.version, at: '2026-10-08T13:00:00Z' } });
  expect(await tick(graph, { mineDir, deps })).toMatchObject({ action: 'resumed', status: 'awaiting-approval' });
  expect(calls).toEqual(['printf a']);
});

test('an unapproved edit arriving during a node stops the same tick before its next node', async () => {
  const { graph, mineDir, root } = mineFixture();
  writeFileSync(graph, `graph_id: g1
version: 1
entry_node: a
terminal_nodes: [done, failed]
nodes:
  - { node_id: a, kind: agent, recipe: 'cmd:a', max_visits: 1 }
  - { node_id: b, kind: agent, recipe: 'cmd:b', max_visits: 1 }
  - { node_id: done, kind: gate, max_visits: 1 }
  - { node_id: failed, kind: gate, max_visits: 1 }
edges:
  - { from: a, to: b }
  - { from: b, to: done }
`);
  const calls: string[] = [];
  const result = await tick(graph, { mineDir, startIfIdle: true, deps: { root,
    runBash: async (body: string) => {
      calls.push(body);
      if (body === 'printf a') { await Promise.resolve(); writePeerEdit(mineDir, 'g1', peerEdit); }
      return ok();
    } } });
  expect(result).toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(calls).toEqual(['printf a']);
  expect(latestGraphRun('g1', root)?.nodes.map(node => node.nodeId)).toEqual(['a']);
});

test('a peer edit arriving during notify refuses before the run starts', async () => {
  const { graph, mineDir, root } = mineFixture();
  const calls: string[] = [];
  const result = await tick(graph, { mineDir, startIfIdle: true, deps: { root,
    notify: () => { writePeerEdit(mineDir, 'g1', peerEdit); },
    runBash: async (body: string) => { calls.push(body); return ok(); } } });
  expect(result).toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(latestGraphRun('g1', root)).toBeNull();
  expect(calls).toEqual([]);
});

test('YAML id replaced during notify is checked before running its bytes', async () => {
  const { graph, mineDir, root } = mineFixture();
  const calls: string[] = [];
  const result = await tick(graph, { mineDir, startIfIdle: true, deps: { root,
    notify: () => {
      writeFileSync(graph, readFileSync(graph, 'utf8').replace('graph_id: g1', 'graph_id: g2'));
      writePeerEdit(mineDir, 'g2', peerEdit);
    },
    runBash: async (body: string) => { calls.push(body); return ok(); } } });
  expect(result).toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(calls).toEqual([]);
  expect(existsSync(join(root, 'graph-runs', 'g2'))).toBe(false);
  expect(latestGraphRun('g1', root)).toBeNull();
});

test('a newly unapproved id during runner setup refuses before any node executes', async () => {
  const { graph, mineDir, root } = mineFixture();
  const original = readFileSync(graph, 'utf8');
  let changed = false;
  const result = await tick(graph, { mineDir, startIfIdle: true, deps: { root,
    processStartMs: () => {
      if (!changed) {
        changed = true;
        writeFileSync(graph, original.replace('graph_id: g1', 'graph_id: g2'));
        writePeerEdit(mineDir, 'g2', peerEdit);
      }
      return Date.now();
    }, runBash: ok } });
  expect(result).toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(latestGraphRun('g1', root)?.nodes).toEqual([]);
  expect(latestGraphRun('g2', root)).toBeNull();
});

test('unreadable peer edit marker refuses a mine graph without a run ledger', async () => {
  const { graph, mineDir, root } = mineFixture();
  mkdirSync(join(mineDir, '.access'));
  writeFileSync(join(mineDir, '.access', 'g1.peer-edit.json'), '{broken');
  expect(await tick(graph, { mineDir, startIfIdle: true, deps: { root, runBash: ok } }))
    .toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unreadable' });
  expect(existsSync(join(root, 'graph-runs', 'g1'))).toBe(false);
});

test('outside graph with the same id does not consult the mine peer edit marker', async () => {
  const { graph, mineDir, root } = mineFixture();
  writePeerEdit(mineDir, 'g1', peerEdit);
  const outside = join(root, 'outside.yaml');
  copyFileSync(graph, outside);
  const result = await tick(outside, { mineDir, startIfIdle: true, deps: { root, runBash: ok } });
  expect(result).toMatchObject({ action: 'started', status: 'awaiting-approval' });
  expect(latestGraphRun('g1', root)?.runId).toBe(result.runId);
});

test('external symlink into mine observes the mine edit marker', async () => {
  const { graph, mineDir, root } = mineFixture();
  writePeerEdit(mineDir, 'g1', peerEdit);
  const outside = join(root, 'outside-link.yaml');
  symlinkSync(graph, outside);
  expect(await tick(outside, { mineDir, startIfIdle: true, deps: { root, runBash: ok } }))
    .toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(latestGraphRun('g1', root)).toBeNull();
});

test('symlink from mine to an outside graph still observes its mine edit marker', async () => {
  const { graph, mineDir, root } = mineFixture();
  writePeerEdit(mineDir, 'g1', peerEdit);
  const outside = join(root, 'outside.yaml');
  copyFileSync(graph, outside);
  rmSync(graph);
  symlinkSync(outside, graph);
  expect(await tick(graph, { mineDir, startIfIdle: true, deps: { root, runBash: ok } }))
    .toEqual({ action: 'refused', status: 'refused', reason: 'peer-edit-unapproved' });
  expect(latestGraphRun('g1', root)).toBeNull();
});

test('idle ticks notify once and leave the run directory empty without an explicit start', async () => {
  const { graph, root } = fixture();
  let notified = 0;
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  const deps = { root, notify: () => { notified++; }, log: (event: string, data: Record<string, unknown>) => { events.push({ event, data }); },
    runBash: async () => { throw new Error('unexpected command'); } };
  expect(await tick(graph, { deps })).toEqual({ action: 'idle' });
  expect(await tick(graph, { deps })).toEqual({ action: 'idle' });
  expect(notified).toBe(2);
  expect(events).toEqual([
    { event: 'tick', data: { graphId: 'tick-test', action: 'idle' } },
    { event: 'tick', data: { graphId: 'tick-test', action: 'idle' } },
  ]);
  expect(latestGraphRun('tick-test', root)).toBeNull();
});

test('explicit start passes input once, then waits without replaying commands even if start is requested again', async () => {
  const { graph, root } = fixture();
  const calls: string[] = [];
  let notified = 0;
  const deps = { root, notify: () => { notified++; }, runBash: async (body: string) => { calls.push(body); return ok(); } };
  const started = await tick(graph, { startIfIdle: true, input: { ticket: 7 }, deps });
  expect(started).toMatchObject({ action: 'started', status: 'awaiting-approval' });
  const waiting = await tick(graph, { startIfIdle: true, deps });
  expect(waiting).toEqual({ action: 'waiting', runId: started.runId, status: 'awaiting-approval' });
  expect(latestGraphRun('tick-test', root)?.input).toEqual({ ticket: 7 });
  expect(calls).toEqual(['printf a']);
  expect(notified).toBe(2);
});

test('an approved run resumes, preserves run id and never replays the first command', async () => {
  const { graph, root } = fixture();
  const calls: string[] = [];
  let notified = 0;
  const deps = { root, notify: () => { notified++; }, runBash: async (body: string) => { calls.push(body); return ok(); } };
  const started = await tick(graph, { startIfIdle: true, deps });
  decideGraphApproval('tick-test', started.runId!, 'approved', 'owner', root);
  expect(await tick(graph, { deps })).toEqual({ action: 'resumed', runId: started.runId, status: 'done' });
  expect(await tick(graph, { deps })).toEqual({ action: 'idle' });
  expect(calls).toEqual(['printf a', 'printf b']);
  expect(notified).toBe(3);
});

test('a tick resumes a parked growth after the decision card is answered', async () => {
  const { graph, root } = fixture();
  writeFileSync(graph, `grow: on\n${readFileSync(graph, 'utf8').replace("  - { from: a, to: gate }", "  - { from: a, on: outcome, map: { ok: gate }, fallback: [{ node: gate, requires: [] }] }")}`);
  writeFileSync(join(root, 'recipes.yaml'), `${readFileSync(join(root, 'recipes.yaml'), 'utf8')}grow:\n  command: 'printf grow'\n`);
  const entries: DecisionEntry[] = [];
  const ledger = { raiseOnce: (value: Record<string, unknown>) => {
    const entry = { ...value, id: 'D-tick', status: 'open' } as DecisionEntry;
    entries.push(entry);
    return entry;
  } };
  const deps = { root, growthScope: 'task-agent' as const, growthDecision: { ledger, list: () => entries },
    runBash: async (body: string) => ({ stdout: body === 'printf a' ? '{"outcome":"new"}\n' : '', stderr: '', exitCode: 0 }),
    growthProposer: () => ({ node: { nodeId: 'grown', kind: 'agent', recipe: 'cmd:grow', maxVisits: 1,
      contract: { inputs: [], tools: 'read-only', outputs: [] } }, returnTo: 'gate', reason: 'grow before approval' }) };
  const first = await tick(graph, { startIfIdle: true, deps });
  expect(first).toMatchObject({ action: 'started', status: 'awaiting-approval' });
  expect(entries).toHaveLength(1);
  expect(await tick(graph, { deps })).toMatchObject({ action: 'waiting', runId: first.runId });
  entries[0] = { ...entries[0]!, status: 'decided', choice: 'a', decidedBy: { kind: 'human' } };
  expect(await tick(graph, { deps })).toMatchObject({ action: 'resumed', runId: first.runId });
  expect(latestGraphRun('tick-test', root)?.path.slice(0, 2)).toEqual(['a', 'grown']);
  expect(entries).toHaveLength(1);
});

test('after a terminal run, a new run starts only when explicitly requested', async () => {
  const { graph, root } = fixture();
  const deps = { root, runBash: ok };
  const first = await tick(graph, { startIfIdle: true, deps });
  decideGraphApproval('tick-test', first.runId!, 'rejected', 'owner', root);
  expect(await tick(graph, { deps })).toEqual({ action: 'resumed', runId: first.runId, status: 'failed' });
  expect(await tick(graph, { deps })).toEqual({ action: 'idle' });
  const next = await tick(graph, { startIfIdle: true, deps });
  expect(next).toMatchObject({ action: 'started', status: 'awaiting-approval' });
  expect(next.runId).not.toBe(first.runId);
});

test('a stale running run resumes through runGraph, not through a new run', async () => {
  const { graph, root } = fixture();
  const original = await runGraph(graph, { runId: 'stale', deps: { root, runBash: ok } });
  const state = JSON.parse(readFileSync(original.statePath, 'utf8'));
  state.status = 'running';
  state.path = ['a'];
  state.nodes = [state.nodes[0]];
  state.executed = 1;
  delete state.pending;
  writeFileSync(original.statePath, JSON.stringify(state));
  const calls: string[] = [];
  let notified = 0;
  const result = await tick(graph, { startIfIdle: true, deps: { root, notify: () => { notified++; }, runBash: async (body: string) => { calls.push(body); return ok(); } } });
  expect(result).toEqual({ action: 'resumed', runId: 'stale', status: 'awaiting-approval' });
  expect(calls).toEqual([]);
  expect(latestGraphRun('tick-test', root)?.nodes.filter((node) => node.nodeId === 'a')).toHaveLength(1);
  expect(notified).toBe(1);
});

test('tick lock excludes a concurrent tick and is removed after both success and notifier failure', async () => {
  const { graph, root } = fixture();
  const lock = join(root, 'graph-runs', 'tick-test', '.tick.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner'), '424242');
  let notified = 0;
  await expect(tick(graph, { startIfIdle: true, deps: { root, isAlive: () => true, notify: () => { notified++; } } })).rejects.toThrow('graph tick already running');
  expect(notified).toBe(0);
  rmSync(lock, { recursive: true });
  await expect(tick(graph, { deps: { root, notify: () => { notified++; throw new Error('delivery failed'); } } })).rejects.toThrow('delivery failed');
  expect(existsSync(lock)).toBe(false);
  expect(await tick(graph, { deps: { root, notify: () => { notified++; } } })).toEqual({ action: 'idle' });
  expect(notified).toBe(2);
});

test('a tick held in the injected notifier prevents another tick from making a decision', async () => {
  const { graph, root } = fixture();
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  const active = tick(graph, { deps: { root, notify: async () => { entered(); await held; } } });
  await started;
  try {
    await expect(tick(graph, { startIfIdle: true, deps: { root } })).rejects.toThrow('graph tick already running');
  } finally { release(); }
  expect(await active).toEqual({ action: 'idle' });
  expect(latestGraphRun('tick-test', root)).toBeNull();
});

test('a dead tick lock is reclaimed before resuming its orphaned running run', async () => {
  const { graph, root } = fixture();
  const original = await runGraph(graph, { runId: 'crashed', deps: { root, runBash: ok } });
  const state = JSON.parse(readFileSync(original.statePath, 'utf8'));
  state.status = 'running';
  state.path = ['a'];
  state.nodes = [state.nodes[0]];
  state.executed = 1;
  delete state.pending;
  writeFileSync(original.statePath, JSON.stringify(state));
  const lock = join(root, 'graph-runs', 'tick-test', '.tick.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner'), '424242');
  const calls: string[] = [];
  expect(await tick(graph, { startIfIdle: true, deps: { root, isAlive: (pid) => pid !== 424242,
    runBash: async (body: string) => { calls.push(body); return ok(); } } }))
    .toEqual({ action: 'resumed', runId: 'crashed', status: 'awaiting-approval' });
  expect(calls).toEqual([]);
  expect(existsSync(lock)).toBe(false);
});

test('a crash just after creating an empty owner file permits the next tick', async () => {
  const { graph, root } = fixture();
  const lock = join(root, 'graph-runs', 'tick-test', '.tick.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner'), '');
  let notified = 0;
  expect(await tick(graph, { deps: { root, notify: () => { notified++; },
    isAlive: () => { throw new Error('empty owner has no pid'); } } })).toEqual({ action: 'idle' });
  expect(notified).toBe(1);
  expect(existsSync(lock)).toBe(false);
});

test('a crash after unlinking the owner still permits recovery', async () => {
  const { graph, root } = fixture();
  const lock = join(root, 'graph-runs', 'tick-test', '.tick.lock');
  mkdirSync(join(root, 'graph-runs', 'tick-test'), { recursive: true });
  mkdirSync(lock);
  expect(await tick(graph, { deps: { root } })).toEqual({ action: 'idle' });
  expect(existsSync(lock)).toBe(false);
});

test('a concurrent recovery cannot reclaim a lock held under flock', async () => {
  const { graph, root } = fixture();
  const lock = join(root, 'graph-runs', 'tick-test', '.tick.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner'), '424242');
  let competing: Promise<unknown> | undefined;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const active = tick(graph, { deps: { root, isAlive: () => {
    competing = tick(graph, { deps: { root, isAlive: () => false } });
    return false;
  }, notify: () => { entered(); return held; } } });
  await started;
  try {
    expect(competing).toBeDefined();
    await expect(competing!).rejects.toThrow('graph tick already running');
  } finally { release(); }
  expect(await active).toEqual({ action: 'idle' });
  expect(existsSync(lock)).toBe(false);
  expect(await tick(graph, { deps: { root } })).toEqual({ action: 'idle' });
});

test('the same schedule occurrence starts one run and a restart does not start another', async () => {
  const { graph, root } = fixture();
  const calls: string[] = [];
  const fire = {
    startIfIdle: true,
    triggerId: 'schedule:schedule:0',
    dedupeKey: 'schedule:0@2026-11-17T15:00:00.000Z',
    deps: { root, runBash: async (body: string) => { calls.push(body); return ok(); } },
  };
  const first = await tick(graph, fire);
  expect(first.action).toBe('started');
  expect(calls).toEqual(['printf a']);
  const again = await tick(graph, fire);
  expect(again.action).toBe('waiting');
  expect(again.runId).toBe(first.runId);
  expect(calls).toEqual(['printf a']);
});

test('a schedule source keys one graph start to the occurrence even when two callbacks drift inside the minute', async () => {
  const { graph, root } = fixture();
  writeFileSync(graph, [
    'graph_id: tick-test',
    'version: 1',
    'entry_node: a',
    'terminal_nodes: [done, failed]',
    'triggers:',
    '  schedule: { type: cron, cron: "0 15 * * *" }',
    'nodes:',
    '  - { node_id: a, kind: agent, recipe: \'cmd:a\', max_visits: 1 }',
    '  - { node_id: done, kind: gate, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, max_visits: 1 }',
    'edges:',
    '  - { from: a, to: done }',
    '',
  ].join('\n'));
  const calls: string[] = [];
  const keys: string[] = [];
  const started: string[] = [];
  let clock = Date.parse('2026-11-17T15:00:00.250Z');
  let callback: (() => Promise<void>) | null = null;
  const source = createScheduleSource({
    now: () => clock,
    cronSchedule: (_expr, cb) => {
      callback = () => Promise.resolve(cb());
      return { stop: () => {} };
    },
  });
  source.subscribeGraph(graph, async fire => {
    keys.push(`${fire.nodeId}@${new Date(fire.scheduledAt).toISOString()}`);
    try {
      const result = await runScheduledGraphTick(graph, fire, {
        root, runBash: async (body: string) => { calls.push(body); return ok(); },
      }, tick);
      started.push(JSON.stringify(result));
    } catch (error) {
      started.push('ERR ' + (error instanceof Error ? error.stack ?? error.message : String(error)));
    }
  });
  await source.start();
  try {
    await callback!();
    clock = Date.parse('2026-11-17T15:00:00.900Z');
    await callback!();
    expect(keys).toEqual(['schedule:0@2026-11-17T15:00:00.000Z', 'schedule:0@2026-11-17T15:00:00.000Z']);
    const first = JSON.parse(started[0] ?? '{}') as { action?: string; runId?: string; status?: string };
    const second = JSON.parse(started[1] ?? '{}') as { action?: string; runId?: string; status?: string };
    expect(first).toEqual({ action: 'started', runId: expect.any(String), status: 'done' });
    expect(second).toEqual({ action: 'idle', runId: first.runId, status: 'done' });
    const saved = JSON.parse(readFileSync(join(root, 'graph-runs', 'tick-test', `${first.runId}.json`), 'utf8')) as {
      status?: string; nodes?: Array<{ nodeId?: string; ok?: boolean; executed?: boolean }>;
    };
    expect(saved.status).toBe('done');
    expect(saved.nodes?.filter(node => node.nodeId === 'a' && node.ok === true && node.executed === true)).toHaveLength(1);
  } finally { await source.stop(); }
});

test('a lock left by a crashed tick (dead owner pid) is taken over; a live owner still excludes', async () => {
  const { graph, root } = fixture();
  const lock = join(root, 'graph-runs', 'tick-test', '.tick.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner'), '424242');
  await expect(tick(graph, { deps: { root, isAlive: () => true } })).rejects.toThrow('graph tick already running: tick-test (pid 424242)');
  expect(await tick(graph, { deps: { root, isAlive: (pid) => pid !== 424242 } })).toEqual({ action: 'idle' });
  expect(existsSync(lock)).toBe(false);
});

test('a v2 weave scheduled through the real source starts once per occurrence', async () => {
  const { graph, root } = fixture();
  writeFileSync(graph, `apiVersion: elanous.dev/graph/v2
graph: { id: tick-test, version: 1.0.0, layer: flow, purpose: scheduled weave }
triggers: { schedule: { type: cron, cron: "0 15 * * *" } }
entry: step
nodes:
  - { id: step, type: gate }
edges:
  - { from: step, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`);
  const targetDir = join(root, 'graphs'); mkdirSync(targetDir);
  writeFileSync(join(targetDir, 'after.yaml'), `apiVersion: elanous.dev/graph/v2
graph: { id: after, version: 1.0.0, layer: flow, purpose: follow schedule }
loop: { trigger: { events: ['weave:tick-test.done'] } }
entry: step
nodes:
  - { id: step, type: gate }
edges:
  - { from: step, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`);
  let callback: (() => Promise<void>) | undefined;
  const results: Array<{action: string; status?: string; runId?: string}> = [];
  const source = createScheduleSource({ now: () => Date.parse('2026-11-17T15:00:00Z'), cronSchedule: (_expr, cb) => {
    callback = () => Promise.resolve(cb()); return { stop() {} };
  } });
  source.subscribeGraph(graph, async fire => { results.push(await runScheduledGraphTick(graph, fire, { root }, tick)); });
  await source.start();
  try {
    expect(callback).toBeDefined();
    await callback!(); await callback!();
    expect(results.map(result => [result.action, result.status])).toEqual([['started', 'done'], ['idle', 'done']]);
    expect(results[1]?.runId).toBe(results[0]?.runId);
    expect(latestGraphRun('after', root)?.status).toBe('done');
  } finally { await source.stop(); }
});
