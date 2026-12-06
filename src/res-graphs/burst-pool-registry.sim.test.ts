// BURST-POOL-FROM-REGISTRY sim — 12-06 res-burst-lease failed 8 runs in a row: the ready pool kept starting gcp1 (an office literal
// list) though the GUARDIAN registry no longer held it — each run a paid start, a 5–7 min ssh wait, a stop, an incident.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { burstPoolHosts, READY_MAX_AGE_DAYS } from './burst.js';
import { runNode } from './res-nodes.js';
import { evaluatePredicate, parsePredicate, type ConditionProbes } from '../loops/trigger-conditions.js';

const registry = [
  { host: 'aws3', roles: ['test', 'gate', 'burst'], state: 'active' },
  { host: 'gcp2', roles: ['test', 'gate', 'burst'] },
  { host: 'gcp1', roles: ['burst'], state: 'retired' },        // deleted VM · retired row
  { host: 'minim5', roles: ['gate', 'review', 'hand', 'test'] },
];

describe('the burst pool is the registry, not a list in code', () => {
  test('active rows with role burst only — a retired gcp1 and a non-burst host are out', () => {
    expect(burstPoolHosts(() => registry)).toEqual(['aws3', 'gcp2']);
  });
  test('an unreadable registry gives no burst host (never a guess)', () => {
    expect(burstPoolHosts(() => { throw new Error('ledger unreadable'); })).toEqual([]);
  });
  test('ready-pick never starts a host outside the registry pool · an empty pool starts nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-pool-')); const seat = join(dir, 'seat'); mkdirSync(join(seat, 'RES', 'graph-state', 'runs'), { recursive: true });
    const ctx = { graphId: 'res-burst-lease', runId: 'r1', input: { window: 'w', stage: 'live', vars: { stateRoot: join(dir, 'state'), seatState: seat } } };
    const now = () => new Date('2026-12-06T04:31:00Z');
    const picked = runNode('ready-pick', ctx, { now, burstHosts: () => burstPoolHosts(() => registry) });
    expect(picked.outcome).toBe('picked');
    expect(['aws3', 'gcp2']).toContain(String((picked as { host?: string }).host));
    const none = runNode('ready-pick', { ...ctx, runId: 'r2' }, { now, burstHosts: () => [] });
    expect(none.outcome).toBe('none');
  });
  test('a list the graph names is narrowed to the registry pool — a retired gcp1 named in the YAML is never started', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-pool-')); const seat = join(dir, 'seat'); mkdirSync(join(seat, 'RES', 'graph-state', 'runs'), { recursive: true });
    const ctx = { graphId: 'res-burst-lease', runId: 'r3', input: { window: 'w', stage: 'live', vars: { stateRoot: join(dir, 'state'), seatState: seat } }, nodeInput: { hosts: ['gcp1'] } };
    expect(runNode('ready-pick', ctx, { now: () => new Date('2026-12-06T04:31:00Z'), burstHosts: () => burstPoolHosts(() => registry) }).outcome).toBe('none');
  });
  test('the trigger condition reads the pool at each check — the registry changes, the next check follows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-pool-')); const seat = join(dir, 'seat'); mkdirSync(seat, { recursive: true });
    const pred = parsePredicate({ kind: 'res', check: 'ready-stale', max_age_days: READY_MAX_AGE_DAYS });
    let rows = registry.filter(r => r.host === 'gcp1');                       // only the retired row
    const probes = { now: () => new Date('2026-12-06T04:31:00Z'), burstPool: () => burstPoolHosts(() => rows), watch: async () => null, mtimeMs: () => null,
      readJson: () => undefined, readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
      publishedVersions: async () => [], installedVersion: async () => null } as unknown as ConditionProbes;
    const opts = { expand: (s: string) => s.replaceAll('{seatState}', seat).replaceAll('{stateRoot}', join(dir, 'state')), sinceIso: '2026-12-06T00:00:00Z' };
    expect((await evaluatePredicate(pred, probes, opts)).met).toBe(false);   // empty pool: nothing to make ready
    rows = registry;                                                          // aws3 · gcp2 registered
    const r = await evaluatePredicate(pred, probes, opts);
    expect(r.met).toBe(true); expect(r.evidence).toContain('aws3'); expect(r.evidence).not.toContain('gcp1');
  });
});
