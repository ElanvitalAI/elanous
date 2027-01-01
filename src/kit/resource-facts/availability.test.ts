// CLOUD-HQ-FORMAL ② — host availability by probe (threshold in graphs/policies/host-availability.yaml), not by hand.
// Expected values are independent literals (rule 11): host names, minutes and timestamps are spelled here, not derived.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostFactsEvents, type HostProbe } from '../../guardian-agent/hosts.js';
import { readResourceLedger, recordWorldEvents } from '../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import { availabilityStep, liveAvailabilityPolicy, parseAvailabilityPolicy, parseTailnetPeers, tailnetPresence, type AvailabilityPolicy } from './availability.js';
import { resolveFacts } from './facts.js';
import { filterRoutable, hostsFor, pickHost } from './route.js';
import type { PolicyFile } from './types.js';

const TEN: AvailabilityPolicy = { unreachableAfterMin: 10, tailnetStatusTtlSec: 60 };
const up = (host: string): HostProbe => ({ host, reachable: true, load1: 1, ncpu: 16, diskFreeMb: 100_000 });
const dark = (host: string): HostProbe => ({ host, reachable: false, load1: null, ncpu: null, why: 'tailnet offline' });
// Two capacity hosts with the gate role, declared by policy (no code default involved).
const POLICY: PolicyFile = { hosts: { 'cap-a': { roles: ['gate', 'test'], priority: 1 }, 'cap-b': { roles: ['gate', 'test'], priority: 2 } } };

/** The test's own hosts among the routed ones (the code-default seed hosts are not under test here). */
const ours = (hosts: string[]) => hosts.filter(h => h.startsWith('cap-'));
const OURS = { exclude: ['minim5', 'mbp', 'msb1', 'minih', 'mshq'] };

/** One guardian pulse at `at`: probes → world rows (the real writer path) → resolved facts. */
function pulse(path: string, at: string, probes: HostProbe[]) {
  const now = new Date(at);
  const events = readResourceLedger(path);
  recordWorldEvents(hostFactsEvents(probes, foldWorld(events, now).actors, {}, now, 'loop:guardian/lease', TEN), path);
  return resolveFacts({ actors: foldWorld(readResourceLedger(path), now).actors, policy: POLICY, now });
}

describe('availabilityStep (pure)', () => {
  test('a blip holds the last health; ≥ threshold → unavailable; the first answer → available', () => {
    const t0 = availabilityStep({ health: 'healthy' }, false, 'ssh: timed out', new Date('2026-12-03T05:00:00.000Z'), TEN);
    expect(t0).toMatchObject({ health: 'healthy', unreachableSince: '2026-12-03T05:00:00.000Z' });
    const t9 = availabilityStep({ health: 'healthy', unreachableSince: '2026-12-03T05:00:00.000Z' }, false, null, new Date('2026-12-03T05:09:59.000Z'), TEN);
    expect(t9.health).toBe('healthy');
    const t10 = availabilityStep({ health: 'healthy', unreachableSince: '2026-12-03T05:00:00.000Z' }, false, 'tailnet offline', new Date('2026-12-03T05:10:00.000Z'), TEN);
    expect(t10.health).toBe('unhealthy');
    expect(t10.note).toContain('tailnet offline');
    expect(availabilityStep({ health: 'unhealthy', unreachableSince: '2026-12-03T05:00:00.000Z' }, true, null, new Date('2026-12-04T09:00:00.000Z'), TEN))
      .toEqual({ health: 'healthy', unreachableSince: null, note: null });
  });
  test('resource facts use the guardian work-disk capacity', () => {
    const f = resolveFacts({
      actors: [{ id: 'host-cap-a', kind: 'host', host: 'cap-a', declaredState: 'on', state: 'active', reason: null, meta: { health: 'healthy', factsAt: '2026-12-03T05:00:00.000Z', load1: 1, ncpu: 16, leases: 0, diskFreeMb: 183_000 } }],
      policy: POLICY,
      now: new Date('2026-12-03T05:01:00.000Z'),
    });
    expect(f.hosts.find(h => h.host === 'cap-a')?.diskFreeMb).toBe(183_000);
  });

  test('a host never seen is not vouched for while dark · threshold 0 = at once', () => {
    expect(availabilityStep(null, false, null, new Date('2026-12-03T05:00:00.000Z'), TEN).health).toBe('unhealthy');
    expect(availabilityStep({ health: 'healthy' }, false, null, new Date('2026-12-03T05:00:00.000Z'), { unreachableAfterMin: 0, tailnetStatusTtlSec: 0 }).health).toBe('unhealthy');
  });
  test('policy YAML parses; a negative or missing number is refused; the repo policy reads', () => {
    expect(parseAvailabilityPolicy('availability:\n  unreachable_after_min: 7\n  tailnet_status_ttl_sec: 30\n')).toEqual({ unreachableAfterMin: 7, tailnetStatusTtlSec: 30 });
    expect(() => parseAvailabilityPolicy('availability:\n  unreachable_after_min: -1\n  tailnet_status_ttl_sec: 30\n')).toThrow();
    expect(() => parseAvailabilityPolicy('availability: {}\n')).toThrow();
    expect(liveAvailabilityPolicy().unreachableAfterMin).toBe(10);
  });
});

