// RESOURCE-FACTS sim — «a host goes unhealthy in the registry → every caller stops picking it without code change».
// A temp lease ledger + policy file; each seed writes one guardian/OP line (or policy edit) and asks every caller again
// after the cache TTL. Callers = CALLERS below (the kit's own faces; migrated call sites join this list).
// Seeds: ① guardian marks msb1 unhealthy → gone everywhere; marked healthy again → back · ② an owner declares minim5 off
// in the world registry → gone · ③ OP reserves a capacity host in the policy file → gone until the policy clears it (a ledger «healthy» does not lift it)
// · ④ a paid VM approved in the ledger becomes a gate host, revoked → gone.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordWorldEvents } from '../../resource-ledger/resource-ledger.js';
import { retryHosts } from '../../cli/land-graph-cli.js';
import { defaultRetryHosts, tscHostsFor } from '../../land-graph/red-receipt.js';
import type { HostProbe } from '../../guardian-agent/hosts.js';
import { FACTS_TTL_MS, resetResourceFactsCache, resolveFacts, resourceFacts } from './facts.js';
import { factGet } from './get.js';
import { filterRoutable, hostsFor, pickHost, type RoutePurpose } from './route.js';

let dir = ''; let ledger = ''; let policy = ''; let clock = 0;
const T0 = Date.parse('2026-11-27T02:00:00.000Z');
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'resource-facts-sim-')); ledger = join(dir, 'events.jsonl'); policy = join(dir, 'policy.json');
  clock = T0; resetResourceFactsCache();
  // Routing requires measured registry health; defaults alone are deliberately unmeasured.
  recordWorldEvents(['msb1', 'minim5', 'minih'].map(host => line(host, 'loop:guardian', { meta: { health: 'healthy' } })), ledger);
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); resetResourceFactsCache(); });

/** Advance past the cache TTL so the next read sees the new line. */
const tick = () => { clock += FACTS_TTL_MS + 1_000; };
const facts = () => resourceFacts({ policyFile: policy, ledgerPath: ledger, now: new Date(clock) });
// msb1 is the least loaded so it wins whenever it is eligible — the hardest case for «stops picking it».
const LOAD: Record<string, number> = { 'msb1': 0.5, minim5: 3, 'cap-host': 4, 'minih': 5, gcp2: 0.1 }; // Source: R-TST36 synthetic per-host load fixture
const probe = (h: string): HostProbe => ({ host: h, reachable: true, load1: LOAD[h] ?? 6, ncpu: 10, diskFreeMb: 30000 });

const CALLERS: Record<string, (p: RoutePurpose) => readonly string[]> = {
  'pickHost': (p) => { const r = pickHost(p, { facts: facts(), probe, leaseFull: new Set() }); return r.host ? [r.host] : []; },
  'hostsFor': (p) => hostsFor(p, { facts: facts(), probe }),
  'eln world facts get hosts.<purpose>': (p) => factGet(facts(), `hosts.${p}`, probe) as string[],
};
const HEAVY: RoutePurpose[] = ['pregate', 'full-gate', 'tsc', 'test-run'];

function everyCallerSees(host: string): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [name, call] of Object.entries(CALLERS)) for (const p of HEAVY) out[`${name}:${p}`] = call(p).includes(host);
  return out;
}
const all = (o: Record<string, boolean>, v: boolean) => Object.values(o).every(x => x === v);

const line = (host: string, by: string, extra: Record<string, unknown>) => ({
  event: 'world-actor' as const, at: new Date(clock).toISOString(), by,
  actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host, owner: 'RES', ...extra },
});

test('seed ① guardian marks msb1 unhealthy → every caller drops it; healthy again → every caller picks it', () => {
  expect(CALLERS.pickHost!('pregate')).toEqual(['msb1']);
  expect(all(everyCallerSees('msb1'), true)).toBe(true);

  recordWorldEvents([line('msb1', 'loop:guardian', { meta: { health: 'unhealthy', healthNote: 'load 135/32 · ssh flaps' } })], ledger);
  tick();
  expect(everyCallerSees('msb1')).toEqual(Object.fromEntries(Object.keys(everyCallerSees('msb1')).map(k => [k, false])));
  expect(CALLERS.pickHost!('pregate')).toEqual(['minim5']);
  expect(pickHost('tsc', { facts: facts(), probe, leaseFull: new Set() }).skipped).toContainEqual({ host: 'msb1', why: 'registry health down' });

  recordWorldEvents([line('msb1', 'loop:guardian', { meta: { health: 'healthy' } })], ledger);
  tick();
  expect(all(everyCallerSees('msb1'), true)).toBe(true);
});

test('seed ② an owner declares minim5 off in the world registry → every caller drops it', () => {
  expect(all(everyCallerSees('minim5'), false)).toBe(false);
  recordWorldEvents([line('minim5', 'RES', { declaredState: 'off' })], ledger);
  tick();
  expect(Object.entries(everyCallerSees('minim5')).filter(([, v]) => v)).toEqual([]);
});

