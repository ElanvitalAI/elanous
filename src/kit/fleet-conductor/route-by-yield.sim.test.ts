import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeReport, readLedger, runConductorNode, takesSlot, type ConductorPorts, type GoalRow, type Ledger } from './graph-nodes.js';

// FLEET-ROUTE-MISSION-FIRST: exploration 0.05 → 1 goal in 20 takes the other path · forced_capsule false → a host with no mission
// door (or missions HQ cannot hear) places nothing; `forced: true` is the revert (the old capsule fallback).
const scenarios = [
  { name: 'local favors missions and explores capsules', spot: false, flip: false, silent: false, forced: false, wantMission: 95, wantCapsule: 5 },
  { name: 'spot without a mission door waits instead of a capsule', spot: true, flip: false, silent: false, forced: false, wantMission: 0, wantCapsule: 0 },
  { name: 'reverted: spot without a mission door uses capsules', spot: true, flip: false, silent: false, forced: true, wantMission: 0, wantCapsule: 100 },
  { name: 'inspector flips deteriorating mission yield', spot: false, flip: true, silent: false, forced: false, wantMission: 5, wantCapsule: 95 },
  { name: 'inspector stops mission placement on the host whose missions are silent', spot: false, flip: false, silent: true, forced: false, wantMission: 95, wantCapsule: 4 },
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
    const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0.05, forcedCapsule: scene.forced } };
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
