import { expect, test, mock, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, type AgentBody, type AgentPorts } from '../runtime.js';
import { parse } from 'yaml';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../worker/census.js';
import { loadWorkerProfilePolicy, type RegistryFacts } from '../../worker/profile.js';
import { createWorkerWatchBody, liveWorkerWatchDeps, parseWorkersTarget, runWorkerWatch, selectWorkerTargets } from './worker-watch-kind.js';
import { graphBodyTick, readGraphBody } from './graph-body.js';
import { lintAgentYaml } from './agent-yaml.js';
import { cardsRoot } from '../card.js';
import { supervisorDef, supervisorTick } from './supervisor.js';

const now = Date.parse('2026-12-04T00:00:00Z');
const row = (id: string, actualState: string, ageMin: number, parent: string | null = null): RegistryFacts => ({
  id, kind: 'pane-agent', actualState, parent, host: null, owner: null, capabilitiesJson: null,
  updatedAt: new Date(now - ageMin * 60_000).toISOString(), stateSince: new Date(now - ageMin * 60_000).toISOString(),
});

function census() {
  const result = buildWorkerCensus({ hands: [], discovery: null, registry: [
    row('stalled', 'stalled', 20), row('parent', 'failed', 5), row('orphan', 'working', 1, 'parent'),
    row('approval', 'needs-approval', 5760), row('fresh', 'needs-approval', 1), row('healthy', 'working', 1),
  ], policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now });
  return { ...result, profiles: result.profiles.map(p => p.id === 'stalled' ? { ...p, seat: 'HAND-1', address: 'w1/t1/p1' } : p) };
}

test('run-doctor excludes registry-only workers without a restart contract', () => {
  const policy = parseWorkersTarget((parse(readFileSync('graphs/loop-agents/run-doctor/agent.yaml', 'utf8')) as { workers: unknown }).workers);
  const registry = (['cli', 'shell', 'inline-agent', 'pane-agent'] as const).map(kind => ({ ...row(kind, 'stalled', 20), kind }));
  const c = buildWorkerCensus({ hands: [], discovery: null, registry, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now });
  expect(selectWorkerTargets(c, policy, now).map(p => p.id)).toEqual([]);
});

test('worker observation and planning never invoke a control door', async () => {
  const calls: string[] = [];
  const doors = { restart: async (id: string) => { calls.push(id); }, stop: async (id: string) => { calls.push(id); }, card: async (id: string) => { calls.push(id); } };
  const base: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
  const body = createWorkerWatchBody(base, { kind: ['pane-agent'], state: ['stalled'], after_min: 15, door: 'restart', act: 'retry-loop' }, { census: async () => census(), doors });
  const ctx = { now: new Date(now) } as Parameters<AgentBody['observe']>[0];
  const observation = await body.observe(ctx);
  expect(observation.subjects.map(subject => subject.id)).toEqual(['worker:stalled']);
  expect(body.plan(observation, ctx).map(action => action.target)).toEqual(['worker:stalled']);
  expect(calls).toEqual([]);
});

