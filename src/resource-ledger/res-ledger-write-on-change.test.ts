// RES-LEDGER-WRITE-ON-CHANGE — an observed probe, and a lease/self-probe observation that did not change,
// used to append a ledger row on every pulse (12-18 · 219MB · world-actor 230k rows).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { hostFactsEvents, type HostProbe } from '../guardian-agent/hosts.js';
import { leaseProbeObservations, recordHostObservations, selfProbe } from '../kit/host-liveness/observations.js';
import { loadHostObservationPolicy } from '../kit/host-liveness/observations.js';

const probe = (host: string): HostProbe => ({
  host, reachable: true, load1: 4, ncpu: 16, memAvailGb: 8, diskFreeMb: 2048,
});

test('an unchanged observed probe inside the keepalive window writes no world-actor row', () => {
  const t0 = new Date('2026-12-18T10:00:00.000Z');
  const [first] = hostFactsEvents([probe('sim-host')], [], {}, t0);
  expect(first).toBeDefined();
  const inside = hostFactsEvents(
    [probe('sim-host')],
    [{ id: first!.actor.id, meta: first!.actor.meta! }],
    {},
    new Date(t0.getTime() + 60_000),
  );
  expect(inside).toEqual([]);
  const kept = hostFactsEvents(
    [probe('sim-host')],
    [{ id: first!.actor.id, meta: first!.actor.meta! }],
    {},
    new Date('2026-12-18T10:05:00.000Z'),
  );
  expect(kept).toHaveLength(1);
  expect(kept[0]!.actor.meta?.lastHeartbeatAt).toBe('2026-12-18T10:05:00.000Z');
});

test('a repeated lease probe and the same self-probe fact append once per keepalive, not twice per pulse', () => {
  const root = mkdtempSync(join('/tmp', 'res-ledger-woc-'));
  try {
    const ledger = join(root, 'events.jsonl');
    const policy = loadHostObservationPolicy();
    const at = (min: number) => new Date(Date.parse('2026-12-18T10:00:00.000Z') + min * 60_000).toISOString();
    const lease = (min: number) => leaseProbeObservations([{ host: 'sim-host', reachable: true }], at(min));
    expect(recordHostObservations(lease(0), ledger)).toBe(true);
    expect(recordHostObservations(lease(1), ledger)).toBe(true);
    const ssh = selfProbe('sim-host', policy, new Date(at(1)), { tailnet: () => 'online', ssh: (() => ({ status: 0, stderr: '' })) as never });
    expect(recordHostObservations(ssh, ledger)).toBe(true);
    expect(recordHostObservations(ssh, ledger)).toBe(true);
    const lines = readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { signal: string; source: string });
    expect(lines.map(l => `${l.source}:${l.signal}`)).toEqual([
      'guardian:lease-probe:probe', 'guardian:self-probe:tailnet', 'guardian:self-probe:ssh',
    ]);
    expect(recordHostObservations(lease(5), ledger)).toBe(true);
    const after = readFileSync(ledger, 'utf8').trim().split('\n');
    expect(after).toHaveLength(4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
