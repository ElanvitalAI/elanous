// 임대관 host facts → WORLD-REGISTRY → kit/resource-facts routing (CEO 10:5x «machines must be routed by the ledger»).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { factsChanged, hostFacts, hostFactsEvents, writeHostFacts, type HostProbe } from './hosts.js';
import { readResourceLedger } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { hostsFor, pulseProbeHosts, sanitizeHosts } from '../kit/resource-facts/route.js';
import type { HostHealth } from '../kit/resource-facts/types.js';

const up = (host: string, load1: number, ncpu: number): HostProbe => ({ host, reachable: true, load1, ncpu });
const down = (host: string): HostProbe => ({ host, reachable: false, load1: null, ncpu: null, why: 'ssh: connect timed out' });
function routed(path: string, at: Date) {
  const { actors } = foldWorld(readResourceLedger(path), at);
  const hosts = Object.fromEntries(actors.map(a => [a.host, { roles: ['gate'] }]));
  const facts = resolveFacts({ actors, policy: { hosts }, now: at });
  return hostsFor('pregate', { facts, nowMs: +at, probe: host => ({ ...up(host, 1, 4), diskFreeMb: 30_000 }) })
    .filter(host => Object.hasOwn(hosts, host)).sort();
}

describe('임대관 host facts', () => {
  test('one probe → resource-facts schema (health · healthNote · load · ncpu · leases) — never roles', () => {
    expect(hostFacts(up('minim5', 4, 16), 2, '2026-11-27T10:00:00.000Z')).toEqual({ health: 'healthy', load1: 4, ncpu: 16, leases: 2, factsAt: '2026-11-27T10:00:00.000Z' });
    expect(hostFacts(down('msb1'), 0, '2026-11-27T10:00:00.000Z')).toMatchObject({ health: 'unhealthy', load1: null, ncpu: null, leases: 0, factsAt: '2026-11-27T10:00:00.000Z', unreachableSince: '2026-11-27T10:00:00.000Z' });
    expect(hostFacts(down('msb1'), 0, '2026-11-27T10:00:00.000Z').healthNote).toContain('ssh: connect timed out');
    expect(hostFacts(up('mbp', 1, 18), 0, '2026-11-27T10:00:00.000Z', true)).toMatchObject({ health: 'reserved', healthNote: 'maintenance window' });
    const ev = hostFactsEvents([up('minim5', 4, 16)], [], {}, new Date('2026-11-27T10:00:00.000Z'));
    expect(Object.keys(ev[0]!.actor.meta ?? {}).sort()).toEqual(['factsAt', 'health', 'healthNote', 'leases', 'load1', 'ncpu', 'unreachableSince']);
    expect(ev[0]!.actor.meta?.unreachableSince).toBeNull(); // an answering host clears its dark clock
    expect(ev[0]!.actor.meta?.roles).toBeUndefined();
  });

  test('rewritten only on a material change or after 5 min', () => {
    const prev = hostFacts(up('minim5', 4, 16), 2, '2026-11-27T09:58:00.000Z');
    expect(factsChanged(prev, hostFacts(up('minim5', 5, 16), 2, '2026-11-27T10:00:00.000Z'))).toBe(false);
    expect(factsChanged(prev, hostFacts(up('minim5', 12, 16), 2, '2026-11-27T10:00:00.000Z'))).toBe(true);
    expect(factsChanged(prev, hostFacts(up('minim5', 4, 16), 3, '2026-11-27T10:00:00.000Z'))).toBe(true);
    expect(factsChanged(prev, hostFacts(down('minim5'), 2, '2026-11-27T10:00:00.000Z'))).toBe(true);
    expect(factsChanged(prev, hostFacts(up('minim5', 4, 16), 2, '2026-11-27T10:03:00.000Z'))).toBe(true);
  });

  test('guardian preserves the reason of an open-ended maintenance hold', () => {
    const now = new Date('2026-11-27T10:00:00.000Z');
    const ev = hostFactsEvents([up('elangram', 1, 18)], [{ id: 'host:elangram', meta: {
      health: 'reserved', healthNote: 'Waiting for repair', maintenance: { phase: 'maintenance', note: 'Waiting for repair' },
    } }], {}, now);
    expect(ev[0]!.actor.meta?.healthNote).toBe('Waiting for repair');
  });

  test('a row in a maintenance window stays reserved even while its probe is healthy', () => {
    const now = new Date('2026-11-27T10:00:00.000Z');
    const ev = hostFactsEvents([up('mbp', 1, 18)], [{ id: 'host:mbp', meta: { maintenance: { phase: 'draining', defers: 0 } } }], {}, now);
    expect(ev.map(e => [e.actor.id, e.actor.meta?.health])).toEqual([['host:mbp', 'reserved']]);
  });

  test('end to end: written facts drive kit/resource-facts — an unhealthy host leaves pregate routing; recovery brings it back', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'host-facts-')), 'events.jsonl'); writeFileSync(path, '');
    const t0 = new Date('2026-11-27T10:00:00.000Z'); const t1 = new Date('2026-11-27T10:06:00.000Z');
    expect(writeHostFacts([up('minim5', 2, 16), down('msb1'), up('mbp', 3, 18), up('minih', 1, 14)], t0, path)).toBe(4);
    expect(routed(path, t0)).toEqual(['mbp', 'minih', 'minim5']);
    expect(writeHostFacts([up('minim5', 2, 16), up('msb1', 4, 32), up('mbp', 3, 18), up('minih', 1, 14)], t1, path)).toBe(4);
    expect(routed(path, t1)).toEqual(['mbp', 'minih', 'minim5', 'msb1']);
  });

  test('a facts write that cannot land returns 0 and never throws', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-facts-bad-')); const blocker = join(dir, 'blocker'); writeFileSync(blocker, 'x');
    expect(writeHostFacts([up('minim5', 1, 16)], new Date(), join(blocker, 'events.jsonl'))).toBe(0);
  });

});

describe('VM-ROLES 12-02 · CLOUD-HQ-FORMAL: the pulse probes the facts\' capacity hosts and approved paid VMs', () => {
  const f = (host: string, paid: boolean, paidApproved: boolean, health: HostHealth, hq = false) => ({ host, paid, paidApproved, health, hq });
  test('unpaid hosts always (any health — they must come back) · approved unreserved VMs · reserved / unapproved / HQ never', () => {
    const hosts = pulseProbeHosts([
      f('cap-a', false, false, 'healthy'), f('cap-b', false, false, 'reserved'), f('vm-a', true, true, 'healthy'), f('vm-b', true, true, 'unhealthy'),
      f('vm-c', true, true, 'reserved'), f('vm-d', true, false, 'unknown'), f('old-hq', false, false, 'unknown'), f('cloud-hq', true, true, 'healthy', true), f('vm-a', true, true, 'healthy'),
    ]);
    expect(hosts).toEqual(['cap-a', 'cap-b', 'old-hq', 'vm-a', 'vm-b']);
  });
  test('no facts → nothing to probe (no office host list)', () => {
    expect(pulseProbeHosts([])).toEqual([]);
  });
  test('sanitizing and hand-disk include registered paid fleet hosts, including reserved hosts', () => {
    expect(sanitizeHosts([
      f('cap-a', false, false, 'healthy'), f('vm-a', true, true, 'healthy'),
      f('vm-held', true, true, 'reserved'), f('vm-a', true, true, 'healthy'),
    ])).toEqual(['cap-a', 'vm-a', 'vm-held']);
  });
});