test('worker restart travels through the real tick rights gate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-watch-'));
  try {
    const card = loadCard('run-doctor');
    const calls: string[] = [];
    const doors = { restart: async (id: string) => { calls.push(id); }, stop: async (id: string) => { calls.push(id); }, card: async (id: string) => { calls.push(id); } };
    const base: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
    const body = createWorkerWatchBody(base, { kind: ['pane-agent'], state: ['stalled'], after_min: 15, door: 'restart', act: 'retry-loop' }, { census: async () => census(), doors });
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    await tickAgent(card, body, ports, new Date(now));
    expect(calls).toEqual(['stalled']);
    calls.length = 0;
    await tickAgent({ ...card, rights: { ...card.rights, actions: [] } }, body, ports, new Date(now + 60_000));
    expect(calls).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('workers{kind,state} selects a stalled worker and invokes restart exactly once', async () => {
  const calls: string[] = [];
  await runWorkerWatch({ census: async () => census(), now, target: { kind: ['pane-agent'], state: ['stalled'], after_min: 15, door: 'restart' },
    doors: { restart: async id => { calls.push(`restart:${id}`); }, stop: async id => { calls.push(`stop:${id}`); }, card: async id => { calls.push(`card:${id}`); } } });
  expect(calls).toEqual(['restart:stalled']);
});

test('orphan, dead and approval selection excludes unrelated and too-recent workers', async () => {
  const calls: string[] = [];
  const doors = { restart: async (id: string) => { calls.push(`restart:${id}`); }, stop: async (id: string) => { calls.push(`stop:${id}`); }, card: async (id: string) => { calls.push(`card:${id}`); } };
  for (const target of [
    { kind: ['pane-agent'], state: ['orphan'], after_min: 0, door: 'stop' as const },
    { kind: ['pane-agent'], state: ['dead'], after_min: 0, door: 'card' as const },
    { kind: ['pane-agent'], state: ['needs-approval'], after_min: 5760, door: 'card' as const },
  ]) await runWorkerWatch({ census: async () => census(), now, target, doors });
  expect(calls).toEqual(['stop:orphan', 'card:parent', 'card:approval']);
});

test('a deduplicated ELS hand retains its registry identity and is selectable for restart', async () => {
  const handRow = { ...row('worker-pane-1', 'stalled', 20), owner: 'HAND-1' };
  const c = buildWorkerCensus({ hands: [{ seat: 'HAND-1', home: 'OP', state: 'working', stalled: true, since: now - 20 * 60_000, address: 'w1/t1/p1' }],
    discovery: null, registry: [handRow], policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now });
  const calls: string[] = [];
  await runWorkerWatch({ census: async () => c, now, target: { kind: ['pane-agent'], state: ['stalled'], after_min: 15, door: 'restart' },
    doors: { restart: async id => { calls.push(id); }, stop: async () => {}, card: async () => {} } });
  expect(calls).toEqual(['HAND-1']);
  expect(c.profiles.find(p => p.id === 'HAND-1')).toMatchObject({ registryId: 'worker-pane-1', seat: 'HAND-1', address: 'w1/t1/p1' });
});

test('stalled age survives heartbeat while a recent stall is excluded', async () => {
  const old = { ...row('old-stall', 'stalled', 20), updatedAt: new Date(now).toISOString() };
  const fresh = { ...row('fresh-stall', 'stalled', 1), updatedAt: new Date(now).toISOString() };
  const raw = buildWorkerCensus({ hands: [], discovery: null, registry: [old, fresh], policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now });
  const c = { ...raw, profiles: raw.profiles.map(p => ({ ...p, seat: 'HAND-1', address: 'w1/t1/p1' })) };
  const calls: string[] = [];
  const doors = { restart: async (id: string) => { calls.push(id); }, stop: async (id: string) => { calls.push(id); }, card: async (id: string) => { calls.push(id); } };
  await runWorkerWatch({ census: async () => c, now, target: { kind: ['pane-agent'], state: ['stalled'], after_min: 15, door: 'restart' }, doors });
  expect(calls).toEqual(['old-stall']);
});

test('approval age survives heartbeats and repeated same-state updates', async () => {
  let clock = now - 5760 * 60_000;
  const store = new WorkerRegistryStore(':memory:', () => new Date(clock));
  try {
    store.registerWorker({ id: 'waiting', kind: 'pane-agent' });
    store.setActualState('waiting', 'needs-approval');
    clock = now;
    store.touchWorker('waiting');
    store.setActualState('waiting', 'needs-approval');
    const registry = store.listWorkers().map(worker => ({ ...worker, stateSince: store.stateSince(worker.id, worker.actualState) }));
    const c = buildWorkerCensus({ hands: [], discovery: null, registry, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now });
    const calls: string[] = [];
    const doors = { restart: async (id: string) => { calls.push(id); }, stop: async (id: string) => { calls.push(id); }, card: async (id: string) => { calls.push(id); } };
    await runWorkerWatch({ census: async () => c, now, target: { kind: ['pane-agent'], state: ['needs-approval'], after_min: 5760, door: 'card' }, doors });
    expect(calls).toEqual(['waiting']);
  } finally { store.close(); }
});

test('a new registry generation starts its state age at registration', () => {
  let clock = now - 5760 * 60_000;
  const store = new WorkerRegistryStore(':memory:', () => new Date(clock));
  try {
    store.registerWorker({ id: 'waiting', kind: 'pane-agent' });
    store.setActualState('waiting', 'needs-approval');
    clock = now;
    store.registerWorker({ id: 'waiting', kind: 'pane-agent' });
    expect(store.stateSince('waiting', 'needs-approval')).toBe(new Date(now).toISOString());
    expect(store.stateSince('waiting', 'stalled')).toBeNull();
  } finally { store.close(); }
});

test('the three YAML policies use the same worker target contract', () => {
  const read = (path: string) => parse(readFileSync(path, 'utf8'));
  const doctor = parseWorkersTarget(read('graphs/loop-agents/run-doctor/agent.yaml').workers);
  const admin = parseWorkersTarget(read('graphs/loop-agents/admin/agent.yaml').workers);
  const macrophage = parseWorkersTarget(read('graphs/triggers/macrophage-agent.yaml').body.workers);
  expect(supervisorDef(loadCard('run-doctor')).workers).toEqual(doctor);
  expect(supervisorDef(loadCard('admin')).workers).toEqual(admin);
  expect(readGraphBody('macrophage-agent').workers).toEqual(macrophage);
  expect([doctor.door, doctor.state, doctor.after_min]).toEqual(['restart', ['stalled'], 15]);
  expect([macrophage.door, macrophage.state, macrophage.after_min]).toEqual(['stop', ['orphan'], 0]);
  expect([admin.door, admin.state, admin.after_min]).toEqual(['card', ['needs-approval'], 5760]);
  expect(() => parseWorkersTarget({ ...doctor, door: 'kill' })).toThrow('workers.door: invalid contract door');
});

test('the shipped tick entry points use their compiled workers policies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-entry-'));
  try {
    for (const id of ['run-doctor', 'admin', 'macrophage'] as const) {
      const card = id === 'macrophage' ? readGraphBody('macrophage-agent').card : loadCard(id);
      const calls: string[] = [];
      const deps = { census: async () => census(), doors: {
        restart: async (worker: string) => { calls.push(`restart:${worker}`); },
        stop: async (worker: string) => { calls.push(`stop:${worker}`); },
        card: async (worker: string) => { calls.push(`card:${worker}`); },
      } };
      const body: AgentBody = { observe: () => { if (id === 'macrophage') throw new Error('legacy ps observer must not run'); return { kpi: 0, subjects: [], facts: [] }; }, plan: () => [], actions: {} };
      const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
      if (id === 'macrophage') {
        const result = await graphBodyTick('macrophage-agent', { stateRoot: root, now: new Date(now), body, ports, workerWatch: deps });
        expect(result.report.kpi).toBe(1);
      } else await supervisorTick(card, body, ports, new Date(now), cardsRoot(), undefined, undefined, deps);
      expect(calls).toEqual([id === 'run-doctor' ? 'restart:stalled' : id === 'admin' ? 'card:approval' : 'stop:orphan']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent run-doctor ticks do not restart the same stalled worker twice', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-concurrent-'));
  try {
    const card = loadCard('run-doctor');
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const firstEntered = new Promise<void>(resolve => { entered = resolve; });
    const deps = { census: async () => census(), doors: {
      restart: async (id: string) => { calls.push(id); entered(); await gate; },
      stop: async () => {}, card: async () => {},
    } };
    const body = (): AgentBody => ({ observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} });
    const ports = (): AgentPorts => ({ memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} });
    const first = supervisorTick(card, body(), ports(), new Date(now), cardsRoot(), undefined, undefined, deps);
    await firstEntered;
    const second = supervisorTick(card, body(), ports(), new Date(now), cardsRoot(), undefined, undefined, deps);
    try {
      await second;
      expect(calls).toEqual(['stalled']);
    } finally {
      release();
      await first;
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('body and injected runner share the seat reservation', async () => {
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const calls: string[] = [];
  const doors = { restart: async (id: string) => { calls.push(id); entered(); await gate; }, stop: async () => {}, card: async () => {} };
  const target = { kind: ['pane-agent'], state: ['stalled'], after_min: 15, door: 'restart' as const, act: 'retry-loop' };
  const base: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
  const body = createWorkerWatchBody(base, target, { census: async () => census(), doors });
  const ctx = { now: new Date(now) } as Parameters<AgentBody['observe']>[0];
  const obs = await body.observe(ctx);
  const first = body.actions['retry-loop']!.run('worker:stalled', { ...ctx, obs, by: 'test' });
  await started;
  try {
    const snapshot = census();
    const stalled = snapshot.profiles.find(p => p.id === 'stalled')!;
    const concurrent = await runWorkerWatch({
      census: async () => ({ ...snapshot, profiles: [
        { ...stalled, id: 'alias' },
        { ...stalled, id: 'other', seat: 'HAND-2', address: 'w2/t1/p1' },
      ] }),
      now, target, doors: { ...doors, restart: async id => { calls.push(id); } },
    });
    expect(concurrent.map(p => p.id)).toEqual(['other']);
    expect(calls).toEqual(['stalled', 'other']);
  } finally { release(); await first; }
});

test('failed restart releases the shared reservation and permits retry', async () => {
  let calls = 0;
  const target = { kind: ['pane-agent'], state: ['stalled'], after_min: 15, door: 'restart' as const };
  const doors = { restart: async () => { if (++calls === 1) throw new Error('restart failed'); }, stop: async () => {}, card: async () => {} };
  const input = { census: async () => census(), now, target, doors };
  await expect(runWorkerWatch(input)).rejects.toThrow('restart failed');
  expect((await runWorkerWatch(input)).map(p => p.id)).toEqual(['stalled']);
  expect(calls).toBe(2);
});

test('invalid workers policy is refused by the real YAML compiler', () => {
  const dir = join(cardsRoot(), 'admin');
  const text = readFileSync(join(dir, 'agent.yaml'), 'utf8').replace('door: card, act: overdue-card', 'door: kill, act: overdue-card');
  const result = lintAgentYaml(text, dir);
  expect(result.ok).toBe(false);
  expect(result.errors).toContain('workers.door: invalid contract door');
  expect(result.compiled).toBeNull();
});

test('shipped supervisor policies drive the tick rights gate for all three worker cases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-yaml-tick-'));
  try {
    const read = (path: string) => parse(readFileSync(path, 'utf8'));
    const cases = [
      { card: supervisorDef(loadCard('run-doctor')).card, target: read('graphs/loop-agents/run-doctor/agent.yaml').workers, expected: 'restart:stalled' },
      { card: readGraphBody('macrophage-agent').card, target: read('graphs/triggers/macrophage-agent.yaml').body.workers, expected: 'stop:orphan' },
      { card: supervisorDef(loadCard('admin')).card, target: read('graphs/loop-agents/admin/agent.yaml').workers, expected: 'card:approval' },
    ];
    for (const { card, target, expected } of cases) {
      const calls: string[] = [];
      const doors = { restart: async (id: string) => { calls.push(`restart:${id}`); }, stop: async (id: string) => { calls.push(`stop:${id}`); }, card: async (id: string) => { calls.push(`card:${id}`); } };
      const base: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
      const body = createWorkerWatchBody(base, parseWorkersTarget(target), { census: async () => census(), doors });
      const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
      await tickAgent(card, body, ports, new Date(now));
      expect(calls).toEqual([expected]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live restart adapter reaches seat-control migrate for a bound hand', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-restart-'));
  const calls: string[] = [];
  const child = await import('node:child_process');
  const seatControl = await import('../../cli/seat-control-cli.js');
  mock.module('node:child_process', () => ({ ...child, execFile: (_bin: string, _args: string[], _opts: unknown, cb: (err: Error | null, out: string) => void) => cb(new Error('offline'), '') }));
  const control = spyOn(seatControl, 'runSeatControl').mockImplementation(async (seat, action) => {
    calls.push(`${seat}:${action}`);
    return { status: 'success' };
  });
  try {
    const card = loadCard('run-doctor');
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    await liveWorkerWatchDeps(card, ports, root, async () => census()).doors.restart('stalled');
    expect(calls).toEqual(['HAND-1:migrate']);
  } finally { control.mockRestore(); mock.restore(); rmSync(root, { recursive: true, force: true }); }
});

