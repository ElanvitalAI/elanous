import { expect, test } from 'bun:test';
import { hostRoom, parseStageSlotsPolicy, planRemoteLane } from '../../../kit/stage-slots/index.js';
import { withGuardianHeadroom } from '../../../kit/stage-slots/live.js';
import { hostFactsEvents, writeHostFacts } from '../../../guardian-agent/hosts.js';
import { simCli } from '../../in-process-cli.js';
import { runSimWorlds } from '../kernel.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

// LOCAL-ROOM-ONE-SIGNAL S1 acceptance fixture.
const expectedRoom = 6;
const host = { host: 'sim-host', ok: true, why: '', capacity: null, active: 0, ncpu: 18, load1: 7.6 };

test('impl lane uses guardian policy and excludes overload', () => {
  const doc = parse(readFileSync(new URL('../../../../graphs/policies/stage-slots.yaml', import.meta.url), 'utf8'));
  const policy = withGuardianHeadroom(parseStageSlotsPolicy(doc));
  const lane = policy.stages.impl!.remoteLane!;
  expect(lane.slotsPerHost).toBeNull();
  expect(lane.roomBasis).toBe('capacity');
  expect(lane.unmeasuredSlotsPerHost).toBe(6);
  expect(hostRoom(host, lane)).toBeGreaterThanOrEqual(expectedRoom);
  expect(hostRoom({ ...host, load1: host.ncpu * 2 }, lane)).toBe(0);
  expect(hostRoom({ ...host, load1: null }, lane)).toBe(6);
  expect(hostRoom({ ...host, ncpu: null }, lane)).toBe(6);
  const leaseCapacity = 4;
  const activeLeases = 1;
  expect(hostRoom({ ...host, load1: null, capacity: leaseCapacity, active: activeLeases }, lane)).toBe(leaseCapacity - activeLeases);
  const overloaded = { ...host, host: 'overloaded', load1: host.ncpu * 2 };
  const plan = planRemoteLane({ hosts: [host, overloaded], need: expectedRoom, prevOpen: [overloaded.host], policy: lane });
  expect(plan.open.map(entry => entry.host)).toEqual([host.host]);
  expect(plan.room).toBeGreaterThanOrEqual(expectedRoom);
  expect(plan.dropped.map(entry => entry.host)).toEqual([overloaded.host]);
});

test('shipped impl policy applies guardian thresholds to measured and unmeasured hosts', () => {
  const policy = parseStageSlotsPolicy(parse(readFileSync(new URL('../../../../graphs/policies/stage-slots.yaml', import.meta.url), 'utf8')));
  const lane = withGuardianHeadroom(policy, () => 0.8, () => 0.8).stages.impl!.remoteLane!;
  expect(lane.slotsPerHost).toBeNull();
  expect(lane.roomBasis).toBe('capacity');
  expect(lane.headroom).toBe(0.8);
  expect(lane.overloadLine).toBe(0.8);
  expect(hostRoom(host, lane)).toBe(14);
  expect(hostRoom({ ...host, load1: 18 }, lane)).toBe(0);
  expect(hostRoom({ ...host, load1: null }, lane)).toBe(6);
});

test('fixed capacity lane rejects overload and preserves unmeasured behavior', () => {
  const policy = { slotsPerHost: 6, headroom: 0.8, roomBasis: 'capacity' as const, overloadLine: 0.8 };
  expect(hostRoom({ ...host, load1: 18 }, policy)).toBe(0);
  expect(hostRoom({ ...host, load1: null }, policy)).toBe(6);
  expect(hostRoom(host, { slotsPerHost: 6 })).toBe(6);
});

test('successful probe writes capacity and heartbeat; unreachable probe does not invent them', () => {
  const now = new Date('2026-12-11T00:00:00Z');
  const probe = { host: host.host, reachable: true, ncpu: host.ncpu, load1: host.load1, memAvailGb: 8, diskFreeMb: 1024 };
  const [event] = hostFactsEvents([probe], [], {}, now);
  expect(event!.actor.meta).toMatchObject({ capacity: { cores: 18, load1: 7.6, memAvailGb: 8, diskFreeGb: 1 }, lastHeartbeatAt: now.toISOString() });
  const later = new Date('2026-12-11T00:01:00Z');
  const [repeat] = hostFactsEvents([probe], [{ id: event!.actor.id, meta: event!.actor.meta! }], {}, later);
  expect(repeat!.actor.meta?.lastHeartbeatAt).toBe(later.toISOString());
  const [down] = hostFactsEvents([{ ...probe, reachable: false, ncpu: null, load1: null }], [], {}, now);
  expect(down!.actor.meta?.capacity).toBeUndefined();
  expect(down!.actor.meta?.lastHeartbeatAt).toBeUndefined();
  const [partial] = hostFactsEvents([{ ...probe, memAvailGb: undefined }], [], {}, now);
  expect(partial!.actor.meta?.capacity).toBeUndefined();
  expect(partial!.actor.meta?.lastHeartbeatAt).toBeUndefined();
});

test('common network failure holds existing registry rows without inventing a heartbeat', () => {
  const root = mkdtempSync(join(tmpdir(), 'local-room-hold-'));
  try {
    const now = new Date('2026-12-11T00:00:00Z');
    const path = resourceLedgerPath(root);
    const probe = { host: host.host, reachable: true, ncpu: host.ncpu, load1: host.load1, memAvailGb: 8, diskFreeMb: 1024 };
    expect(writeHostFacts([probe], now, path)).toBe(1);
    const before = readFileSync(path, 'utf8');
    const events: string[] = [];
    const written = runHostAvailabilityPulse([probe], new Date('2026-12-11T00:01:00Z'), root, {
      checkHq: () => 'simulated upstream failure', poolSize: () => 1, publish: event => { events.push(event); }, card: () => null,
    }, path);
    expect(written).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(events).toContain('hq-network-degraded');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('guardian probe is visible in isolated world host ls', async () => {
  const root = mkdtempSync(join(tmpdir(), 'local-room-'));
  try {
    const now = new Date();
    const path = resourceLedgerPath(root);
    const probe = { host: host.host, reachable: true, ncpu: host.ncpu, load1: host.load1, memAvailGb: 8, diskFreeMb: 1024 };
    expect(writeHostFacts([probe], now, path)).toBe(1);
    const result = await simCli(['--config-dir', root, 'world', 'host', 'ls', '--all', '--json'], {
      mode: 'spawn', stateRoot: root, allowPaths: [['world', 'host', 'ls']],
    });
    expect(result.exitCode).toBe(0);
    const rows = JSON.parse(result.stdout) as Array<{ host: string; guardian?: unknown }>;
    expect(rows.find(row => row.host === host.host)?.guardian).toMatchObject({
      capacity: { cores: 18, load1: 7.6, memAvailGb: 8, diskFreeGb: 1 }, lastHeartbeatAt: now.toISOString(),
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('scene exercises registry and lane but does not claim unverified consumers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'local-room-scene-'));
  try {
    const summary = await runSimWorlds({ worldId: 'nexus', only: 'LOCAL-ROOM-ONE-SIGNAL', stateRoot: root,
      runId: 'local-room', seed: 1, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios).toHaveLength(1);
    expect(summary.scenarios[0]!.diffFirstLine).toContain('ten consumer integrations are not yet verified');
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('local-room.observed');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