test('seed ③ OP reserves a capacity host in the policy file → dropped; a guardian «healthy» line does not lift the reservation; clearing the policy does', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { 'cap-host': { roles: ['test', 'gate', 'review', 'hand'], health: 'reserved', note: 'demo rehearsal' } } }));
  tick();
  expect(Object.entries(everyCallerSees('cap-host')).filter(([, v]) => v)).toEqual([]);
  recordWorldEvents([line('cap-host', 'loop:guardian', { meta: { health: 'healthy', roles: ['test', 'gate', 'review', 'hand'] } })], ledger);
  tick();
  expect(CALLERS.hostsFor!('pregate')).not.toContain('cap-host');
  writeFileSync(policy, JSON.stringify({}));
  tick();
  expect(CALLERS.hostsFor!('pregate')).toContain('cap-host');
});

test('seed ④ a paid VM approved in the ledger becomes a gate host; approval revoked → gone', () => {
  expect(CALLERS.hostsFor!('pregate')).not.toContain('gcp2');
  recordWorldEvents([line('gcp2', 'OP', { meta: { registryHealth: 'ready', roles: ['test', 'gate', 'burst'], paid: true, paidApproved: true } })], ledger);
  tick();
  expect(CALLERS.pickHost!('pregate')).toEqual(['msb1']); // local before paid even when the VM is idler
  expect(CALLERS.hostsFor!('pregate')).toContain('gcp2');
  recordWorldEvents([line('gcp2', 'OP', { meta: { paidApproved: false } })], ledger);
  tick();
  expect(all(everyCallerSees('gcp2'), false)).toBe(true);
});

test('seed ⑤ configured retry hosts exclude retired and removed registry rows, including user@HOST', () => {
  recordWorldEvents([
    line('retired-box', 'GUARDIAN', { meta: { health: 'healthy', registryState: 'retired', roles: ['test', 'gate'] } }),
    line('removed-box', 'GUARDIAN', { meta: { health: 'healthy', registryState: 'removed', roles: ['test', 'gate'] } }),
  ], ledger);
  const retryHosts = ['msb1', 'retired-box', 'worker@RETIRED-BOX', 'removed-box', 'worker@REMOVED-BOX', 'external'];
  writeFileSync(policy, JSON.stringify({ retryHosts }));
  const f = facts();
  expect(f.hosts.map(h => h.host)).not.toContain('retired-box');
  expect(f.hosts.map(h => h.host)).not.toContain('removed-box');
  expect(f.retiredHosts?.map(h => [h.host, h.state])).toEqual([
    ['removed-box', 'removed'], ['retired-box', 'retired'],
  ]);
  expect(defaultRetryHosts(f)).toEqual(['msb1']);
  expect(f).toMatchObject({ registryRead: true });
  for (const purpose of HEAVY) {
    expect(filterRoutable(f.retryHosts, purpose, f, probe)).toEqual(['msb1', 'external']);
  }
});

const retryPolicy = {
  hosts: { msb1: { registryHealth: 'ready' } },
  retryHosts: ['msb1', 'retired-box', 'worker@RETIRED-BOX'],
} as const;

test('seed ⑥ an unreadable ledger fails closed for all configured retry hosts', () => {
  writeFileSync(policy, JSON.stringify(retryPolicy));
  // A directory in place of the ledger deterministically exercises the real read failure (EISDIR).
  const f = resourceFacts({ policyFile: policy, ledgerPath: dir, now: new Date(clock) });
  expect(f.warnings.some(w => w.startsWith('world ledger unreadable'))).toBe(true);
  expect(f.retiredHosts).toEqual([]);
  expect(defaultRetryHosts(f)).toEqual([]);
  for (const purpose of HEAVY) {
    expect(filterRoutable(f.retryHosts, purpose, f, probe)).toEqual([]);
  }
  expect(f).toMatchObject({ registryRead: false });
  const retries = retryHosts({ retryHosts: f.retryHosts }, f.retryHosts[0], f);
  expect(retries).toEqual([]);
  expect(tscHostsFor(0, retries)).toBe('');
});

test('seed ⑧ a synthetic ledger read failure fails closed without relying on warning text', () => {
  const f = resolveFacts({ actors: null, policy: retryPolicy });
  expect(f.registryRead).toBe(false);
  expect(f.retiredHosts).toEqual([]);
  expect(f.warnings.some(w => w.startsWith('world ledger'))).toBe(false);
  expect(defaultRetryHosts(f)).toEqual([]);
  for (const purpose of HEAVY) {
    expect(filterRoutable(f.retryHosts, purpose, f, probe)).toEqual([]);
  }
});

test('seed ⑦ a facts snapshot without retirement information fails closed for all hosts', () => {
  const ready = resolveFacts({ actors: [], policy: retryPolicy });
  expect(defaultRetryHosts(ready)).toEqual([]); // Policy alone cannot admit a host.
  const f = { ...ready, retiredHosts: undefined };
  expect(defaultRetryHosts(f)).toEqual([]);
  for (const purpose of HEAVY) {
    expect(filterRoutable(f.retryHosts, purpose, f, probe)).toEqual([]);
  }
});