test('wrong kind and unreadable registry never invoke a contract door', async () => {
  const calls: string[] = [];
  const doors = { restart: async (id: string) => { calls.push(id); }, stop: async (id: string) => { calls.push(id); }, card: async (id: string) => { calls.push(id); } };
  const target = { kind: ['shell'], state: ['stalled'], after_min: 15, door: 'restart' as const };
  await runWorkerWatch({ census: async () => census(), now, target, doors });
  expect(calls).toEqual([]);
  await expect(runWorkerWatch({ census: async () => ({ ...census(), sourceErrors: ['WorkerRegistryStore: unavailable'] }), now, target, doors })).rejects.toThrow('worker registry census unavailable');
  expect(calls).toEqual([]);
});

test('live restart lease contention is deferred by runtime without cooldown, streak or parking', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-runtime-lease-'));
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  let started!: () => void;
  const entered = new Promise<void>(r => { started = r; });
  try {
    const loaded = loadCard('run-doctor');
    const card = { ...loaded, rights: { ...loaded.rights, cooldownMin: 5 } };
    const posts: string[] = [];
    const ports = (name: string): AgentPorts => ({ memory: fileAgentMemory(join(root, name), card.id, card.supervisor), post: (...args) => { posts.push(String(args[0])); return null; }, beat: () => {} });
    const a = ports('a'), b = ports('b');
    const key = 'retry-loop:worker:stalled';
    const state = b.memory.readState();
    state.failStreak = { [key]: { n: 2, since: new Date(now - 1000).toISOString(), last: 'previous failure' } };
    b.memory.writeState(state);
    let calls = 0;
    const boundary = { now: () => new Date(now), restart: async () => { calls++; started(); await gate; return { ok: true, mode: 'migrate' as const, line: 'accepted' }; } };
    const base = (): AgentBody => ({ observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} });
    const target = { kind: ['pane-agent'], state: ['stalled'], after_min: 15, door: 'restart' as const, act: 'retry-loop' };
    const body = (p: AgentPorts) => createWorkerWatchBody(base(), target, liveWorkerWatchDeps(card, p, root, async () => census(), boundary));
    const first = tickAgent(card, body(a), a, new Date(now));
    await entered;
    try {
      for (let i = 0; i < 3; i++) await tickAgent(card, body(b), b, new Date(now));
      expect(calls).toBe(1);
      const after = b.memory.readState();
      expect(after.acted[key]).toBeUndefined();
      expect(after.failStreak?.[key]).toEqual(state.failStreak[key]);
      expect(b.memory.cases().filter(c => c.kind === 'act-deferred')).toHaveLength(3);
      expect(b.memory.cases().filter(c => c.kind === 'act-failed' || c.kind === 'act-parked')).toHaveLength(0);
      expect(posts.some(p => p.startsWith('act-parked:'))).toBe(false);
    } finally { release(); await first; }
    await tickAgent(card, body(b), b, new Date(now));
    expect(calls).toBe(1);
    expect(b.memory.cases().filter(c => c.kind === 'act-deferred')).toHaveLength(4);
    expect(b.memory.readState().acted[key]).toBeUndefined();
    expect(b.memory.readState().failStreak?.[key]).toEqual(state.failStreak[key]);
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});

