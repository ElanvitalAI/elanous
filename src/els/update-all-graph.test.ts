// UPDATE-ALL-GRAPH sims: the real graph YAML's edges walked node by node over the real step logic, with synthetic hosts ·
// seats · rail door · incident ledger (kit/incident with the real policy.yaml in a temp root). Expected values are literals.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadIncidentPolicy, raise, readIncidents, resolve as resolveIncident, type IncidentIo } from '../kit/incident/index.js';
import { loadLiaisonMap } from '../kit/liaison/index.js';
import { detectorOwnerRefusal, readTriggerDecl } from '../loops/trigger-registry.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import type { UpdateAllDeps, UpdatePane, UpdateSeatRow } from './update-all.js';
import { updateAllIncidentOwner } from './update-all-incident.js';
import { renderUpdateAllWave, runUpdateAllStep, type BatonPort, type RailPort, type UpdateAllGraphInput, type UpdateAllStep } from './update-all-graph.js';
import { fileWaveIo, type UpdateWave } from './update-all-wave.js';
import { readSeatUpdateHold, writeSeatUpdateHold, type SeatUpdateHold } from './seat-update-hold.js';

const ROOT = resolve(import.meta.dir, '../..');
const GRAPH = join(ROOT, 'graphs/triggers/els-update-all.yaml');
const DESIRED = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

interface Graph { entry_node: string; terminal_nodes: string[]; edges: { from: string; map: Record<string, string> }[] }
const graph = parse(readFileSync(GRAPH, 'utf8')) as Graph;

interface World {
  root: string;
  rail: { opened: { actor: string | null; target: string | null }[]; closed: { id: string; rc: number; outcome: string }[]; incidents: string[] };
  migrated: string[];
  io: IncidentIo;
  clock: number;
}

function world(): World {
  const root = mkdtempSync(join(tmpdir(), 'update-all-graph-'));
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy.yaml does not parse');
  return { root, rail: { opened: [], closed: [], incidents: [] }, migrated: [], io: { stateRoot: root, policy, notify: () => {} }, clock: Date.parse('2026-12-01T09:20:00Z') };
}

function railPort(w: World): RailPort {
  return {
    open: (actor, target) => {
      w.rail.opened.push({ actor: actor?.actor ?? null, target });
      if (!actor) { w.rail.incidents.push('rail-actor-missing:simhost:update-all'); return { ok: false, reason: 'no actor', incidentKey: 'rail-actor-missing:simhost:update-all' }; }
      return { ok: true, id: `rail-${w.rail.opened.length}` };
    },
    close: (id, _actor, r) => { w.rail.closed.push({ id, rc: r.rc, outcome: r.outcome }); },
  };
}

/** Walk the real YAML: entry → step → its outcome edge → … until a terminal. Returns the visited nodes with outcomes. */
async function walk(w: World, runId: string, input: UpdateAllGraphInput, deps: () => UpdateAllDeps, liveActor: { actor: string; basis: string } | null = null, baton?: BatonPort, hold?: () => SeatUpdateHold | null): Promise<string[]> {
  const trail: string[] = [];
  let node = graph.entry_node;
  while (!graph.terminal_nodes.includes(node)) {
    // A node that throws exits non-zero with {"outcome":"error"} in the live entry (update-all-graph-node.ts) — same here.
    const r = await runUpdateAllStep(node as UpdateAllStep, {
      wave: fileWaveIo(w.root), now: () => new Date(w.clock), runId, input, liveActor: () => liveActor, rail: railPort(w),
      deps: () => deps(),
      incidents: { raise: (i, now) => raise(w.io, i, now), resolve: (k, m, now) => resolveIncident(w.io, k, m, now),
        listOpenKeys: () => readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => i.key) },
      sliceMs: 5_000,
      ...(baton ? { baton } : {}),
      ...(hold ? { hold } : {}),
    }).catch((): { outcome: string } => ({ outcome: 'error' }));
    trail.push(`${node}:${r.outcome}`);
    const edge = graph.edges.find(e => e.from === node)!;
    node = edge.map[r.outcome]!;
    if (!node) throw new Error(`no edge for ${trail.at(-1)}`);
  }
  trail.push(node);
  return trail;
}

