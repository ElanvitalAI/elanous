// FLEET-ROOM-EXCLUDE-STUCK (12-21 10:4xZ: room = 67 free slots − 106 waiting = 0 while 10 spots idled · the waiting goals could not
// leave — over the open-repair cap · no native door · behind shared files). A goal the last place tick left verified while a host
// still had room takes no room in the next read; a stale stuck list (past its TTL) counts again.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, nodeRead, PLACE_STUCK_FILE, type ConductorDeps, type ConductorPorts } from './graph-nodes.js';

const policy = loadFleetConductorPolicy();
// every offered worker admitted (placement admission is not what this scene proves)
const admit = (hosts: string[]): ConductorPorts['hosts'] => ((_: string, request?: { candidates: Array<{ host: string }> }) =>
  request ? request.candidates.map(c => c.host) : hosts) as ConductorPorts['hosts'];
const host = { hostname: 'spot', cpus: 18, load1: 5, totalRamMb: 131072, freeRamMb: 120000 };
const goal = (i: number, status: string, files: string[]) => ({ id: `G-${i}`, version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd',
  route: 'goal', why: '', status, attempts: 0, at: '2026-12-21T00:00:00Z', triedHosts: [], goal: 'test', files });

test('goals stuck behind shared files with an idle host take no room in the next read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-stuck-'));
  try {
    const launched: string[] = [];
    const ports = {
      hosts: admit(['spot']), batchHost: () => host, preemptible: () => true,
      throughput: () => ({ lands: null, target: null }), boards: () => [], accountPin: () => ({ account: null, why: 'test' }),
      launch: (h: string) => { launched.push(h); return { ok: true, detail: 'ok' }; },
      openPrs: () => [{ number: 9001, title: 'another seat', body: '', state: 'OPEN', updatedAt: '2026-12-21T10:00:00Z', files: [{ path: 'src/shared.ts' }] }],
    } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, ports, policy, now: new Date('2026-12-21T10:47:00Z'), runId: 'r1' };
    // an open PR holds shared.ts · 12 verified goals all need shared.ts → none can leave though the host has room
    const goals = Array.from({ length: 12 }, (_, i) => goal(i + 1, 'verified', ['src/shared.ts']));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
    expect(nodePlace(d)).toMatchObject({ outcome: 'none' });
    expect(launched).toEqual([]);
    const stuck = JSON.parse(readFileSync(join(dir, PLACE_STUCK_FILE), 'utf8'));
    expect(stuck.ids).toHaveLength(12);

    await nodeRead({ ...d, ports: { ...ports, hosts: admit(['spot']) }, now: new Date('2026-12-21T10:51:00Z'), runId: 'r2' });
    const fresh = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).capacity;
    expect(fresh.queued).toBe(0);
    expect(fresh.room).toBeGreaterThan(0);

    // past the TTL the list no longer counts: the 12 waiting goals take room again
    rmSync(join(dir, 'conductor.lock'), { force: true });
    await nodeRead({ ...d, ports: { ...ports, hosts: admit(['spot']) }, now: new Date('2026-12-21T11:30:00Z'), runId: 'r3' });
    expect(JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).capacity.queued).toBe(12);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a place tick with no host room marks nothing stuck — the queue is waiting for room', () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-stuck-full-'));
  try {
    const ports = {
      hosts: admit([]), batchHost: () => host, preemptible: () => true,
      throughput: () => ({ lands: null, target: null }), boards: () => [], accountPin: () => ({ account: null, why: 'test' }),
      launch: () => ({ ok: true, detail: 'ok' }),
    } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, ports, policy, now: new Date('2026-12-21T10:47:00Z'), runId: 'r1' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'G-1': goal(1, 'verified', []) }, batches: {}, pregates: {} }));
    nodePlace(d);
    expect(JSON.parse(readFileSync(join(dir, PLACE_STUCK_FILE), 'utf8')).ids).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