test('failed live restart stays quiet then runtime retries after lease expiry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-runtime-retry-'));
  try {
    const loaded = loadCard('run-doctor');
    const card = { ...loaded, rights: { ...loaded.rights, cooldownMin: 0 } };
    const ports: AgentPorts = { memory: fileAgentMemory(join(root, 'agent'), card.id, card.supervisor), post: () => null, beat: () => {} };
    let clock = now, calls = 0;
    const boundary = { now: () => new Date(clock), restart: async () => { calls++; return calls === 1 ? { ok: false, line: 'restart rejected' } : { ok: true, mode: 'migrate' as const, line: 'accepted' }; } };
    const base: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
    const body = createWorkerWatchBody(base, { kind: ['pane-agent'], state: ['stalled'], after_min: 15, door: 'restart', act: 'retry-loop' }, liveWorkerWatchDeps(card, ports, root, async () => census(), boundary));
    const key = 'retry-loop:worker:stalled';
    await tickAgent(card, body, ports, new Date(clock));
    expect(ports.memory.readState().failStreak?.[key]?.n).toBe(1);
    clock += 1000;
    await tickAgent(card, body, ports, new Date(clock));
    expect(calls).toBe(1);
    expect(ports.memory.readState().failStreak?.[key]?.n).toBe(1);
    expect(ports.memory.cases().filter(c => c.kind === 'act-deferred')).toHaveLength(1);
    clock += 61_000;
    await tickAgent(card, body, ports, new Date(clock));
    expect(calls).toBe(2);
    expect(ports.memory.readState().failStreak?.[key]).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
