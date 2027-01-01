import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from './graph-nodes.js';
import { nodeShipRound } from './ship-round.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { loadMissionHarvestPolicy, readMissionInbox, registerSupervisorMission } from './mission-harvest.js';

const sample = { missionId: '22222222-aaaa-4bbb-8ccc-000000000002', host: 'worker-a', cell: 'SIM-FAIL', version: '0.4.17', priority: 'P0', title: 'failure', branch: 'OP/sim-fail', checkout: '~/fleet-work/wt/sim-fail', base: 'main', seat: 'OP', claim: false };

test('actual inbox write and read errors surface, then retry succeeds', () => {
  const dir = conductorTestDir('mission-io-failure-');
  try {
    const policy = loadMissionHarvestPolicy();
    const inbox = join(dir, policy.inbox);
    mkdirSync(inbox, { recursive: true }); // a directory cannot be appended to or read as a file
    expect(() => registerSupervisorMission(dir, policy, sample, new Date())).toThrow();
    expect(() => readMissionInbox(dir, policy, 0)).toThrow();
    rmSync(inbox, { recursive: true });
    expect(registerSupervisorMission(dir, policy, sample, new Date()).ok).toBe(true);
    const read = readMissionInbox(dir, policy, 0);
    expect(read.rows.map(r => r.missionId)).toEqual([sample.missionId]);
    expect(read.refused).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('concurrent duplicate registration processes are adopted once and ship once', async () => {
  const dir = conductorTestDir('mission-concurrent-');
  try {
    const policy = loadMissionHarvestPolicy();
    const modulePath = join(import.meta.dir, 'mission-harvest.ts');
    const code = `import {loadMissionHarvestPolicy,registerSupervisorMission} from ${JSON.stringify(modulePath)}; const result=registerSupervisorMission(${JSON.stringify(dir)},loadMissionHarvestPolicy(),${JSON.stringify(sample)},new Date()); if(!result.ok) process.exit(1);`;
    const children = Array.from({ length: 8 }, () => Bun.spawn([process.execPath, '-e', code], { stdout: 'ignore', stderr: 'pipe' }));
    const exits = await Promise.all(children.map(child => child.exited));
    expect(exits).toEqual(Array(8).fill(0));
    const inbox = readMissionInbox(dir, policy, 0);
    expect(inbox.rows).toHaveLength(8);
    expect(inbox.refused).toEqual([]);
    const ships: string[] = [];
    const ports = { readMission: () => ({ status: 'done', summary: 'done' }), missionBranch: () => ({ ahead: 1, head: 'a'.repeat(40) }),
      missionPushCheck: () => ({ ok: true }), missionInMain: () => ({ landed: false, missing: 1 }), mainSubjects: () => [],
      shipToHq: ({ branch }: { branch: string }) => { ships.push(branch); return { ok: true, pr: 12345, head: 'a'.repeat(40) }; },
    } as unknown as ConductorPorts;
    const deps = { dir, now: new Date(), policy: loadFleetConductorPolicy(), missionHarvest: policy, ports, runId: 'concurrent' };
    nodeHarvest(deps);
    await nodeShipRound(deps);
    nodeHarvest({ ...deps, runId: 'restart' });
    await nodeShipRound({ ...deps, runId: 'restart' });
    expect(ships).toEqual([sample.branch]);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(e => e.kind === 'mission-harvest-adopted')).toHaveLength(1);
    expect(events.filter(e => e.kind === 'mission-harvest-renewed')).toHaveLength(7);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('duplicate mission registrations survive a conductor restart and yield one ship', async () => {
  const dir = conductorTestDir('mission-restart-');
  try {
    const policy = loadFleetConductorPolicy();
    const missionHarvest = loadMissionHarvestPolicy();
    const now = new Date('2026-12-15T11:00:00Z');
    const registration = { missionId: '11111111-aaaa-4bbb-8ccc-000000000001', host: 'worker-a', cell: 'SIM-RESTART', version: '0.4.17', priority: 'P0', title: 'restart', branch: 'OP/sim-restart', checkout: '~/fleet-work/wt/sim-restart', base: missionHarvest.base, seat: 'OP', claim: false };
    expect(registerSupervisorMission(dir, missionHarvest, registration, now).ok).toBe(true);
    expect(registerSupervisorMission(dir, missionHarvest, registration, now).ok).toBe(true);
    let running = true;
    const shipments: string[] = [];
    const ports = { readMission: () => running ? { status: 'running' } : { status: 'done', summary: 'done' },
      missionBranch: () => ({ ahead: 1, head: 'a'.repeat(40) }),
      missionPushCheck: () => ({ ok: true }), missionInMain: () => ({ landed: false, missing: 1 }), mainSubjects: () => [],
      shipToHq: ({ branch }: { branch: string }) => { shipments.push(branch); return { ok: true, pr: 12345, head: 'a'.repeat(40) }; },
    } as unknown as ConductorPorts;
    const first = { dir, now, policy, missionHarvest, ports, runId: 'before-restart' };
    nodeHarvest(first);
    await nodeShipRound(first);
    expect(shipments).toEqual([]);
    expect(Object.keys(readLedger(first).batches)).toEqual([`mission-${registration.missionId}`]);
    running = false;
    // A new dependency object and run ID model restart; only the on-disk ledger and inbox carry state.
    const restarted = { dir, now: new Date(now.getTime() + 1000), policy: loadFleetConductorPolicy(), missionHarvest: loadMissionHarvestPolicy(), ports, runId: 'after-restart' };
    nodeHarvest(restarted);
    await nodeShipRound(restarted);
    nodeHarvest({ ...restarted, runId: 'later-tick' });
    await nodeShipRound({ ...restarted, runId: 'later-tick' });
    expect(shipments).toEqual(['OP/sim-restart']);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(e => e.kind === 'mission-harvest-adopted')).toHaveLength(1);
    expect(events.filter(e => e.kind === 'mission-harvest-renewed')).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
