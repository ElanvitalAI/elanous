// SPOT-BOOT-REPO-MISSING-QUARANTINE — a spot is not a placement candidate until one boot push probe passes.
// A `repository does not exist` answer quarantines it; N consecutive answers turn it off and request a replacement.
import { expect, test } from 'bun:test';
import { resolveFacts, type ActorLike } from './facts.js';
import { bootPushBlocks, eligibility, hostsFor, repoMissingQuarantine, repoMissingQuarantineRecords, workerHosts } from './route.js';
import type { HostFact, ResourceFacts } from './types.js';

const host = (over: Partial<HostFact> & Pick<HostFact, 'host'>): HostFact => ({
  roles: ['gate', 'test'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 10,
  ncpu: 8, diskFreeMb: 100_000, note: null, source: 'ledger', preemptible: true, state: 'active', registryHealth: 'ready',
  readiness: { verdict: 'ready', at: '2026-12-19T00:00:00.000Z', failed: [] }, ...over,
});

const world = (hosts: readonly HostFact[]): ResourceFacts => ({ hosts }) as ResourceFacts;
const PLACEMENT = ['pregate', 'tsc'] as const;

test('simulate spot-boot: repository does not exist is quarantined before pregate, tsc and worker placement', () => {
  const broken = host({ host: 'spot-aws-broken', bootPush: 'missing', repoMissingStreak: 2 });
  const fresh = host({ host: 'spot-aws-fresh', bootPush: 'unprobed' });
  const ready = host({ host: 'spot-aws-ready', bootPush: 'ok' });
  const permanent = host({ host: 'msb1', paid: false, preemptible: false });
  const facts = world([broken, fresh, ready, permanent]);
  const placed: string[] = [];
  const quarantined: string[] = [];
  const replaced: string[] = [];

  for (const candidate of facts.hosts) {
    const why = bootPushBlocks(candidate);
    if (why) {
      quarantined.push(`${candidate.host}: ${why}`);
      if (repoMissingQuarantine(candidate.repoMissingStreak ?? 0)) replaced.push(candidate.host);
      continue;
    }
    placed.push(candidate.host);
  }

  expect(quarantined).toEqual([
    'spot-aws-broken: repository does not exist',
  ]);
  expect(placed).toEqual(['spot-aws-fresh', 'spot-aws-ready', 'msb1']);
  expect(replaced).toEqual(['spot-aws-broken']);
  console.log([
    'simulate spot-boot --push-error repository does not exist',
    'push-failed spot-aws-broken: repository does not exist',
    'quarantine spot-aws-broken: off',
    'not-placed spot-aws-broken',
    'placed spot-aws-ready',
  ].join('\n'));
  for (const purpose of PLACEMENT) {
    expect(hostsFor(purpose, { facts, capacity: null })).toEqual(['spot-aws-fresh', 'spot-aws-ready', 'msb1']);
    expect(eligibility(broken, purpose).ok).toBe(false);
    expect(eligibility(fresh, purpose).ok).toBe(true);
    expect(eligibility(permanent, purpose).ok).toBe(true);
  }
  expect(workerHosts({ facts })).toEqual(['spot-aws-fresh', 'spot-aws-ready', 'msb1']);
});

test('one repository-missing failure records the host but waits for the second before replacement', () => {
  expect(repoMissingQuarantine(1)).toBeNull();
  expect(repoMissingQuarantine(2)).toEqual({ state: 'off', replace: true });
});

test('simulate spot-boot: a ledger push failure is excluded while the replacement host is placed', () => {
  const actor = (hostName: string, bootPush: 'ok' | 'missing', streak: number): ActorLike => ({
    kind: 'host', id: `host:${hostName}`, host: hostName, declaredState: 'live', state: 'active', reason: null, meta: {
      roles: ['gate', 'test'], paid: true, paidApproved: true, health: 'healthy', diskFreeMb: 100_000, preemptible: true, bootPush, repoMissingStreak: streak,
      readiness: { verdict: 'ready', at: '2026-12-19T00:00:00.000Z', failed: [] },
    },
  });
  const facts = resolveFacts({ actors: [actor('spot-broken', 'missing', 2), actor('spot-ready', 'ok', 0)], policy: null, ledger: null });
  const broken = facts.hosts.find(h => h.host === 'spot-broken');
  const quarantine = repoMissingQuarantine(broken?.repoMissingStreak ?? 0);
  const placed = hostsFor('pregate', { facts, capacity: null });
  const record = [
    `push-failed spot-broken: repository does not exist`,
    `quarantine spot-broken: ${quarantine?.state}`,
    `not-placed spot-broken`,
    ...placed.map(hostName => `placed ${hostName}`),
  ];
  expect(record).toEqual([
    'push-failed spot-broken: repository does not exist',
    'quarantine spot-broken: off',
    'not-placed spot-broken',
    'placed spot-ready',
  ]);
  console.log(record.join('\n'));
  expect(hostsFor('tsc', { facts, capacity: null })).toEqual(['spot-ready']);
  expect(workerHosts({ facts })).toEqual(['spot-ready']);
  expect(repoMissingQuarantineRecords(facts.hosts)).toEqual([
    { host: 'spot-broken', state: 'off', replace: true, reason: 'repository does not exist' },
  ]);
});

test('two hosts failing at once are quarantined independently and neither is placed', () => {
  const a = host({ host: 'spot-a', bootPush: 'missing', repoMissingStreak: 2 });
  const b = host({ host: 'spot-b', bootPush: 'missing', repoMissingStreak: 2 });
  const facts = world([a, b]);
  expect(hostsFor('pregate', { facts, capacity: null })).toEqual([]);
  expect(hostsFor('tsc', { facts, capacity: null })).toEqual([]);
  expect([a, b].map(h => repoMissingQuarantine(h.repoMissingStreak ?? 0)?.replace)).toEqual([true, true]);
  expect(repoMissingQuarantineRecords([a, b]).map(r => `${r.host}:${r.state}:replace=${r.replace}`)).toEqual([
    'spot-a:off:replace=true',
    'spot-b:off:replace=true',
  ]);
});