const pane = (seat: string, pid: number): UpdatePane => ({ address: `simhost:w1/t1/${seat}`, host: 'simhost', reach: 'local', seat, state: 'idle', cwd: `/seats/${seat}`, pid, kind: 'eln' });
const row = (seat: string, pid: number, sha: string, startedAt = 1): UpdateSeatRow =>
  ({ id: `tui:${pid}`, ownerPid: pid, alive: true, kind: 'tui', seat, workdir: `/seats/${seat}`, sessionId: `s-${seat}`, startedAt, build: { sha, source: 'installed' } });

function deps(w: World, o: { hosts?: { name: string; reach: string }[]; panes: UpdatePane[]; seats: () => UpdateSeatRow[] }): UpdateAllDeps {
  return {
    sender: () => 'OP',
    target: () => ({ desired: DESIRED, installed: DESIRED }),
    list: async () => ({ hosts: o.hosts ?? [{ name: 'simhost', reach: 'local' }], panes: o.panes }),
    seats: o.seats,
    // After a turn-boundary restart the new TUI runs under the pane's process (pid + 1 here).
    processTree: () => new Map([[11, 10], [21, 20], [71, 70]]),
    migrate: async seat => { w.migrated.push(seat); return { status: 'success', reason: 'waiting' }; },
    sleep: async ms => { w.clock += ms; },
    now: () => w.clock,
  };
}

test('graph YAML: v2 template parses · the trigger declares RELEASE-ROCKET as its owner supervisor · that agent supervises it back', () => {
  const parsed = parseGraphTemplateYaml(readFileSync(GRAPH, 'utf8'), GRAPH);
  expect(parsed.errors ?? []).toEqual([]);
  const decl = readTriggerDecl('graphs/triggers/els-update-all.yaml', ROOT);
  expect(decl.graphId).toBe('els-update-all');
  expect(decl.supervisor).toBe('release-rocket');
  expect(detectorOwnerRefusal(decl, join(ROOT, 'graphs/loop-agents'))).toBeNull();
  expect(readFileSync(join(ROOT, 'graphs/loop-agents/release-rocket/agent.yaml'), 'utf8')).toContain('{ graph: els-update-all, kpis: [late_milestones] }');
});

test('R&R: every update-all incident key has one repair owner from the liaison map — RELEASE-ROCKET, GUARDIAN and OP subscribe', () => {
  const map = loadLiaisonMap();
  expect(map).not.toBeNull();
  for (const key of ['els-update-all-remote:hostc', 'unidentified-tab-stale:hosta:w/t/1', 'els-update-all:local-els-owner-unavailable', 'els-update-all:turn-boundary-wait-exhausted'])
    expect(updateAllIncidentOwner(key, map)).toBe('RELEASE-ROCKET');
  const ev = map!.events.find(e => e.kind === 'els-update-all')!;
  expect(ev.subscribers).toEqual(['GUARDIAN', 'OP']);
  // No map → the rail stage owner (graphs/policies/stage-ledger/rail.yaml), never a constant in code.
  expect(updateAllIncidentOwner('els-update-all:x', null, () => 'RELEASE-ROCKET')).toBe('RELEASE-ROCKET');
  expect(updateAllIncidentOwner('els-update-all:x', null, () => null)).toBeNull();
});

