// LEASE-ACTIVATION-STUCK (12-01 14:58) — the 12-01 live lease file shape, reduced: a duplicated ready-pool id whose second row
// stayed «active», two old requests the requester gave back, and the two fresh requests (hostb · hostc) that never started.
// Expectations are literals (rule 11 — not derived from the code under test).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dueLeases, loadLeases, markRequesterDone, mintLeaseId, requestLease, updateLease, type Lease } from './burst.js';
import { readTriggerDecl } from '../loops/trigger-registry.js';

const NOW = new Date('2026-12-01T05:58:00.000Z');
const base = { ttlMin: 90, budgetUsd: null, reason: 'r', ratePerHourUsd: 0.5 };
const rows: Lease[] = [
  { ...base, id: 'R-hostg-20261126T1032', host: 'hostg', requester: 'res-ready-pool', state: 'stopped', requestedAt: '2026-11-26T10:32:11.952Z', startedAt: '2026-11-26T10:32:11.952Z', endsAt: '2026-11-26T12:02:11.952Z' },
  { ...base, id: 'R-hostg-20261126T1032', host: 'hostg', requester: 'res-ready-pool', state: 'active', requestedAt: '2026-11-26T10:32:13.693Z', startedAt: '2026-11-26T10:32:13.693Z', endsAt: '2026-11-26T12:02:13.693Z', requesterDone: true },
  { ...base, id: 'L-hosta-20261128T1745', host: 'hosta', requester: 'OP', state: 'requested', requestedAt: '2026-11-28T17:45:00.000Z', requesterDone: true },
  { ...base, id: 'L-hostm-20261126T2226', host: 'hostm', requester: 'POOL-HAND-2', state: 'requested', requestedAt: '2026-11-26T22:26:59.876Z', local: true },
  { ...base, id: 'L-hostb-20261201T0536', host: 'hostb', requester: 'OP', state: 'requested', requestedAt: '2026-12-01T05:36:32.191Z' },
  { ...base, id: 'L-hostc-20261201T0536', host: 'hostc', requester: 'OP', state: 'requested', requestedAt: '2026-12-01T05:36:33.359Z' },
];
const world = (): string => { const d = mkdtempSync(join(tmpdir(), 'lease-stuck-')); writeFileSync(join(d, 'leases.json'), JSON.stringify(rows)); return d; };

describe('LEASE-ACTIVATION-STUCK', () => {
  test('the newest request is first in route order · a request given back is not activated · the ghost drain waits behind', () => {
    const due = dueLeases(world(), NOW).map(d => `${d.action}:${d.lease.id}`);
    expect(due).toEqual([
      'activate:L-hostc-20261201T0536',
      'activate:L-hostb-20261201T0536',
      'activate:L-hostm-20261126T2226',
      'drain:R-hostg-20261126T1032',
    ]);
  });

  test('an update on a duplicated id lands on the live row (the stopped twin is untouched)', () => {
    const r = world();
    updateLease(r, 'R-hostg-20261126T1032', { state: 'draining' });
    expect(loadLeases(r).filter(l => l.id === 'R-hostg-20261126T1032').map(l => l.state)).toEqual(['stopped', 'draining']);
  });

  test('stop on a never-started request cancels it at once (no activation, the host is free for a new lease)', () => {
    const r = world();
    const l = markRequesterDone(r, 'hostb', NOW);
    expect(l.state).toBe('stopped');
    expect(readFileSync(join(r, 'receipts.jsonl'), 'utf8')).toContain('"kind":"lease-cancelled"');
    expect(requestLease(r, { host: 'hostb', ttlMin: 60, reason: 'again', requester: 'GUARDIAN' }, NOW).id).toBe('L-hostb-20261201T0558');
  });

  test('a second id in the same minute gets a suffix', () => {
    expect(mintLeaseId(rows, 'R', 'hostg', new Date('2026-11-26T10:32:40.000Z'))).toBe('R-hostg-20261126T1032-2');
    expect(mintLeaseId(rows, 'L', 'hostg', new Date('2026-11-26T10:32:40.000Z'))).toBe('L-hostg-20261126T1032');
  });

  test('the trigger fires on a new key (predicate), and its owner is the guardian', () => {
    const decl = readTriggerDecl('graphs/triggers/res-burst-lease.yaml', join(import.meta.dir, '..', '..'));
    expect(decl.owner).toBe('GUARDIAN');
    expect(decl.condition?.edgeRecheckMin).toBeUndefined();
    expect(decl.condition?.predicate.kind).toBe('any');
  });
});
