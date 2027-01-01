// UPDATE-ALL-GRAPH sims: the real graph YAML's edges walked node by node over the real step logic, with synthetic hosts ·
// seats · rail door · incident ledger (kit/incident with the real policy.yaml in a temp root). Expected values are literals.
import { readGraphFile, oldFormText } from '../graph-v2/graph-document.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runRemoteUpdate } from './remote-update.js';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve as resolveIncident, type IncidentIo } from '../kit/incident/index.js';
import { loadLiaisonMap } from '../kit/liaison/index.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { detectorOwnerRefusal, readTriggerDecl } from '../loops/trigger-registry.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import type { UpdateAllDeps, UpdatePane, UpdateSeatRow } from './update-all.js';
import { updateAllIncidentOwner } from './update-all-incident.js';
import { remoteWaitingLag, renderUpdateAllWave, runUpdateAllStep, worldHostClasses, type BatonPort, type RailPort, type UpdateAllGraphInput, type UpdateAllStep } from './update-all-graph.js';
import { fileWaveIo, type UpdateWave } from './update-all-wave.js';
import { fileWaitingSinceIo, waitingSincePath, type WaitingSinceIo } from './remote-waiting-since.js';
import { remoteBuildLagIncidents } from './update-all.js';
import { readSeatUpdateHold, writeSeatUpdateHold, type SeatUpdateHold } from './seat-update-hold.js';

const ROOT = resolve(import.meta.dir, '../..');
const GRAPH = join(ROOT, 'graphs/triggers/els-update-all.yaml');
const DESIRED = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

interface Graph { entry_node: string; terminal_nodes: string[]; edges: { from: string; map: Record<string, string> }[] }
const graph = readGraphFile(GRAPH) as Graph;

interface World {
  root: string;
  rail: { opened: { actor: string | null; target: string | null }[]; closed: { id: string; rc: number; outcome: string }[]; incidents: string[] };
  migrated: string[];
  railDetails: string[];
  io: IncidentIo;
  clock: number;
}

function world(): World {
  const root = mkdtempSync(join(tmpdir(), 'update-all-graph-'));
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy.yaml does not parse');
  return { root, rail: { opened: [], closed: [], incidents: [] }, migrated: [], railDetails: [], io: { stateRoot: root, policy, notify: () => {} }, clock: Date.parse('2026-12-01T09:20:00Z') };
}

function railPort(w: World): RailPort {
  return {
    open: (actor, target) => {
      w.rail.opened.push({ actor: actor?.actor ?? null, target });
      if (!actor) { w.rail.incidents.push('rail-actor-missing:simhost:update-all'); return { ok: false, reason: 'no actor', incidentKey: 'rail-actor-missing:simhost:update-all' }; }
      return { ok: true, id: `rail-${w.rail.opened.length}` };
    },
    close: (id, _actor, r) => { w.rail.closed.push({ id, rc: r.rc, outcome: r.outcome }); w.railDetails.push(r.detail); },
  };
}