describe('end to end: dark host → out of every chooser after the threshold → back on its first answer', () => {
  test('hosts.pregate · filterRoutable · pickHost', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'avail-')), 'events.jsonl'); writeFileSync(path, '');
    const f0 = pulse(path, '2026-12-03T05:00:00.000Z', [up('cap-a'), up('cap-b')]);
    expect(ours(hostsFor('pregate', { facts: f0, probe: up }))).toEqual(['cap-a', 'cap-b']);
    // cap-a goes dark: 5 min later it is still routed (one blip never drops a host)
    pulse(path, '2026-12-03T05:02:00.000Z', [dark('cap-a'), up('cap-b')]);
    const f5 = pulse(path, '2026-12-03T05:07:00.000Z', [dark('cap-a'), up('cap-b')]);
    expect(ours(hostsFor('pregate', { facts: f5, probe: up }))).toEqual(['cap-a', 'cap-b']);
    // ≥ 10 min dark → unavailable: gone from hosts.pregate, from a caller-supplied list, and from the live pick
    const f10 = pulse(path, '2026-12-03T05:12:00.000Z', [dark('cap-a'), up('cap-b')]);
    expect(ours(hostsFor('pregate', { facts: f10, probe: up }))).toEqual(['cap-b']);
    expect(filterRoutable(['cap-a', 'cap-b'], 'pregate', f10, up)).toEqual(['cap-b']);
    const pick = pickHost('pregate', { ...OURS, facts: f10, probe: (h) => ({ host: h, reachable: true, load1: 0, ncpu: 16, diskFreeMb: 100_000 }), leaseFull: new Set(), inflight: {}, capacities: {}, recordDispatch: false });
    expect(pick.host).toBe('cap-b');
    expect(pick.candidates).toEqual(['cap-b']);
    expect(pick.skipped.find(s => s.host === 'cap-a')?.why).toContain('unhealthy');
    // it answers again → back in on the same pulse
    const back = pulse(path, '2026-12-05T08:00:00.000Z', [up('cap-a'), up('cap-b')]);
    expect(ours(hostsFor('pregate', { facts: back, probe: up }))).toEqual(['cap-a', 'cap-b']);
  });
  test('no host chooser picks an unavailable host even when it is the only one', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'avail-only-')), 'events.jsonl'); writeFileSync(path, '');
    pulse(path, '2026-12-03T05:00:00.000Z', [up('cap-a'), up('cap-b')]);
    pulse(path, '2026-12-03T05:00:30.000Z', [dark('cap-a'), dark('cap-b')]);
    const f = pulse(path, '2026-12-03T05:11:00.000Z', [dark('cap-a'), dark('cap-b')]);
    expect(ours(hostsFor('pregate', { facts: f, probe: up }))).toEqual([]);
    expect(pickHost('pregate', { ...OURS, facts: f, probe: (h) => ({ host: h, reachable: true, load1: 0, ncpu: 16, diskFreeMb: 100_000 }), leaseFull: new Set(), inflight: {}, capacities: {}, recordDispatch: false }).host).toBeNull();
  });
});

describe('tailnet presence (replaces the ssh ProxyCommand hack)', () => {
  const status = JSON.stringify({
    Self: { HostName: 'cloud-hq', DNSName: 'cloud-hq.tailnet.ts.net.', TailscaleIPs: ['100.64.0.1'], Online: true },
    Peer: {
      a: { HostName: 'StudioOffice', DNSName: 'office-a.tailnet.ts.net.', TailscaleIPs: ['100.64.0.2'], Online: false },
      b: { HostName: 'vm-b', DNSName: 'vm-b-1.tailnet.ts.net.', TailscaleIPs: ['100.64.0.3'], Online: true },
      c: { HostName: 'vm-b', DNSName: 'vm-b.tailnet.ts.net.', TailscaleIPs: ['100.64.0.9'], Online: false },
    },
  });
  const peers = parseTailnetPeers(status);
  test('match by the ssh target IP first (two peers share a HostName), then MagicDNS label, else unknown', () => {
    expect(peers).toHaveLength(3);
    expect(tailnetPresence('office-a', '100.64.0.2', peers)).toBe('offline');
    expect(tailnetPresence('vm-b', '100.64.0.3', peers)).toBe('online');
    expect(tailnetPresence('office-a', null, peers)).toBe('offline');
    expect(tailnetPresence('elsewhere', '10.0.0.5', peers)).toBe('unknown');
    expect(parseTailnetPeers('not json')).toEqual([]);
  });
});
