import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, registerManualShipBatch, type ConductorPorts } from './graph-nodes.js';
import { nodeShipRound } from './ship-round.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from './mission-harvest.js';

test('legacy manual shipment uses its title and is not shipped twice', async () => {
  const dir = conductorTestDir('legacy-manual-title-');
  try {
    const policy = loadFleetConductorPolicy();
    const titles: string[] = [];
    const ports = { preemptible: () => true, hosts: () => ['worker-a'],
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'legacy', state: 'done', summary: 'CAPSULE_SHIP legacy branch=capsule/legacy head=abcdef1234567890' }] }),
      shipToHq: (input: { title: string }) => { titles.push(input.title); return { ok: true, pr: 123, head: 'abcdef1234567890' }; },
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-11T09:00:00Z'), policy, ports, runId: 'legacy' };
    expect(registerManualShipBatch(d, { id: 'batch', host: 'worker-a', env: policy.ship.env, goals: [{ id: 'legacy', title: 'Legacy work' }] })).toBe(true);
    nodeHarvest(d);
    expect((await nodeShipRound(d)).queued).toEqual([123]);
    nodeHarvest(d);
    expect((await nodeShipRound(d)).queued).toEqual([]);
    expect(titles).toEqual(['Legacy work']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const first = { missionId: '11111111-aaaa-4bbb-8ccc-000000000001', host: 'worker-a', cell: 'SIM-END-1', version: '0.4.17', priority: 'P0', title: 'first', goalText: '# First goal', branch: 'OP/end-1', checkout: '~/fleet/wt/end-1', base: 'main', seat: 'OP', claim: false };
const second = { ...first, missionId: '22222222-aaaa-4bbb-8ccc-000000000002', cell: 'SIM-END-2', branch: 'OP/end-2', checkout: '~/fleet/wt/end-2' };

test('two independently registered missions completing together are each harvested once across ticks', async () => {
  const dir = conductorTestDir('harvest-completions-');
  try {
    const now = new Date('2026-12-15T11:00:00Z');
    const missionHarvest = loadMissionHarvestPolicy();
    for (const mission of [first, second]) expect(registerSupervisorMission(dir, missionHarvest, mission, now).ok).toBe(true);
    let done = false;
    const shipped: string[] = [];
    const ports = { readMission: () => ({ status: done ? 'done' : 'running', summary: 'completed' }), missionBranch: () => ({ ahead: 1, head: 'a'.repeat(40) }),
      missionPushCheck: () => ({ ok: true }), missionInMain: () => ({ landed: false, missing: 1 }), mainSubjects: () => [],
      shipToHq: ({ branch }: { branch: string }) => { shipped.push(branch); return { ok: true, pr: branch === first.branch ? 101 : 102, head: 'a'.repeat(40) }; },
    } as unknown as ConductorPorts;
    const d = { dir, now, policy: loadFleetConductorPolicy(), missionHarvest, ports, runId: 'running' };
    nodeHarvest(d);
    await nodeShipRound(d);
    expect(shipped).toEqual([]);
    done = true;
    nodeHarvest({ ...d, runId: 'both-finished' });
    await nodeShipRound({ ...d, runId: 'both-finished' });
    nodeHarvest({ ...d, runId: 'restart' });
    await nodeShipRound({ ...d, runId: 'restart' });
    expect(shipped.sort()).toEqual([first.branch, second.branch].sort());
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(e => e.kind === 'mission-harvest-ship').map(e => e.cell).sort()).toEqual([first.cell, second.cell].sort());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('unread mission push check stays pending while another mission proceeds, then retries', async () => {
  const dir = conductorTestDir('harvest-push-unread-');
  try {
    const now = new Date('2026-12-15T11:00:00Z');
    const missionHarvest = loadMissionHarvestPolicy();
    for (const mission of [first, second]) expect(registerSupervisorMission(dir, missionHarvest, mission, now).ok).toBe(true);
    let available = false;
    const shipped: string[] = [];
    const ports = {
      readMission: () => ({ status: 'done', summary: 'completed' }),
      missionBranch: () => ({ ahead: 1, head: 'a'.repeat(40) }),
      missionPushCheck: (_host: string, _checkout: string, branch: string) => branch === first.branch && !available
        ? { ok: false, refused: false, detail: 'read timed out' } : { ok: true },
      missionInMain: () => ({ landed: false, missing: 1 }), mainSubjects: () => [],
      shipToHq: ({ branch }: { branch: string }) => { shipped.push(branch); return { ok: true, pr: branch === first.branch ? 101 : 102, head: 'a'.repeat(40) }; },
    } as unknown as ConductorPorts;
    const d = { dir, now, policy: loadFleetConductorPolicy(), missionHarvest, ports, runId: 'unread' };
    nodeHarvest(d); await nodeShipRound(d);
    expect(shipped).toEqual([second.branch]);
    expect(readLedger(d).goals[first.cell]?.status).not.toBe('done');
    available = true;
    nodeHarvest({ ...d, runId: 'retry' }); await nodeShipRound({ ...d, runId: 'retry' });
    nodeHarvest({ ...d, runId: 'repeat' }); await nodeShipRound({ ...d, runId: 'repeat' });
    expect(shipped).toEqual([second.branch, first.branch]);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('mission-push-check-unread');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('harvest event write failure before shipping leaves registration retryable', async () => {
  const dir = conductorTestDir('harvest-event-failure-');
  try {
    const now = new Date('2026-12-15T11:00:00Z');
    const missionHarvest = loadMissionHarvestPolicy();
    expect(registerSupervisorMission(dir, missionHarvest, first, now).ok).toBe(true);
    let ships = 0;
    const ports = { readMission: () => ({ status: 'done', summary: 'completed' }), missionBranch: () => ({ ahead: 1, head: 'a'.repeat(40) }),
      missionPushCheck: () => ({ ok: true }), missionInMain: () => ({ landed: false, missing: 1 }), mainSubjects: () => [],
      shipToHq: () => { ships++; return { ok: true, pr: 101, head: 'a'.repeat(40) }; },
    } as unknown as ConductorPorts;
    const d = { dir, now, policy: loadFleetConductorPolicy(), missionHarvest, ports, runId: 'failed-write' };
    const events = join(dir, 'events.jsonl');
    mkdirSync(events);
    expect(() => nodeHarvest(d)).toThrow();
    expect(ships).toBe(0);
    expect(readLedger(d).missionInbox ?? 0).toBe(0);
    rmSync(events, { recursive: true });
    nodeHarvest({ ...d, runId: 'retry' });
    await nodeShipRound({ ...d, runId: 'retry' });
    nodeHarvest({ ...d, runId: 'restart' });
    await nodeShipRound({ ...d, runId: 'restart' });
    expect(ships).toBe(1);
    const rows = readFileSync(events, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.filter(e => e.kind === 'mission-harvest-ship')).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