/** Walk the real YAML: entry → step → its outcome edge → … until a terminal. Returns the visited nodes with outcomes. */
async function walk(w: World, runId: string, input: UpdateAllGraphInput, deps: () => UpdateAllDeps, liveActor: { actor: string; basis: string } | null = null, baton?: BatonPort, hold?: () => SeatUpdateHold | null, worldHosts?: () => ReadonlyMap<string, 'eligible' | 'deferred'> | null, waitingSince?: WaitingSinceIo): Promise<string[]> {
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
      ...(worldHosts ? { worldHosts } : {}),
      ...(waitingSince ? { waitingSince } : {}),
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
  const parsed = parseGraphTemplateYaml(oldFormText(readFileSync(GRAPH, 'utf8'), GRAPH), GRAPH);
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

test('standing approval follows a newer build before a queued wave starts', async () => {
  const w = world();
  try {
    fileWaveIo(w.root).enqueue('OP', OLD);
    const d = () => deps(w, { panes: [pane('TC', 10)], seats: () => [row('TC', 10, DESIRED)] });
    const trail = await walk(w, 'newest-build', { launch: 'tick' }, d);
    expect(trail).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:ok', 'baton:ok', 'report:ok', 'done']);
    expect(fileWaveIo(w.root).read()?.desired).toBe(DESIRED);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('standing wave revisits four migrated tabs after the desired build changes', async () => {
  const w = world();
  try {
    const names = Array.from({ length: 10 }, (_, i) => `S${i}`);
    const panes = names.map((name, i) => pane(name, 100 + i));
    const builds = new Map(names.map(name => [name, OLD]));
    const starts = new Map(names.map(name => [name, 1]));
    const requests: string[] = [];
    let target = DESIRED;
    fileWaveIo(w.root).enqueue('OP', DESIRED);
    const d = (): UpdateAllDeps => ({
      ...deps(w, { panes, seats: () => names.map((name, i) => row(name, 100 + i, builds.get(name)!, starts.get(name)!)) }),
      target: () => ({ desired: target, installed: target }),
      migrate: async name => {
        requests.push(`${name}:${target}`);
        builds.set(name, target);
        starts.set(name, starts.get(name)! + 1);
        if (requests.length === 4) target = 'c'.repeat(40);
        return { status: 'success', reason: 'waiting' };
      },
    });
    await walk(w, 'newest-during-wave', { launch: 'tick' }, d);
    expect([...builds.values()]).toEqual(names.map(() => 'c'.repeat(40)));
    expect(new Set(requests).size).toBe(requests.length);
    expect(requests).toHaveLength(14);
    expect(requests.slice(4)).toEqual([...names.slice(4), ...names.slice(0, 4)].map(name => `${name}:${'c'.repeat(40)}`));
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('standing wave goes on with a build that became the wanted one between the count and the first move', async () => {
  const w = world();
  try {
    let target = DESIRED, build = OLD, started = 1;
    const requests: string[] = [];
    fileWaveIo(w.root).enqueue('OP', DESIRED);
    const base = deps(w, { panes: [pane('TC', 100)], seats: () => [row('TC', 100, build, started)] });
    await walk(w, 'between-steps', { launch: 'tick' }, () => ({ ...base, target: () => ({ desired: target, installed: target }),
      list: async () => { const listing = await base.list(); target = 'c'.repeat(40); return listing; },
      migrate: async () => { requests.push(target); build = target; started++; return { status: 'success', reason: 'waiting' }; } }));
    expect(requests).toEqual(['c'.repeat(40)]);
    expect(fileWaveIo(w.root).read()).toMatchObject({ rc: 0, desired: 'c'.repeat(40) });
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('a busy tab does not delay other tabs when the desired build changes', async () => {
  const w = world();
  try {
    const names = ['TC', 'MK', 'UX'];
    const builds = new Map(names.map(name => [name, OLD]));
    const starts = new Map(names.map(name => [name, 1]));
    const requests: string[] = [];
    let target = DESIRED;
    fileWaveIo(w.root).enqueue('OP', target);
    const d = (): UpdateAllDeps => ({
      ...deps(w, {
        panes: names.map((name, i) => ({ ...pane(name, 100 + i), state: name === 'MK' ? 'busy' : 'idle' })),
        seats: () => names.map((name, i) => row(name, 100 + i, builds.get(name)!, starts.get(name)!)),
      }),
      target: () => ({ desired: target, installed: target }),
      migrate: async name => {
        requests.push(`${name}:${target}`);
        builds.set(name, target);
        starts.set(name, starts.get(name)! + 1);
        if (requests.length === 1) target = 'c'.repeat(40);
        return { status: 'success', reason: 'waiting' };
      },
    });
    await walk(w, 'busy-newest', { launch: 'tick' }, d);
    expect(builds.get('UX')).toBe('c'.repeat(40));
    expect(builds.get('TC')).toBe('c'.repeat(40));
    expect(requests.some(request => request.startsWith('MK:'))).toBe(false);
    expect(fileWaveIo(w.root).read()?.phase).toBe('waiting');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('wave records start and end build counts per host against the desired build', async () => {
  const w = world();
  try {
    let running = OLD, startedAt = 1;
    const d = (): UpdateAllDeps => ({
      ...deps(w, { panes: [pane('TC', 10)], seats: () => [row('TC', 10, running, startedAt)] }),
      list: async () => ({ panes: [{ ...pane('TC', 10), build: { sha: running } }], hosts: [{ name: 'simhost', reach: 'local' }] }),
      migrate: async () => { running = DESIRED; startedAt++; return { status: 'success', reason: 'waiting' }; },
    });
    await walk(w, 'build-counts', { launch: 'cli', sender: 'OP', approved: true }, d, { actor: 'OP', basis: 'seat' });
    const detail = w.railDetails.at(-1) ?? '';
    const wave = fileWaveIo(w.root).read();
    expect(wave?.startBuildCounts).toEqual({ desired: DESIRED, hosts: { simhost: { new: 0, old: 1, unknown: 0 } } });
    expect(wave?.endBuildCounts).toEqual({ desired: DESIRED, hosts: { simhost: { new: 1, old: 0, unknown: 0 } } });
    expect(detail).toContain(`start build ${DESIRED.slice(0, 12)} · simhost: new 0 old 1`);
    expect(detail).toContain(`end build ${DESIRED.slice(0, 12)} · simhost: new 1 old 0`);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('exact-build approval refuses a changed target before preparation', async () => {
  const w = world();
  try {
    let prepared = 0;
    const d = (): UpdateAllDeps => ({
      ...deps(w, { panes: [pane('TC', 10)], seats: () => [row('TC', 10, OLD)] }),
      target: () => ({ desired: 'c'.repeat(40), installed: 'c'.repeat(40) }),
      prepare: async () => { prepared++; },
    });
    const trail = await walk(w, 'exact-build-before-install', { launch: 'cli', sender: 'OP', approved: true, expectedDesired: DESIRED }, d, { actor: 'OP', basis: 'seat' });
    expect(trail).toEqual(['actor:ok', 'install:fail', 'report:fail', 'failed']);
    expect(prepared).toBe(0);
    expect(fileWaveIo(w.root).read()?.reason).toBe('approved-desired-changed');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('exact-build approval stops when the target changes during migration', async () => {
  const w = world();
  try {
    let desired = DESIRED, count = 0;
    const d = (): UpdateAllDeps => ({
      ...deps(w, { panes: [pane('TC', 10), pane('MK', 20)], seats: () => [row('TC', 10, OLD), row('MK', 20, OLD)] }),
      target: () => ({ desired, installed: desired }),
      migrate: async () => { count++; desired = 'c'.repeat(40); return { status: 'success', reason: 'waiting' }; },
    });
    await walk(w, 'exact-build-change', { launch: 'cli', sender: 'OP', approved: true, expectedDesired: DESIRED }, d, { actor: 'OP', basis: 'seat' });
    expect(count).toBe(1);
    expect(fileWaveIo(w.root).read()?.reason).toBe('approved-desired-changed');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('standing wave waits for a newer target to be installed and resumes', async () => {
  const w = world();
  try {
    let desired = DESIRED, installed = DESIRED, build = OLD, start = 1;
    fileWaveIo(w.root).enqueue('OP', DESIRED);
    const d = (): UpdateAllDeps => ({
      ...deps(w, { panes: [pane('TC', 10)], seats: () => [row('TC', 10, build, start)] }),
      target: () => ({ desired, installed }),
      migrate: async () => {
        build = desired; start++;
        if (desired === DESIRED) desired = 'c'.repeat(40);
        return { status: 'success', reason: 'waiting' };
      },
    });
    await walk(w, 'wait-install-1', { launch: 'tick' }, d);
    expect(fileWaveIo(w.root).read()?.phase).toBe('waiting');
    installed = desired;
    await walk(w, 'wait-install-2', { launch: 'tick' }, d);
    expect(build).toBe(desired);
    expect(fileWaveIo(w.root).read()?.phase).toBe('done');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('standing wave stops after twenty minutes waiting for the installation', async () => {
  const w = world();
  try {
    w.clock = Date.parse('2026-12-24T00:00:00Z');
    fileWaveIo(w.root).enqueue('OP', DESIRED);
    const d = (): UpdateAllDeps => ({
      ...deps(w, { panes: [pane('TC', 10)], seats: () => [row('TC', 10, OLD)] }),
      target: () => ({ desired: DESIRED, installed: OLD }),
      prepare: async () => { throw new Error('standing approval covers migration only after target is installed'); },
    });
    await walk(w, 'install-timeout-1', { launch: 'tick' }, d);
    expect(fileWaveIo(w.root).read()?.phase).toBe('waiting');
    w.clock = Date.parse('2026-12-24T00:20:01Z');
    await walk(w, 'install-timeout-2', { launch: 'tick' }, d);
    expect(fileWaveIo(w.root).read()?.phase).toBe('failed');
    expect(fileWaveIo(w.root).read()?.reason).toBe('desired-build-not-installed');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

// WATCHED-TAB-WAITS: `personAt` = when the person of an open view last used the tab; undefined = nobody has it open.
test('a tab that a person used in the last ten minutes keeps its build and says why; the quiet and the closed ones move, and it moves when the person is quiet', async () => {
  const w = world();
  try {
    const names = ['TC', 'MK', 'UX'], builds = new Map(names.map(name => [name, OLD])), starts = new Map(names.map(name => [name, 1]));
    const used = w.clock - 60_000, at: Record<string, number | undefined> = { TC: used, MK: w.clock - 11 * 60_000 };
    fileWaveIo(w.root).enqueue('OP', DESIRED);
    const d = (): UpdateAllDeps => ({
      ...deps(w, { panes: names.map((name, i) => ({ ...pane(name, 100 + i), ...(at[name] ? { personAt: at[name] } : {}) })),
        seats: () => names.map((name, i) => row(name, 100 + i, builds.get(name)!, starts.get(name)!)) }),
      migrate: async name => { w.migrated.push(name); builds.set(name, DESIRED); starts.set(name, starts.get(name)! + 1); return { status: 'success', reason: 'waiting' }; },
    });
    await walk(w, 'watched-1', { launch: 'tick' }, d);
    expect(w.migrated.sort()).toEqual(['MK', 'UX']);
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.phase).toBe('waiting');
    expect(wave.rows.find(r => r.seat === 'TC')?.detail).toMatch(/^A person has this tab open, last used \d+ min ago$/u);
    w.clock = Math.max(w.clock, used + 10 * 60_000);
    await walk(w, 'watched-2', { launch: 'tick' }, d);
    expect(w.migrated).toContain('TC');
    expect(builds.get('TC')).toBe(DESIRED);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('a person in one pane keeps the whole tab, and a loop view that a person watches is not closed; both move when the person is quiet', async () => {
  const w = world(), clock = w.clock;
  try {
    let build = OLD, started = 1, used = clock - 60_000;
    const loops: string[] = [];
    fileWaveIo(w.root).enqueue('OP', DESIRED);
    const d = (): UpdateAllDeps => ({
      ...deps(w, { panes: [{ ...pane('TC', 100), tab: 't1' }, { ...pane('', 101), address: 'simhost:w1/t1/shell', seat: null, kind: 'shell', command: ['zsh'], tab: 't1', personAt: used },
        { ...pane('', 102), address: 'simhost:w1/t2/loop', seat: null, kind: 'loop', title: 'cos', command: ['eln', 'loop', 'view', 'cos'], tab: 't2', personAt: used }],
      seats: () => [row('TC', 100, build, started)] }),
      migrate: async name => { w.migrated.push(name); build = DESIRED; started++; return { status: 'success', reason: 'waiting' }; },
      restartLoopView: async ({ agent }) => { loops.push(agent); return { ok: true }; },
    });
    await walk(w, 'tab-1', { launch: 'tick' }, d);
    expect([w.migrated, loops]).toEqual([[], []]);
    expect(fileWaveIo(w.root).read()!.rows.filter(r => /^A person has this tab open/u.test(r.detail ?? '')).map(r => r.tab).sort()).toEqual(['simhost:w1/t1/TC', 'simhost:w1/t2/loop']);
    w.clock = Math.max(w.clock, used + 10 * 60_000);
    await walk(w, 'tab-2', { launch: 'tick' }, d);
    expect([w.migrated, loops]).toEqual([['TC'], ['cos']]);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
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

// RAIL-UPDATE-ALL-TIMEOUT r1 (12-17 rail 912e7037): three silent remote hosts (a real SSH child each — a fake ssh that never answers) end
// inside ONE host budget because the graph's remote node runs hosts in parallel; their rows are carried and the wave still migrates the
// local seats and reports (the rail node no longer reaches its SIGTERM).
test('(t) three silent remote hosts: the remote node ends within one host budget (parallel) · 3 carried hosts · local migrate and report still run', async () => {
  const w = world();
  const bin = mkdtempSync(join(tmpdir(), 'els-silent-ssh-'));
  const fakeSsh = join(bin, 'ssh'); writeFileSync(fakeSsh, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
  const pin = join(bin, 'known_hosts'); writeFileSync(pin, '', { mode: 0o600 });
  try {
    const silent = ['host-a', 'host-b', 'host-c'];
    const remotePanes: UpdatePane[] = silent.map((h, i) => ({ address: `${h}:w1/t1/HAND-0${i}`, host: h, reach: 'up', seat: `HAND-0${i}`, state: 'idle', cwd: `/seats/HAND-0${i}`, pid: 80 + i, kind: 'eln' }));
    let ticks = 0;
    const d = (): UpdateAllDeps => ({
      ...deps(w, { hosts: [{ name: 'simhost', reach: 'local' }, ...silent.map(name => ({ name, reach: 'up' }))], panes: [pane('TC', 10), ...remotePanes],
        seats: () => ticks ? [row('TC', 11, DESIRED, 2)] : [row('TC', 10, OLD)] }),
      sleep: async ms => { w.clock += ms; ticks++; },
      remoteUpdate: async (host, panes, desired) => runRemoteUpdate({ name: host.name, baseUrl: 'http://127.0.0.1:1', update: { sshTarget: 'u@127.0.0.1', knownHostsFile: pin, catchUpSeat: 'TC' } },
        panes, desired, undefined, 'OP', { timeoutMs: 400, sshCommand: fakeSsh }),
    });
    const started = Date.now();
    const trail = await walk(w, 'run-t', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d);
    const elapsed = Date.now() - started;
    expect(trail.slice(0, 5)).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:ok']);
    expect(trail.at(-2)).toBe('report:waiting'); // An unverified seat step is carried, not failed.
    expect(elapsed).toBeLessThan(3 * 400 + 5_000);      // parallel: not 3 × the host budget
    const wave = fileWaveIo(w.root).read()!;
    expect(silent.map(h => wave.remote[h]?.result)).toEqual(['waiting', 'waiting', 'waiting']);
    expect(wave.rc).toBe(0);
    expect(wave.remote['host-a']!.rows[0]!.detail).toContain('host-a: remote seat step timed out after 0s');
    expect(w.migrated).toEqual(['TC']);
  } finally { rmSync(w.root, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true }); }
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

// RAIL-UPDATE-ALL-PARTIAL-HOSTS (12-17 rail 04d60d83 · update-all rc 1 → rail.done never written): minih (world health degraded · 12
// tabs «receipt absent») and minim5 (remote update past 480 s) failed the whole rail while msb1 and every local seat moved.
const remoteHand = (host: string, i: number): UpdatePane => ({ address: `${host}:w1/t1/HAND-${i}`, host, reach: 'up', seat: `HAND-${i}`, state: 'idle', cwd: `/seats/HAND-${i}`, pid: 90 + i, kind: 'eln' });
const partialWave = (w: World, failing: readonly string[]) => {
  let ticks = 0;
  const hosts = ['remote1', 'remote2', 'ghost1'];
  return (): UpdateAllDeps => ({
    ...deps(w, { hosts: [{ name: 'simhost', reach: 'local' }, ...hosts.map(name => ({ name, reach: 'up' }))],
      panes: [pane('TC', 10), ...hosts.map((h, i) => remoteHand(h, i))],
      seats: () => ticks ? [row('TC', 11, DESIRED, 2)] : [row('TC', 10, OLD)] }),
    sleep: async ms => { w.clock += ms; ticks++; },
    remoteUpdate: async (host, panes) => {
      if (host.name === 'ghost1') throw new Error('a ghost host must not be asked');
      if (failing.includes(host.name)) throw new Error(`${host.name}: remote update timed out after 480s (update-all.yaml remote_update_timeout_ms)`);
      return { result: 'updated', detail: 'SSH simulated', requested: 1, panes: panes.map(p => ({ tab: p.address, seat: p.seat ?? '', result: 'updated' as const, detail: DESIRED.slice(0, 12) })) };
    },
  });
};
const eligible = () => new Map([['remote1', 'eligible' as const], ['remote2', 'eligible' as const]]);

test('(p1) 12-17 replay: a ghost host is skipped with one incident · one of two remotes failing is isolated · the wave reports ok (rc 0)', async () => {
  const w = world();
  try {
    const trail = await walk(w, 'run-p1', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, partialWave(w, ['remote2']), null, undefined, undefined, eligible);
    expect(trail.slice(-3)).toEqual(['baton:ok', 'report:ok', 'done']);
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.rc).toBe(0);
    expect(wave.remote.ghost1).toMatchObject({ result: 'skipped', attempts: 0, requested: 0 });
    expect(wave.remote.ghost1!.rows.map(r => [r.tab, r.result, r.cause])).toEqual([['ghost1:*', 'skipped', 'ghost-host'], ['ghost1:w1/t1/HAND-2', 'skipped', 'ghost-host']]);
    expect(wave.remote.remote2!.result).toBe('failed');
    expect(w.migrated).toEqual(['TC']);
    const keys = readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => [i.key, i.owner]);
    expect(keys).toContainEqual(['els-update-all-ghost-host:ghost1', 'RELEASE-ROCKET']);
    expect(keys).toContainEqual(['els-update-all-remote:remote2', 'RELEASE-ROCKET']);
    expect(w.rail.closed.at(-1)).toMatchObject({ rc: 0, outcome: 'ok' });
    expect(renderUpdateAllWave(wave, { outcome: 'ok' }, '/seats/OP').rc).toBe(0);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(p2) both counted remotes failing is a remote majority → the wave fails (rc 1) as before', async () => {
  const w = world();
  try {
    const trail = await walk(w, 'run-p2', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, partialWave(w, ['remote1', 'remote2']), null, undefined, undefined, eligible);
    expect(trail.at(-2)).toBe('report:fail');
    expect(fileWaveIo(w.root).read()!.rc).toBe(1);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(p3) unreadable world facts: no ghost filter — the old behaviour (every host asked) stays', async () => {
  const w = world();
  try {
    const trail = await walk(w, 'run-p3', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, partialWave(w, []), null, undefined, undefined, () => null);
    // ghost1 is asked (and fails) — 1 of 3 remotes is a minority, isolated by the shared rule
    expect(trail.at(-2)).toBe('report:ok');
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.remote.ghost1!.result).toBe('failed');
    expect(readIncidents(w.io).map(i => i.key)).not.toContain('els-update-all-ghost-host:ghost1');
    // r1c m2: the filter is off, but never silently — one world-facts-unreadable incident (owner from the liaison row)
    const unreadable = readIncidents(w.io).find(i => i.key === 'els-update-all:world-facts-unreadable');
    expect(unreadable).toMatchObject({ owner: 'RELEASE-ROCKET' });
    expect(unreadable!.state).not.toBe('resolved');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(p3b) r1c m2: an empty map or a throwing world port also raises world-facts-unreadable · the next readable wave resolves it', async () => {
  const w = world();
  try {
    const open = () => readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => i.key);
    await walk(w, 'run-p3b1', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, partialWave(w, []), null, undefined, undefined, () => new Map());
    expect(open()).toContain('els-update-all:world-facts-unreadable');
    await walk(w, 'run-p3b2', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, partialWave(w, []), null, undefined, undefined, () => { throw new Error('ledger locked'); });
    expect(open()).toContain('els-update-all:world-facts-unreadable'); // a throwing port keeps it open (never a silent pass)
    await walk(w, 'run-p3b3', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, partialWave(w, []), null, undefined, undefined, eligible);
    expect(open()).not.toContain('els-update-all:world-facts-unreadable');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(p4) OP 12-17 two kinds of skipped host: a ghost (not in the world) and a deferred one (active · degraded) — separate incidents · the deferred host is taken by the next wave once healthy', async () => {
  const w = world();
  try {
    let degraded = true;
    const asked: string[] = [];
    const hosts = ['remote1', 'remote2', 'ghost1'];
    let ticks = 0;
    const d = (): UpdateAllDeps => ({
      ...deps(w, { hosts: [{ name: 'simhost', reach: 'local' }, ...hosts.map(name => ({ name, reach: 'up' }))],
        panes: [pane('TC', 10), ...hosts.map((h, i) => remoteHand(h, i))],
        seats: () => ticks ? [row('TC', 11, DESIRED, 2)] : [row('TC', 10, OLD)] }),
      sleep: async ms => { w.clock += ms; ticks++; },
      remoteUpdate: async (host, panes) => { asked.push(host.name);
        return { result: 'updated', detail: 'SSH simulated', requested: 1, panes: panes.map(p => ({ tab: p.address, seat: p.seat ?? '', result: 'updated' as const, detail: DESIRED.slice(0, 12) })) }; },
    });
    // remote2 = active but degraded · ghost1 = absent from the world
    const worldNow = () => new Map([['remote1', 'eligible' as const], ['remote2', degraded ? 'deferred' as const : 'eligible' as const]]);
    const first = await walk(w, 'run-p4a', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d, null, undefined, undefined, worldNow);
    expect(first.slice(-2)).toEqual(['report:ok', 'done']);
    let wave = fileWaveIo(w.root).read()!;
    expect(wave.remote.ghost1!.rows[0]).toMatchObject({ result: 'skipped', cause: 'ghost-host' });
    expect(wave.remote.remote2!.rows[0]).toMatchObject({ result: 'skipped', cause: 'deferred-degraded' });
    expect(asked).toEqual(['remote1']);
    const open = () => readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => i.key).sort();
    expect(open()).toEqual(['els-update-all-deferred-degraded:remote2', 'els-update-all-ghost-host:ghost1']);
    // the next wave: remote2 is healthy again → asked, updated, its deferred incident resolved · the ghost stays a ghost
    degraded = false; asked.length = 0;
    const second = await walk(w, 'run-p4b', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d, null, undefined, undefined, worldNow);
    expect(second.slice(-2)).toEqual(['report:ok', 'done']);
    wave = fileWaveIo(w.root).read()!;
    expect(asked).toContain('remote2'); // a new wave asks every eligible host again
    expect(asked).not.toContain('ghost1');
    expect(wave.remote.remote2!.result).toBe('updated');
    expect(open()).toEqual(['els-update-all-ghost-host:ghost1']);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(p5) r1b m1: herdr is never a ghost and never a counted remote — a 1/1 real remote failure stays a majority (rc 1)', async () => {
  const w = world();
  try {
    let ticks = 0;
    const d = (): UpdateAllDeps => ({
      ...deps(w, { hosts: [{ name: 'simhost', reach: 'local' }, { name: 'remote1', reach: 'up' }, { name: 'herdr', reach: 'local-herdr' }],
        panes: [pane('TC', 10), remoteHand('remote1', 1), { ...remoteHand('herdr', 2), reach: 'local-herdr' }],
        seats: () => ticks ? [row('TC', 11, DESIRED, 2)] : [row('TC', 10, OLD)] }),
      sleep: async ms => { w.clock += ms; ticks++; },
      remoteUpdate: async host => { throw new Error(`${host.name}: remote update timed out after 480s`); },
    });
    const trail = await walk(w, 'run-p5', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d, null, undefined, undefined,
      () => new Map([['remote1', 'eligible' as const]]));
    expect(trail.at(-2)).toBe('report:fail');
    expect(readIncidents(w.io).map(i => i.key)).not.toContain('els-update-all-ghost-host:herdr');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(p6) r1b m2: facts with no owned host row (no ledger · no policy) are unreadable → no filter (null), not an all-ghost map', async () => {
  expect(worldHostClasses(resolveFacts({ actors: null, policy: null }))).toBeNull();
  const owned = resolveFacts({ policy: null, actors: [{ id: 'host:remote1', kind: 'host', host: 'remote1', declaredState: 'on', state: 'on', reason: null,
    meta: { tags: ['os:linux'], registryHealth: 'ready', health: 'healthy' } }] });
  expect(worldHostClasses(owned)?.get('remote1')).toBe('eligible');
});

test('(p7) r1b should: a ghost host back in the world resolves its ghost incident', async () => {
  const w = world();
  try {
    let inWorld = false;
    const d = partialWave(w, []);
    const worldNow = () => new Map([['remote1', 'eligible' as const], ['remote2', 'eligible' as const], ...(inWorld ? [['ghost1', 'eligible' as const] as const] : [])]);
    await walk(w, 'run-p7a', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d, null, undefined, undefined, worldNow);
    expect(readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => i.key)).toContain('els-update-all-ghost-host:ghost1');
    inWorld = true;
    await walk(w, 'run-p7b', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, partialWave(w, []), null, undefined, undefined, worldNow);
    expect(readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => i.key)).not.toContain('els-update-all-ghost-host:ghost1');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(p8) r1 must (#47252): a host the remote step really updated stays updated on a resumed remote step after the world drops it — no ghost incident', async () => {
  const w = world();
  try {
    let inWorld = true;
    const asked: string[] = [];
    const hosts = ['remote1', 'ghost1'];
    const d = (): UpdateAllDeps => ({
      ...deps(w, { hosts: [{ name: 'simhost', reach: 'local' }, ...hosts.map(name => ({ name, reach: 'up' }))],
        panes: [pane('TC', 10), ...hosts.map((h, i) => remoteHand(h, i))], seats: () => [row('TC', 10, OLD)] }),
      remoteUpdate: async (host, panes) => { asked.push(host.name);
        return { result: 'updated', detail: 'SSH simulated', requested: 1, panes: panes.map(p => ({ tab: p.address, seat: p.seat ?? '', result: 'updated' as const, detail: DESIRED.slice(0, 12) })) }; },
    });
    const ports = () => ({
      wave: fileWaveIo(w.root), now: () => new Date(w.clock), runId: 'run-p8', input: { launch: 'cli' as const, sender: 'OP', actor: 'OP', expectedDesired: DESIRED },
      liveActor: () => null, rail: railPort(w), deps: () => d(),
      incidents: { raise: (i: Parameters<typeof raise>[1], now: Date) => raise(w.io, i, now), resolve: (k: string, m: { by: string; why: string }, now: Date) => resolveIncident(w.io, k, m, now) },
      worldHosts: () => new Map([['remote1', 'eligible' as const], ...(inWorld ? [['ghost1', 'eligible' as const] as const] : [])]),
    });
    for (const step of ['actor', 'install', 'enumerate', 'remote'] as const) await runUpdateAllStep(step, ports());
    expect(fileWaveIo(w.root).read()!.remote.ghost1!.result).toBe('updated'); // produced by the real remote step
    expect(asked.sort()).toEqual(['ghost1', 'remote1']);
    inWorld = false; asked.length = 0;
    await runUpdateAllStep('remote', ports()); // resumed
    expect(fileWaveIo(w.root).read()!.remote.ghost1!.result).toBe('updated');
    expect(asked).toEqual([]); // nobody caught up twice
    expect(readIncidents(w.io).map(i => i.key)).not.toContain('els-update-all-ghost-host:ghost1');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(p9) r1 should (#47252): degraded → removed over two waves — the open incident follows the current class (deferred closes · ghost opens)', async () => {
  const w = world();
  try {
    let removed = false;
    const worldNow = () => new Map([['remote1', 'eligible' as const], ['remote2', 'eligible' as const], ...(removed ? [] : [['ghost1', 'deferred' as const] as const])]);
    const open = () => readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => i.key).filter(k => k.includes('ghost1')).sort();
    await walk(w, 'run-p9a', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, partialWave(w, []), null, undefined, undefined, worldNow);
    expect(open()).toEqual(['els-update-all-deferred-degraded:ghost1']);
    removed = true;
    await walk(w, 'run-p9b', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, partialWave(w, []), null, undefined, undefined, worldNow);
    expect(open()).toEqual(['els-update-all-ghost-host:ghost1']);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

// UPDATE-ALL-REMOTE-WAITING-NOT-FAILED (12-17 rail 9267dd2a): msb1 and minim5 both answered `waiting` (busy hand tabs requested at their turn
// boundary · build installed) and the wave read them as 2/2 failed remotes → rc 1 → rail.done never written, with zero failed rows.
test('(w1) every remote answering waiting (busy tabs · next wave verifies) is progress: the wave reports ok, rc 0', async () => {
  const w = world();
  try {
    let ticks = 0;
    const hosts = ['remote1', 'remote2'];
    const d = (): UpdateAllDeps => ({
      ...deps(w, { hosts: [{ name: 'simhost', reach: 'local' }, ...hosts.map(name => ({ name, reach: 'up' }))],
        panes: [pane('TC', 10), ...hosts.map((h, i) => remoteHand(h, i))],
        seats: () => ticks ? [row('TC', 11, DESIRED, 2)] : [row('TC', 10, OLD)] }),
      sleep: async ms => { w.clock += ms; ticks++; },
      remoteUpdate: async (_host, panes) => ({ result: 'waiting', detail: `${DESIRED.slice(0, 12)}→${DESIRED.slice(0, 12)}; SSH pinned`, requested: panes.length,
        panes: panes.map(p => ({ tab: p.address, seat: p.seat ?? '', result: 'waiting' as const, detail: 'turn boundary: migration requested — the next wave verifies', cause: 'turn-boundary-deferred' })) }),
    });
    const trail = await walk(w, 'run-w1', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d, null, undefined, undefined,
      () => new Map([['remote1', 'eligible' as const], ['remote2', 'eligible' as const]]));
    expect(trail.slice(-2)).toEqual(['report:waiting', 'done']);
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.rc).toBe(0);
    expect(hosts.map(h => wave.remote[h]!.result)).toEqual(['waiting', 'waiting']);
    expect(w.rail.closed.at(-1)).toMatchObject({ rc: 0, outcome: 'ok' });
    expect(renderUpdateAllWave(wave, { outcome: 'ok' }, '/seats/OP').rc).toBe(0);
    expect(readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => i.key)).not.toContain('els-update-all-remote:remote1');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});
// REMOTE-WAITING-FOREVER-NO-INCIDENT (FU of #47270): a remote tab that keeps answering waiting must not hide — past
// build_lag.incident_threshold_min (60) since its FIRST waiting answer (kept across waves) it is remote-build-lag:<tab> (GUARDIAN),
// resolved once the tab is updated. The other remote (updated) never raises one.
test('(w2) a remote tab waiting across waves past 60 min raises remote-build-lag (GUARDIAN) · its update resolves it · an updated remote never does', async () => {
  const w = world();
  try {
    let stuckMoves = false;
    const hosts = ['remote1', 'remote2'];
    const d = (): UpdateAllDeps => {
      let ticks = 0;
      return {
        ...deps(w, { hosts: [{ name: 'simhost', reach: 'local' }, ...hosts.map(name => ({ name, reach: 'up' }))],
          panes: [pane('TC', 10), ...hosts.map((h, i) => remoteHand(h, i))],
          seats: () => ticks ? [row('TC', 11, DESIRED, 2)] : [row('TC', 10, OLD)] }),
        sleep: async ms => { w.clock += ms; ticks++; },
        remoteUpdate: async (host, panes) => {
          const waiting = host.name === 'remote2' && !stuckMoves;
          return { result: waiting ? 'waiting' : 'updated', detail: 'SSH simulated', requested: panes.length,
            panes: panes.map(p => waiting
              ? { tab: p.address, seat: p.seat ?? '', result: 'waiting' as const, detail: 'turn boundary: migration requested — the next wave verifies', cause: 'turn-boundary-deferred' }
              : { tab: p.address, seat: p.seat ?? '', result: 'updated' as const, detail: DESIRED.slice(0, 12) }) };
        },
      };
    };
    const ledger = fileWaitingSinceIo(w.root);
    const world2 = () => new Map([['remote1', 'eligible' as const], ['remote2', 'eligible' as const]]);
    const lag = () => readIncidents(w.io).filter(i => i.key.startsWith('remote-build-lag:'));
    const run = (id: string) => walk(w, id, { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d, null, undefined, undefined, world2, ledger);
    await run('run-w2a');
    expect(Object.keys(ledger.read().map)).toEqual(['remote2:w1/t1/HAND-1']);
    expect(lag()).toEqual([]);                                    // first waiting answer: 0 min
    w.clock += 61 * 60_000;
    await run('run-w2b');                                         // still waiting · 61 min since the FIRST answer (kept across waves)
    expect(lag().map(i => [i.key, i.owner, i.state === 'resolved'])).toEqual([['remote-build-lag:remote2:w1/t1/HAND-1', 'GUARDIAN', false]]);
    expect(lag().map(i => i.key)).not.toContain('remote-build-lag:remote1:w1/t1/HAND-0');
    stuckMoves = true;
    await run('run-w2c');                                         // the tab restarted on the desired build
    expect(lag().map(i => [i.key, i.state === 'resolved'])).toEqual([['remote-build-lag:remote2:w1/t1/HAND-1', true]]);
    expect(ledger.read()).toEqual({ map: {} });
    // #47270 r1 should 1: neither remote holds an open remote-update incident
    expect(readIncidents(w.io).filter(i => i.state !== 'resolved' && i.key.startsWith('els-update-all-remote:'))).toEqual([]);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('(w3) remoteWaitingLag: a new desired build restarts the clock · hosts not asked keep their entries', () => {
  const t0 = Date.parse('2026-12-17T03:00:00Z');
  const waveOf = (desired: string) => ({ desired, remote: { r1: { result: 'waiting' as const, attempts: 1, rows: [{ tab: 'r1:*', seat: '', result: 'waiting' as const, detail: '' }, { tab: 'r1:t', seat: 'H', result: 'waiting' as const, detail: '' }] } } });
  const first = remoteWaitingLag(waveOf(DESIRED), { 'r9:t': { since: '2026-12-16T00:00:00.000Z', desired: OLD } }, t0, 60, ['r1']);
  expect(first.next['r1:t']).toEqual({ since: '2026-12-17T03:00:00.000Z', desired: DESIRED });
  expect(first.next['r9:t']).toBeDefined();
  const later = remoteWaitingLag(waveOf(DESIRED), first.next, t0 + 90 * 60_000, 60, ['r1']);
  expect(later.rows[0]).toMatchObject({ status: 'lagging', lagMinutes: 90, exceedsThreshold: true });
  // r1 m2: the boundary — 60 min 30 s is over a 60-min threshold, 59 min 59 s is not (also through the shared incident planner)
  const over = remoteWaitingLag(waveOf(DESIRED), first.next, t0 + 60 * 60_000 + 30_000, 60, ['r1']);
  const under = remoteWaitingLag(waveOf(DESIRED), first.next, t0 + 59 * 60_000 + 59_000, 60, ['r1']);
  expect(over.rows[0]).toMatchObject({ lagMinutes: 61, exceedsThreshold: true });
  expect(under.rows[0]).toMatchObject({ lagMinutes: 60, exceedsThreshold: false });
  expect(remoteBuildLagIncidents(over.rows, 60).raise.map(r => r.tab)).toEqual(['r1:t']);
  expect(remoteBuildLagIncidents(under.rows, 60).raise).toEqual([]);
  const newBuild = remoteWaitingLag(waveOf(OLD), later.next, t0 + 90 * 60_000, 60, ['r1']);
  expect(newBuild.rows[0]).toMatchObject({ lagMinutes: 0, exceedsThreshold: false });
});

test('(w4) r1 m1: a corrupt waiting-since ledger keeps its bytes (.corrupt-<ts>) and is said aloud — report line ⊕ one incident · resolved once readable', async () => {
  const w = world();
  try {
    const path = waitingSincePath(w.root);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{not json');
    const logs: string[] = [];
    const ledger = fileWaitingSinceIo(w.root, () => new Date(w.clock));
    const first = ledger.read();
    expect(first.map).toEqual({});
    expect(first.problem).toContain('unreadable');
    const aside = readdirSync(dirname(path)).filter(f => f.startsWith('remote-waiting-since.json.corrupt-'));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dirname(path), aside[0]!), 'utf8')).toBe('{not json');
    // through the report step: one line ⊕ one incident
    const d = partialWave(w, []);
    const ports = { wave: fileWaveIo(w.root), now: () => new Date(w.clock), runId: 'run-w4', input: { launch: 'cli' as const, sender: 'OP', actor: 'OP', expectedDesired: DESIRED },
      liveActor: () => null, rail: railPort(w), deps: () => d(), log: (l: string) => logs.push(l), waitingSince: ledger,
      incidents: { raise: (i: Parameters<typeof raise>[1], now: Date) => raise(w.io, i, now), resolve: (k: string, m: { by: string; why: string }, now: Date) => resolveIncident(w.io, k, m, now) },
      worldHosts: () => new Map([['remote1', 'eligible' as const], ['remote2', 'eligible' as const], ['ghost1', 'eligible' as const]]) };
    for (const step of ['actor', 'install', 'enumerate', 'remote', 'migrate', 'baton', 'report'] as const) await runUpdateAllStep(step, ports).catch(() => ({ outcome: 'error' }));
    expect(logs.some(l => l.startsWith('waiting-since ledger unreadable'))).toBe(true);
    const open = () => readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => i.key);
    expect(open()).toContain('els-update-all:waiting-since-unreadable');
    // the report wrote a fresh ledger → the next report reads it and resolves the incident
    expect(ledger.read().problem).toBeUndefined();                // the report wrote a readable ledger
    await walk(w, 'run-w4b', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, d, null, undefined, undefined, ports.worldHosts, ledger);
    expect(open()).not.toContain('els-update-all:waiting-since-unreadable');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('enumerate honors engine retirement evidence when the graph supplies no override', async () => {
  const w = world();
  try {
    const pid = process.pid;
    const d = deps(w, { panes: [pane('OP', pid)], seats: () => [row('OP', pid, OLD)] });
    const trail = await walk(w, 'retired-op', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED },
      () => ({ ...d, retiredSeats: () => new Set(['OP']) }));
    expect(trail).toContain('enumerate:ok');
    const wave = fileWaveIo(w.root).read()!;
    expect(wave.rows).toMatchObject([{ seat: 'OP', result: 'skipped', detail: 'seat retired' }]);
    expect(wave.targets?.local).toBe(0);
    expect(w.migrated).toEqual([]);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});
