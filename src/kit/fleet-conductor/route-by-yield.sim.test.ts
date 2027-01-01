import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeReport, readLedger, runConductorNode, takesSlot, type ConductorPorts, type GoalRow, type Ledger } from './graph-nodes.js';
import { dispatchPath } from './execution-yield.js';
import { setOpsValue } from '../ops-values/door.js';
import { resetOpsValuesMemo } from '../ops-values/reader.js';

test('capsule share increases the actual capsule fraction for either preference', () => {
  for (const preferred of ['mission', 'capsule'] as const) {
    const count = (capsuleShare: number) => Array.from({ length: 100 }, (_, i) => dispatchPath(preferred, i, { capsuleShare })).filter(p => p === 'capsule').length;
    expect(count(0.05)).toBe(5);
    expect(count(0.25)).toBe(25);
  }
  const disabled = Number(false);
  expect(dispatchPath('capsule', disabled, { capsuleShare: disabled })).toBe('capsule');
});

test('zero lower ramp threshold survives the ops-value door and policy load', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-ramp-zero-'));
  try {
    for (const key of ['lower_ratio']) {
      const result = await setOpsValue({ key: `fleet-conductor.yaml#yield.capsule_ramp.${key}`, value: 0, by: 'TC', why: 'verify zero threshold' }, { stateRoot: root });
      expect(result.ok).toBe(true);
    }
    resetOpsValuesMemo();
    const ramp = loadFleetConductorPolicy(undefined, root).yield.capsuleRamp;
    expect([ramp.lowerRatio, ramp.raiseRatio]).toEqual([0, 0.8]);
  } finally { resetOpsValuesMemo(); rmSync(root, { recursive: true, force: true }); }
});

// FLEET-ROUTE-MISSION-FIRST: absolute capsule share 0.05 → 1 goal in 20 takes the capsule path · forced_capsule false → a host with no mission
// door (or a limited class) places nothing; `forced: true` is the revert (the old capsule fallback).
const scenarios = [
  { name: 'local favors missions and explores capsules', spot: false, flip: false, silent: false, forced: false, wantMission: 95, wantCapsule: 5 },
  { name: 'spot without a mission door waits instead of a capsule', spot: true, flip: false, silent: false, forced: false, wantMission: 0, wantCapsule: 0 },
  { name: 'reverted: spot without a mission door uses capsules', spot: true, flip: false, silent: false, forced: true, wantMission: 0, wantCapsule: 100 },
  { name: 'inspector flips preference while absolute capsule share stays at 5 percent', spot: false, flip: true, silent: false, forced: false, wantMission: 95, wantCapsule: 5 },
  { name: 'inspector stops mission placement on the host whose missions are silent', spot: false, flip: false, silent: true, forced: false, wantMission: 94, wantCapsule: 5 },
];

