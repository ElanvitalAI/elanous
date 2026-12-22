import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { foldWorld } from '../../../resource-ledger/world-registry';
import type { WorldActorEvent } from '../../../resource-ledger/world-ledger-events';
import { liveAvailabilityPolicy } from '../../../kit/resource-facts/availability';
import { resolveFacts, resourceFacts } from '../../../kit/resource-facts/facts';
import { decideHostClaim, loadHostClaimsPolicy } from '../../../kit/resource-facts/host-claims';
import { hostsFor } from '../../../kit/resource-facts/route';
import { loadCapacityPolicy } from '../../../kit/resource-facts/capacity';
import type { HostFact } from '../../../kit/resource-facts/types';

const now = new Date('2026-12-20T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const maxAge = liveAvailabilityPolicy().freshness!.maxAgeMin * 60_000;
const h = 'synthetic-spot';
function sample(kind: 'vm' | 'host', host: string, load1: number, factsAt: string, loadAt?: string): WorldActorEvent {
  return { event: 'world-actor', at: factsAt, by: 'loop:guardian/lease',
    actor: { id: kind + ':' + host, kind, mode: 'owner', host, registered: true,
      meta: { health: 'healthy', roles: ['gate'], paidApproved: true, ncpu: 16, memAvailGb: 32,
        load1, factsAt, ...(loadAt ? { loadAt } : {}) } } };
}
function scene(events: WorldActorEvent[], reverse = false) {
  const actors = [...foldWorld(events, now).actors];
  return resolveFacts({ actors: reverse ? actors.reverse() : actors, now, policy: null, ledger: null });
}
function room(row: HostFact) {
  return decideHostClaim({ kind: 'decompose-sub', claims: [], headroom: 1, policy: loadHostClaimsPolicy(),
    nowMs: now.getTime(), reading: { ncpu: row.ncpu, load1: row.load1 ?? null, atMs: row.loadAt ? Date.parse(row.loadAt) : null } });
}

test('guardian lease load wins by measurement time in either actor order, changing room and placement', () => {
  const events = [sample('vm', h, 30, ago(1000)), sample('host', h, 0.5, ago(0)), sample('host', 'other', 4, ago(0))];
  for (const reverse of [false, true]) {
    const facts = scene(events, reverse);
    const row = facts.hosts.find(f => f.host === h)!;
    expect(room(row).room).toBe(15);
    // Isolate measurement ordering from the live local-first cost bonus.
    const capacity = { ...loadCapacityPolicy(), localBonusCores: 0 };
    expect(hostsFor('tsc', { facts, capacity, nowMs: now.getTime() })).toEqual([h, 'other']);
    expect(row).toMatchObject({ load1: 0.5, loadAt: ago(0) });
  }
});

test('newer VM load wins without moving registry factsAt, stale actor is named', () => {
  const events = [sample('host', h, 30, ago(0), ago(maxAge + 1)), sample('vm', h, 0, ago(1))];
  for (const reverse of [false, true]) {
    expect(scene(events, reverse).hosts[0]).toMatchObject({
      load1: 0, loadAt: ago(1), factsAt: ago(0), loadIssues: ['stale-source host:' + h],
    });
  }
});

test('the age boundary is inclusive, then room becomes unknown and placement prefers measured capacity', () => {
  expect(scene([sample('vm', h, 30, ago(maxAge))]).hosts[0]?.load1).toBe(30);
  const stale = sample('vm', h, 0.5, ago(maxAge + 1));
  const row = scene([stale]).hosts[0]!;
  expect(row.load1).toBeNull();
  expect(row.loadIssues).toEqual(['stale-source vm:' + h]);
  expect(room(row)).toMatchObject({ room: null, why: expect.stringContaining('unmeasured') });
  const facts = scene([stale, sample('host', 'other', 4, ago(0))]);
  expect(hostsFor('tsc', { facts, nowMs: now.getTime() })).toEqual(['other', h]);
});

test('cached facts expire with the load even inside the normal cache TTL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'load-age-'));
  try {
    const paths = { policyFile: join(dir, 'policy.json'), ledgerPath: join(dir, 'events.jsonl') };
    writeFileSync(paths.ledgerPath, JSON.stringify(sample('host', h, 1, ago(maxAge))) + '\n');
    const read = (time: Date) => resourceFacts({ ...paths, now: time }).hosts.find(f => f.host === h);
    expect(read(now)?.load1).toBe(1);
    expect(read(new Date(now.getTime() + 1))?.loadIssues).toEqual(['stale-source host:' + h]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
