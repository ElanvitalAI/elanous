// Synthetic events at the installed guardian tick; real registry writes and folded route facts.
// Process lifecycle: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a (no process lifecycle changes).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostObservation, liveHostHealthTick } from '../../../kit/host-liveness/observations.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { calm, POLICY } from '../../../kit/res-organs/world-scenes.js';
import { worldRows } from '../../../kit/res-organs/world-rows.js';
import type { Lease } from '../../../res-graphs/burst.js';

function scene(run: (w: ReturnType<typeof world>) => void) {
  const root = mkdtempSync(join(tmpdir(), 'guardian-ledger-'));
  try { run(world(root)); } finally { rmSync(root, { recursive: true, force: true }); }
}
function world(root: string) {
  const ledgerPath = join(root, 'events.jsonl');
  const now = new Date();
  const probes: string[] = [];
  const row = (host: string) => hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, host);
  const add = (host: string, tags: string[] = [], reason = 'fixture') => {
    expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason, health: 'down', addTags: tags }, { ledgerPath, now }).result).toBe('applied');
  };
  const tick = (leases: Lease[] = [], ok = true) => liveHostHealthTick(now, { ledgerPath, stateRoot: root, leases,
    probe: host => { probes.push(host); return (['ssh', 'tailnet'] as const).map(signal => hostObservation({
      host, signal, ok, source: 'guardian:self-probe', at: now.toISOString(), by: 'GUARDIAN',
    })); },
  });
  const lease = (host: string, patch: Partial<Lease> = {}): Lease => ({ id: `lease-${host}`, host, state: 'active',
    requestedAt: new Date(now.getTime() - 60_000).toISOString(), endsAt: now.toISOString(), ttlMin: 1,
    reason: 'synthetic purpose', requester: 'GUARDIAN', budgetUsd: null, ...patch });
  return { root, ledgerPath, now, probes, row, add, tick, lease };
}

test('C1: completed purpose, stopped and expired temporary leases retire through the normal door', () => scene(w => {
  const cases = [{ state: 'stopped' as const }, { requesterDone: true, endsAt: undefined }, {}];
  cases.forEach((patch, i) => w.add(`temporary-${i}`, ['lifecycle:temporary']));
  w.add('permanent');
  w.add('renewed', ['lifecycle:temporary']);
  w.add('unleased', ['lifecycle:temporary']);
  w.tick([...cases.map((patch, i) => w.lease(`temporary-${i}`, patch)), w.lease('permanent'),
    w.lease('renewed'), w.lease('renewed', { requestedAt: w.now.toISOString(), endsAt: new Date(w.now.getTime() + 60_000).toISOString() })]);
  cases.forEach((_, i) => expect(w.row(`temporary-${i}`)).toMatchObject({ state: 'retired', health: 'retired' }));
  for (const host of ['permanent', 'renewed', 'unleased']) expect(w.row(host)?.state).toBe('active');
  expect(w.probes.filter(h => h.startsWith('temporary-'))).toEqual([]);
  const retire = readResourceLedger(w.ledgerPath).filter(e => e.event === 'world-actor' && e.actor.meta?.registryOp === 'retire');
  expect(retire).toHaveLength(cases.length);
}));

test('C1: lease reflex restores ready in one tick with fresh transport proofs; maintenance remains held', () => scene(w => {
  w.add('reflex', [], 'lease stopped — remove from all lanes');
  w.add('maintenance', [], 'maintenance');
  const report = w.tick();
  expect(w.row('reflex')?.health).toBe('ready');
  expect(w.row('maintenance')?.health).toBe('down');
  expect(report.applied.map(t => t.host)).toEqual(['reflex']);
  expect(report.downAging?.map(h => h.host)).not.toContain('reflex');
}));

test('C1 edge: failed probes never lift the reflex', () => scene(w => {
  w.add('reflex', [], 'lease stopped — remove from all lanes');
  w.tick([], false);
  expect(w.row('reflex')?.health).toBe('down');
}));

test('C2: expected-off standby is neither down nor probed nor eligible; HQ is protected', () => scene(w => {
  w.add('expected-off', ['lifecycle:standby']);
  recordWorldEvents([{ event: 'world-actor', at: w.now.toISOString(), by: 'GUARDIAN',
    actor: { id: 'host:expected-off', kind: 'host', mode: 'owner', meta: { health: 'unhealthy' } } }], w.ledgerPath);
  w.add('control', [], 'maintenance');
  w.add('headquarters', ['role:hq', 'lifecycle:temporary']);
  const report = w.tick([w.lease('headquarters')]);
  expect(w.row('expected-off')?.health).toBe('standby');
  expect(w.row('headquarters')?.state).toBe('active');
  expect(w.probes).not.toContain('expected-off');
  expect(report.downAging?.map(h => h.host)).not.toContain('expected-off');
  expect(resourceFacts({ ledgerPath: w.ledgerPath, fresh: true }).hosts.find(h => h.host === 'expected-off')).toMatchObject({ registryHealth: 'standby', health: 'reserved' });
}));

test('a current passing probe prevents the stopped-lease reflex from quarantining again', () => {
  const input = calm();
  const hosts = Array.isArray(input.hosts) ? input.hosts : [];
  const host = hosts.find(h => !h.hq && !h.spot)!;
  const withProbe = (reachable: boolean) => worldRows({ ...input, hosts: [{ ...host, reachable, leaseState: 'stopped',
    leaseAt: new Date(input.nowMs).toISOString(), lastSeenAt: new Date(input.nowMs).toISOString() }] }, POLICY);
  expect(withProbe(false).choices.some(c => c.action === 'host-quarantine')).toBe(true);
  expect(withProbe(true).choices.some(c => c.action === 'host-quarantine')).toBe(false);
});