for (const scene of scenarios) test(scene.name, async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-path-'));
  try {
    // The canary ledger lives two levels above the conductor directory.
    const dir = join(root, 'state', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-07T00:25:00Z');
    const at = now.toISOString();
    const goals: Ledger['goals'] = {};
    const batches: Ledger['batches'] = {};
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0.05, explorationShare: 0.05, forcedCapsule: scene.forced } };
    const hostClass = scene.spot ? 'spot' : 'local';
    if (scene.flip) {
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'previous', paths: {
        local: { implement: 'mission' }, spot: {},
      }, limited: {} }));
    }
    for (const [path, successes] of [['mission', scene.flip ? 6 : 50], ['capsule', scene.flip ? 50 : 6]] as const) {
      const kinds: Record<string, string> = {};
      const produced: Record<string, string> = {};
      for (let i = 0; i < 100; i++) {
        const id = `${path}-${i}`;
        kinds[id] = 'implement';
        if (i < successes) produced[id] = `pr:${path === 'mission' ? '1' : '2'}${i + 1}`;
      }
      batches[path] = { id: path, host: 'old', at, state: 'harvested', account: null, goals: Object.keys(kinds),
        executionPath: path, hostClass, goalKinds: kinds, produced, finishedAt: at };
    }
    if (scene.silent) for (let i = 0; i < policy.yield.maxSilentMissions; i++) {
      const id = `silent-${i}`;
      batches[id] = { id, host: 'host-0', at: new Date(now.getTime() - policy.yield.noReplyMin * 60_000).toISOString(),
        state: 'placed', account: null, goals: [], executionPath: 'mission', hostClass };
    }
    const hosts = Array.from({ length: 100 }, (_, i) => `host-${i}`);
    for (const host of hosts) {
      const g: GoalRow = { id: host, title: host, goal: 'Task: synthetic work', version: 'test', kind: 'implement', world: 'ops', priority: 'P0',
        done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [] };
      goals[g.id] = g;
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    let mission = 0;
    let capsule = 0;
    const ports = {
      hosts: () => hosts,
      preemptible: () => scene.spot,
      missionAvailable: () => ({ door: scene.spot ? 'none' : 'native', why: 'simulated capabilities' }),
      accountPin: () => ({ account: null, why: '' }),
      launch: (_host: string, _batch: string, rows: unknown[]) => { capsule += rows.length; return { ok: true, detail: '' }; },
      launchMission: () => { mission++; return { ok: true, id: 'mission-id' }; },
    } as unknown as ConductorPorts;
    const d = { dir, now, policy, runId: 'r', ports };
    await runConductorNode('execution', d);
    nodePlace(d);
    expect({ mission, capsule }).toEqual({ mission: scene.wantMission, capsule: scene.wantCapsule });
    if (scene.flip || scene.silent) {
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
      expect(events).toContainEqual(scene.flip
        ? expect.objectContaining({ kind: 'execution-preference', from: 'mission', path: 'capsule', hostClass: 'local' })
        : expect.objectContaining({ kind: 'execution-inspector', limited: true, host: 'host-0' }));
    }
    const placed = Object.values(readLedger(d).goals).filter(g => g.status !== 'verified').length;
    expect(placed).toBe(scene.wantMission + scene.wantCapsule);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('harvest holds live missions and counts only verified PRs and moved repair heads', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-mission-harvest-'));
  try {
    const dir = join(root, 'fleet-conductor');
    const now = new Date('2026-12-07T01:00:00Z');
    const at = now.toISOString();
    const policy = loadFleetConductorPolicy();
    const goals: Ledger['goals'] = {};
    const batches: Ledger['batches'] = {};
    const head = 'abcdef1234567890abcdef1234567890abcdef12';
    const ids = ['IMPLEMENT', 'LAND-REPAIR-42', 'LAND-REPAIR-43', 'RUNNING'];
    for (const id of ids) {
      const kind = id.startsWith('LAND') ? 'land-repair' : 'implement';
      goals[id] = { id, kind, title: id, version: 'test', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '',
        status: 'placed', batch: id, host: id, attempts: 0, at, triedHosts: [] };
      batches[id] = { id, at, host: id, executionPath: 'mission', hostClass: 'local', goalKinds: { [id]: kind },
        state: 'placed', goals: [id], account: null, repairHeads: { [id]: id === 'LAND-REPAIR-43' ? head : 'earlier' } };
    }
    let waits = false;
    const ports = {
      hosts: () => ids,
      readMission: (_host: string, id: string) => id === 'RUNNING' ? { status: 'running', id: 'live-id', lastReplyAt: at, ...(waits ? { shipping: true } : {}) } : {
        status: 'done', summary: `CHILD_RESULT ${id} pr=${id === 'IMPLEMENT' ? 41 : id.split('-').at(-1)} head=${head.slice(0, 12)}`,
      },
      prView: () => ({ state: 'OPEN', isDraft: true, head }),
    } as unknown as ConductorPorts;
    const d = { dir, now, policy, runId: 'harvest', ports };
    mkdirSync(dir);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    expect(nodeHarvest(d).queued).toEqual([41, 42]);
    expect(readLedger(d).batches.RUNNING).toMatchObject({ state: 'placed', lastReplyAt: at, missionId: 'live-id' });
    expect(readLedger(d).goals['LAND-REPAIR-43']?.status).toBe('autopsy');
    // SHIP-WAITS-NOT-LOST: past the mission's deadline too, finished work that waits for its PR is not cancelled, and gives its slot back
    waits = true;
    const late = { ...d, now: new Date(now.getTime() + (policy.yield.missionDeadlineMin + 1) * 60_000) };
    expect(nodeHarvest(late).queued).toEqual([]);
    const waiting = readLedger(d);
    expect([waiting.batches.RUNNING!.state, waiting.batches.RUNNING!.shipping, takesSlot(waiting.batches.RUNNING!), waiting.goals.RUNNING!.status]).toEqual(['placed', true, false, 'placed']);
    waits = false;
    expect(nodeHarvest(d).queued).toEqual([]);
    nodeReport(d);
    const report = JSON.parse(readFileSync(join(root, policy.yield.home, policy.yield.file), 'utf8'));
    expect(report.by_execution.local.implement.mission).toEqual({ goals: 1, outputs: 1, rate: 1 });
    expect(report.by_execution.local['land-repair'].mission).toEqual({ goals: 2, outputs: 1, rate: 0.5 });
    expect(report.pr_by_execution.local.implement.mission).toEqual({ goals: 1, outputs: 1, rate: 1 });
    expect(report.pr_by_execution.local['land-repair'].mission).toEqual({ goals: 2, outputs: 1, rate: 0.5 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('deadline cancellation preserves diagnostics and defers unconfirmed cancellation', () => {
  const root = mkdtempSync(join(tmpdir(), 'deadline-context-'));
  try {
    const dir = join(root, 'fleet-conductor'); mkdirSync(dir);
    const at = '2026-12-07T00:00:00.000Z';
    const policy = loadFleetConductorPolicy();
    const goals: Ledger['goals'] = {}; const batches: Ledger['batches'] = {};
    for (const id of ['success', 'deferred', 'shipping']) {
      goals[id] = { id, kind: 'implement', title: id, version: 'test', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', batch: id, host: id, attempts: 0, at, triedHosts: [] };
      batches[id] = { id, at, host: id, executionPath: 'mission', state: 'placed', goals: [id], account: null };
    }
    const calls: string[] = [];
    const ports = { hosts: () => ['success', 'deferred', 'shipping'], readMission: (_host: string, id: string) => ({ status: 'running', id: `mission-${id}`, lastReplyAt: '2026-12-07T00:01:00.000Z', ...(id === 'shipping' ? { shipping: true } : {}) }), cancelMission: (_host: string, id: string) => { calls.push(id); return id === 'success'; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-08T00:00:00Z'), policy, runId: 'deadline', ports };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    nodeHarvest(d);
    const ledger = readLedger(d);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const cancelled = events.find(e => e.kind === 'mission-cancelled');
    expect(cancelled).toMatchObject({ missionId: 'mission-success', host: 'success', placedAt: at, deadlineMin: policy.yield.missionDeadlineMin, lastReplyAt: '2026-12-07T00:01:00.000Z' });
    expect(JSON.stringify(ledger.batches.success)).toContain('mission-success');
    expect(JSON.stringify(ledger.batches.success)).toContain('2026-12-07T00:01:00.000Z');
    expect(ledger.batches.deferred!.state).toBe('placed');
    expect(ledger.batches.shipping!.state).toBe('placed');
    expect(calls.sort()).toEqual(['deferred', 'success']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('forcedCapsule keeps capsule routing across multiple goals even with a native mission door and capsuleShare 0.05', () => {
  const root = mkdtempSync(join(tmpdir(), 'forced-capsule-'));
  try {
    const dir = join(root, 'state', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-07T00:25:00Z');
    const at = now.toISOString();
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0.05, explorationShare: 0, forcedCapsule: true } };
    const hosts = ['host-0', 'host-1', 'host-2'];
    const goals: Ledger['goals'] = {};
    for (const host of hosts) {
      goals[host] = { id: host, title: host, goal: 'Task: synthetic work', version: 'test', kind: 'implement', world: 'ops', priority: 'P0',
        done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [] };
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'r', paths: { local: { implement: 'capsule' }, spot: { implement: 'capsule' } }, limited: {} }));
    let mission = 0;
    let capsule = 0;
    const ports = {
      hosts: () => hosts,
      preemptible: () => false,
      missionAvailable: () => ({ door: 'native', why: 'simulated native door' }),
      accountPin: () => ({ account: null, why: '' }),
      launch: (_host: string, _batch: string, rows: unknown[]) => { capsule += rows.length; return { ok: true, detail: '' }; },
      launchMission: () => { mission++; return { ok: true, id: 'mission-id' }; },
    } as unknown as ConductorPorts;
    nodePlace({ dir, now, policy, runId: 'r', ports });
    expect({ mission, capsule }).toEqual({ mission: 0, capsule: 3 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