test('(a) no actor: the actor node is refused at the rail door, an incident opens, nothing installs or moves', async () => {
  const w = world();
  try {
    const trail = await walk(w, 'run-a', { launch: 'cli', sender: 'OP', actor: null }, () => deps(w, { panes: [pane('TC', 10)], seats: () => [row('TC', 10, OLD)] }));
    expect(trail).toEqual(['actor:refused', 'failed']);
    expect(w.rail.incidents).toEqual(['rail-actor-missing:simhost:update-all']);
    expect(w.migrated).toEqual([]);
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.phase).toBe('failed');
    expect(wave.rc).toBe(1);
    const out = renderUpdateAllWave(wave, { outcome: 'refused', detail: 'no actor · incident rail-actor-missing:simhost:update-all' }, '/seats/OP');
    expect(out.rc).toBe(1);
    expect(out.stderr).toBe('els update-all: rail ledger refused: no actor · incident rail-actor-missing:simhost:update-all\n');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(b) a seat past the slice stays carried in the wave ledger; the next tick verifies it without a second migrate', async () => {
  const w = world();
  try {
    let restarted = false;
    const seats = () => [row('TC', 10, DESIRED), restarted ? row('MK', 21, DESIRED, 2) : row('MK', 20, OLD)];
    const d = () => deps(w, { panes: [pane('TC', 10), pane('MK', 20)], seats });
    const first = await walk(w, 'run-b1', { launch: 'cli', sender: 'OP', actor: 'OP', actorBasis: 'caller', expectedDesired: DESIRED }, d);
    expect(first).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:waiting', 'baton:ok', 'report:waiting', 'done']);
    let wave: UpdateWave = fileWaveIo(w.root).read()!;
    expect(wave.phase).toBe('waiting');
    expect(wave.rc).toBe(0);
    expect(wave.lock).toBeNull();
    expect(Object.keys(wave.waits)).toEqual(['MK']);
    expect(wave.waits.MK).toMatchObject({ tab: 'simhost:w1/t1/MK', rowId: 'tui:20', ownerPid: 20, sessionId: 's-MK', cwd: '/seats/MK' });
    expect(w.migrated).toEqual(['MK']);
    const printed = renderUpdateAllWave(wave, { outcome: 'ok' }, '/seats/OP');
    expect(printed.stdout).toContain('Carried to the next tick: 1 seat(s) at their turn boundary (MK) — graph els-update-all resumes them');
    expect(printed.rc).toBe(0);
    const earlierWave = { ...wave, install: 'updated', rc: 1 };
    const carried = renderUpdateAllWave(earlierWave, { outcome: 'ok' }, '/seats/OP');
    expect(carried.rc).toBe(0);
    expect(carried.stdout).toContain('Carried to the next tick: 1 seat(s) at their turn boundary (MK)');
    const failed = renderUpdateAllWave({
      ...earlierWave, rows: [...earlierWave.rows, { tab: 'simhost:w1/t1/TC', seat: 'TC', result: 'failed', detail: 'migration refused' }],
    }, { outcome: 'ok' }, '/seats/OP');
    expect(failed.rc).toBe(1);
    // RAIL-RELIABILITY-1210 (12-10 11:29 · 11:40 rails): «not finished» is in-progress (75), never the rail's failure rc 1.
    const busy = renderUpdateAllWave(wave, { outcome: 'busy', detail: 'wave held by run other' }, '/seats/OP');
    expect(busy.rc).toBe(75);
    expect(busy.stderr).toContain('in-progress');
    const running = renderUpdateAllWave({ ...wave, rc: null, phase: 'waiting', lock: { runId: 'run-live', at: new Date(w.clock).toISOString() },
      rows: [...wave.rows, { tab: 'simhost:w1/t1/OP', seat: 'OP', result: 'waiting', detail: 'OP not restarted this wave: acting-unhealthy' }] } as UpdateWave, { outcome: 'ok' }, '/seats/OP');
    expect(running.rc).toBe(75);
    expect(running.stdout).toContain('In progress: wave run-live continues in graph els-update-all (updated 1 · carried 2');
    const runningFailed = renderUpdateAllWave({ ...wave, rc: null, lock: { runId: 'run-live', at: new Date(w.clock).toISOString() },
      rows: [...wave.rows, { tab: 'simhost:w1/t1/TC', seat: 'TC', result: 'failed', detail: 'migration refused' }] } as UpdateWave, { outcome: 'ok' }, '/seats/OP');
    expect(runningFailed.rc).toBe(1);
    // A finished wave whose only open row is the deferred OP baton (retired/unhealthy OP tab) is rc 0, not a rail failure.
    const opDeferred = renderUpdateAllWave({ ...wave, waits: {}, phase: 'done', rc: 0,
      rows: [...wave.rows, { tab: 'simhost:w1/t1/OP', seat: 'OP', result: 'waiting', detail: 'OP not restarted this wave: acting-unhealthy' }] } as UpdateWave, { outcome: 'ok' }, '/seats/OP');
    expect(opDeferred.rc).toBe(0);
    // The rail's 7 min cap kills nothing here: the waiting seat is on disk. A tick (no CLI input) resumes it.
    restarted = true;
    w.clock += 120_000;
    const tick = await walk(w, 'run-b2', { launch: 'tick' }, d);
    expect(tick).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:ok', 'baton:ok', 'report:ok', 'done']);
    expect(w.migrated).toEqual(['MK']);
    wave = fileWaveIo(w.root).read()!;
    expect(wave.phase).toBe('done');
    expect(wave.rc).toBe(0);
    expect(wave.ticks).toBe(2);
    expect(wave.rows.map(r => `${r.seat}|${r.result}`)).toEqual(['TC|updated', 'MK|updated']);
    expect(w.rail.closed).toEqual([{ id: 'rail-1', rc: 0, outcome: 'ok' }, { id: 'rail-2', rc: 0, outcome: 'ok' }]);
    // A further tick finds nothing to resume.
    expect(await walk(w, 'run-b3', { launch: 'tick' }, d)).toEqual(['actor:idle', 'done']);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(b2) a wave still waiting after the tick budget is exhausted: failed with one RELEASE-ROCKET incident', async () => {
  const w = world();
  try {
    const d = () => deps(w, { panes: [pane('UX', 20)], seats: () => [row('UX', 20, OLD)] });
    await walk(w, 'run-x1', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d);
    w.clock += 4 * 60 * 60 * 1000;
    expect(await walk(w, 'run-x2', { launch: 'tick' }, d)).toEqual(['actor:exhausted', 'report:fail', 'failed']);
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.phase).toBe('failed');
    expect(wave.reason).toBe('turn-boundary-wait-exhausted');
    expect(readIncidents(w.io).map(i => [i.key, i.owner])).toEqual([['els-update-all:turn-boundary-wait-exhausted', 'RELEASE-ROCKET']]);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(c) local els owner unavailable: enumerate fails, rc 1, one incident to RELEASE-ROCKET — never «unknown number» with rc 0', async () => {
  const w = world();
  try {
    const d = () => deps(w, { hosts: [{ name: 'remote1', reach: 'up' }], panes: [], seats: () => [] });
    const trail = await walk(w, 'run-c', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d);
    expect(trail).toEqual(['actor:ok', 'install:ok', 'enumerate:fail', 'report:fail', 'failed']);
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.rc).toBe(1);
    expect(wave.phase).toBe('failed');
    expect(wave.reason).toBe('local-els-owner-unavailable');
    expect(w.migrated).toEqual([]);
    expect(readIncidents(w.io).map(i => [i.key, i.owner])).toEqual([['els-update-all:local-els-owner-unavailable', 'RELEASE-ROCKET']]);
    expect(w.rail.closed).toEqual([{ id: 'rail-1', rc: 1, outcome: 'failed' }]);
    const out = renderUpdateAllWave(wave, { outcome: 'ok' }, '/seats/OP');
    expect(out.rc).toBe(1);
    expect(out.stdout.split('\n')[0]).toBe('els update-all: local-els-owner-unavailable');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(d) E4 normal wave: two local seats move, one remote host caught up in its own node, table printed, rc 0', async () => {
  const w = world();
  try {
    let ticks = 0;
    const remotePane: UpdatePane = { address: 'remote1:w1/t1/HAND-01', host: 'remote1', reach: 'up', seat: 'HAND-01', state: 'idle', cwd: '/seats/HAND-01', pid: 70, kind: 'eln' };
    const d = (): UpdateAllDeps => ({
      ...deps(w, { hosts: [{ name: 'simhost', reach: 'local' }, { name: 'remote1', reach: 'up' }], panes: [pane('TC', 10), pane('UX', 20), remotePane],
        seats: () => ticks ? [row('TC', 11, DESIRED, 2), row('UX', 21, DESIRED, 2)] : [row('TC', 10, OLD), row('UX', 20, OLD)] }),
      sleep: async ms => { w.clock += ms; ticks++; },
      remoteUpdate: async (_host, panes) => ({ result: 'updated', detail: 'SSH simulated', requested: 1,
        panes: panes.map(p => ({ tab: p.address, seat: p.seat ?? '', result: 'updated' as const, detail: DESIRED.slice(0, 12) })) }),
    });
    const trail = await walk(w, 'run-d', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d);
    expect(trail).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:ok', 'baton:ok', 'report:ok', 'done']);
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.targets).toEqual({ local: 2, remote: 1 });
    expect(wave.requested).toBe(3);
    expect(wave.remote.remote1).toMatchObject({ result: 'updated', attempts: 1 });
    expect(w.migrated).toEqual(['TC', 'UX']);
    const out = renderUpdateAllWave(wave, { outcome: 'ok' }, '/seats/OP');
    expect(out.rc).toBe(0);
    expect(out.stdout).toBe([
      'Done: migrated 3 · waiting 0 · unreachable 0',
      'eln tabs: migrated 3 / waiting 0 / unreachable 0 · other runtimes: 0 (no migration needed)',
      '| Tab | Seat | Runtime | Result | Detail |',
      '|---|---|---|---|---|',
      '| remote1:* |  | unknown | updated | SSH simulated |',
      '| remote1:w1/t1/HAND-01 | HAND-01 | eln | updated | aaaaaaaaaaaa |',
      '| simhost:w1/t1/TC | TC | eln | updated | aaaaaaaaaaaa |',
      '| simhost:w1/t1/UX | UX | eln | updated | aaaaaaaaaaaa |',
      '',
    ].join('\n'));
    expect(readIncidents(w.io)).toEqual([]);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('single flight: a wave held by a live run answers busy to a second launch; a stale lock is taken over', async () => {
  const w = world();
  try {
    const io = fileWaveIo(w.root);
    const d = () => deps(w, { panes: [pane('UX', 20)], seats: () => [row('UX', 20, OLD)] });
    await walk(w, 'run-s1', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d);
    const held = io.read()!;
    io.write({ ...held, lock: { runId: 'run-live', at: new Date(w.clock).toISOString() } });
    expect(await walk(w, 'run-s2', { launch: 'tick' }, d)).toEqual(['actor:busy', 'done']);
    w.clock += 16 * 60 * 1000;
    expect((await walk(w, 'run-s3', { launch: 'tick' }, d))[0]).toBe('actor:ok');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('baton: a crashed migrate (error) still passes the baton node, which returns the automatic lease once OP is live on desired', async () => {
  const w = world();
  try {
    const returned: string[] = [];
    let lease: { owner: string; acting: string } | null = { owner: 'OP', acting: 'TC' };
    const baton: BatonPort = { status: async () => lease, giveBack: async memo => { returned.push(memo); lease = null; return true; } };
    // OP restarted in place on the desired build (same pid 30, newer startedAt). The first seat-ledger read (inside migrate) crashes.
    let reads = 0;
    const seats = (): UpdateSeatRow[] => { if (++reads === 1) throw new Error('pty manifest read crashed'); return [row('TC', 10, DESIRED), row('OP', 30, DESIRED, Date.parse('2026-12-01T09:21:00Z'))]; };
    expect(graph.edges.find(e => e.from === 'migrate')!.map).toEqual({ ok: 'baton', waiting: 'baton', fail: 'baton', error: 'baton' });
    const trail = await walk(w, 'run-bt', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, () => deps(w, { panes: [pane('TC', 10)], seats }), null, baton);
    expect(trail).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:error', 'baton:ok', 'report:fail', 'failed']);
    expect(returned).toEqual(['update-all graph: OP live on aaaaaaaaaaaa — lease TC → OP returned']);
    expect(lease).toBeNull();
    expect(fileWaveIo(w.root).read()!.lock).toBeNull();
    expect(w.rail.closed).toEqual([{ id: 'rail-1', rc: 1, outcome: 'failed' }]);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('baton: OP still old → the lease is kept (no premature return); a manual lease is never touched', async () => {
  const w = world();
  try {
    const returned: string[] = [];
    let lease: { owner: string; acting: string } | null = { owner: 'OP', acting: 'TC' };
    const baton: BatonPort = { status: async () => lease, giveBack: async memo => { returned.push(memo); return true; } };
    const d = () => deps(w, { panes: [pane('TC', 10)], seats: () => [row('TC', 10, DESIRED), row('OP', 30, OLD)] });
    await walk(w, 'run-bk', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d, null, baton);
    expect(returned).toEqual([]);
    lease = { owner: 'OP', acting: 'MK' };
    await walk(w, 'run-bm', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, () => deps(w, { panes: [pane('TC', 10)], seats: () => [row('TC', 10, DESIRED), row('OP', 31, DESIRED, Date.parse('2026-12-01T10:00:00Z'))] }), null, baton);
    expect(returned).toEqual([]);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

// SEAT-UPDATE-HOLD-KNOB — the graph's own migrate step honours the hold ledger: zero moves while
// held, the carried seats survive the hold, and the deadline passing auto-releases so the very
// same tick machinery finishes the wave.
test('(seat-update-hold) a held tick moves nothing and preserves the carries; the deadline passing auto-releases and the tick finishes', async () => {
  const w = world();
  try {
    let restarted = false;
    const seats = () => [row('TC', 10, DESIRED), restarted ? row('UX', 21, DESIRED, 2) : row('UX', 20, OLD)];
    const d = () => deps(w, { panes: [pane('TC', 10), pane('UX', 20)], seats });
    const first = await walk(w, 'run-h1', { launch: 'cli', sender: 'OP', actor: 'OP', actorBasis: 'caller', expectedDesired: DESIRED }, d);
    expect(first).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:waiting', 'baton:ok', 'report:waiting', 'done']);
    expect(w.migrated).toEqual(['UX']);                       // UX asked to restart at its boundary; carried for verification
    // The knob goes on mid-flight (a broken build landed) with a deadline two minutes out.
    writeSeatUpdateHold(w.root, { reason: '깨진 판 회피 — 터미널 부팅 결함', until: new Date(w.clock + 2 * 60_000).toISOString(), owner: 'OP' }, new Date(w.clock));
    w.clock += 30_000;
    const held = await walk(w, 'run-h2', { launch: 'tick' }, d, null, undefined, () => readSeatUpdateHold(w.root, new Date(w.clock)));
    expect(held).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:waiting', 'baton:ok', 'report:waiting', 'done']);
    expect(w.migrated).toEqual(['UX']);                      // zero new moves while held
    let wave = fileWaveIo(w.root).read()!;
    expect(wave.phase).toBe('waiting');                      // the carry survived the hold
    expect(Object.keys(wave.waits)).toEqual(['UX']);
    // The deadline passes; the hold reads as released; the tick finishes the wave.
    w.clock += 2 * 60_000;
    restarted = true;
    const done = await walk(w, 'run-h3', { launch: 'tick' }, d, null, undefined, () => readSeatUpdateHold(w.root, new Date(w.clock)));
    expect(done).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:ok', 'baton:ok', 'report:ok', 'done']);
    wave = fileWaveIo(w.root).read()!;
    expect(wave.phase).toBe('done');
    expect(wave.rc).toBe(0);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(seat-update-hold) a held migrate step never moves — a direct step drive into an empty wave fails without a single migrate call', async () => {
  const w = world();
  try {
    writeSeatUpdateHold(w.root, { reason: '전면 점검', until: new Date(w.clock + 60_000).toISOString(), owner: 'OP' }, new Date(w.clock));
    const d = () => deps(w, { panes: [pane('TC', 10)], seats: () => [row('TC', 10, OLD)] });
    const trail = await walk(w, 'run-h4', { launch: 'cli', sender: 'OP', actor: 'OP', actorBasis: 'caller', expectedDesired: DESIRED }, d, null, undefined, () => readSeatUpdateHold(w.root, new Date(w.clock)));
    expect(trail).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:waiting', 'baton:ok', 'report:fail', 'failed']);
    expect(w.migrated).toEqual([]);                          // moves 0 — the pane never got a restart request
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.phase).toBe('failed');
    expect(wave.rc).toBe(1);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});


test('rail closes rc 0 with an OP triggers monitor beside a current OP TUI', async () => {
  const w = world();
  try {
    const op = pane('OP', 10);
    const monitor = { ...op, address: 'simhost:w8bfc943b/t/p7138a9cc', pid: 20,
      title: '⏱ triggers (153)', command: ['eln', 'loop', 'trigger', 'triggers', 'OP'] };
    await walk(w, 'triggers-monitor', { launch: 'cli', sender: 'OP', actor: 'OP' }, () => ({
      ...deps(w, { panes: [op, monitor], seats: () => [row('OP', 10, DESIRED)] }),
      seatRuntime: () => 'eln',
    }));
    expect(fileWaveIo(w.root).read()).toMatchObject({ targets: { local: 1, remote: 0 }, requested: 0, rows: [
      { tab: op.address, result: 'updated', replaceMode: 'already-current' },
      { tab: monitor.address, result: 'skipped', cause: 'triggers-monitor' },
    ] });
    expect(w.rail.closed).toEqual([{ id: 'rail-1', rc: 0, outcome: 'ok' }]);
    expect(w.migrated).toEqual([]);
  } finally {
    rmSync(w.root, { recursive: true, force: true });
  }
});
