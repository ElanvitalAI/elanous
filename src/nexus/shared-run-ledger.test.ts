import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { claimIncident, withIncidentClaim } from '../supervision/incident-claim.js';
import {
  createSharedLedgerIncidentClaimStore,
  createSharedRunLedgerRoute,
  SqliteSharedRunLedger,
} from './shared-run-ledger.js';

describe('shared-run-ledger API and SQLite backend', () => {
  test('enforces cross-host exclusive claims, monotonic fencing tokens, and stale-host fencing', () => {
    const db = new Database(':memory:');
    const ledger = new SqliteSharedRunLedger(db);
    const t0 = 1_760_000_000_000;

    const first = ledger.acquireClaim({
      resourceKey: 'run:release-cut-42',
      holderHost: 'worker-alpha',
      holderId: 'seat-a',
      leaseMs: 30_000,
      nowMs: t0,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('expected first claim to succeed');
    expect(first.claim.fencingToken).toBe(1);

    // Competing host is refused while lease is active
    const conflict = ledger.acquireClaim({
      resourceKey: 'run:release-cut-42',
      holderHost: 'worker-beta',
      holderId: 'seat-b',
      leaseMs: 30_000,
      nowMs: t0 + 5_000,
    });
    expect(conflict.ok).toBe(false);
    if (conflict.ok) throw new Error('expected conflict');
    expect(conflict.reason).toBe('already-held');
    expect(conflict.current.holderHost).toBe('worker-alpha');

    // After lease expires, second host acquires with fencingToken=2
    const takeover = ledger.acquireClaim({
      resourceKey: 'run:release-cut-42',
      holderHost: 'worker-beta',
      holderId: 'seat-b',
      leaseMs: 30_000,
      nowMs: t0 + 35_000,
    });
    expect(takeover.ok).toBe(true);
    if (!takeover.ok) throw new Error('expected takeover');
    expect(takeover.claim.fencingToken).toBe(2);

    // New holder updates shared run state with fencingToken=2
    const goodWrite = ledger.upsertRunState({
      runId: 'release-cut-42',
      graphId: 'release-loop',
      ownerHost: 'worker-beta',
      status: 'running',
      currentNodeId: 'verify',
      fencingToken: 2,
      nowMs: t0 + 36_000,
    });
    expect(goodWrite.ok).toBe(true);

    // Evicted holder attempting stale write with fencingToken=1 is rejected
    const staleWrite = ledger.upsertRunState({
      runId: 'release-cut-42',
      graphId: 'release-loop',
      ownerHost: 'worker-alpha',
      status: 'failed',
      currentNodeId: 'cut',
      fencingToken: 1,
      nowMs: t0 + 37_000,
    });
    expect(staleWrite.ok).toBe(false);
    if (staleWrite.ok) throw new Error('expected stale rejection');
    expect(staleWrite.reason).toBe('stale-fencing-token');
    expect(ledger.getRunState('release-cut-42')?.ownerHost).toBe('worker-beta');
  });

  test('supports idempotent requests, ordered signals, and HTTP route contract', async () => {
    const db = new Database(':memory:');
    const ledger = new SqliteSharedRunLedger(db);
    const route = createSharedRunLedgerRoute(ledger);

    const req1 = await route(
      new Request('http://local/v1/shared-run-ledger/requests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'idem-job-99',
          kind: 'graph.launch',
          requesterHost: 'worker-alpha',
          payload: { graphId: 'make-code@2' },
        }),
      }),
      new URL('http://local/v1/shared-run-ledger/requests'),
    );
    expect(req1?.status).toBe(201);
    const body1 = (await req1!.json()) as { created: boolean; request: { requestId: string } };
    expect(body1.created).toBe(true);

    const req2 = await route(
      new Request('http://local/v1/shared-run-ledger/requests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'idem-job-99',
          kind: 'graph.launch',
          requesterHost: 'worker-beta',
          payload: { graphId: 'make-code@2' },
        }),
      }),
      new URL('http://local/v1/shared-run-ledger/requests'),
    );
    expect(req2?.status).toBe(200);
    const body2 = (await req2!.json()) as { created: boolean; request: { requestId: string } };
    expect(body2.created).toBe(false);
    expect(body2.request.requestId).toBe(body1.request.requestId);

    const sigRes = await route(
      new Request('http://local/v1/shared-run-ledger/signals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId: 'run-55',
          signalKind: 'approval-granted',
          senderHost: 'worker-alpha',
          payload: { nodeId: 'publish' },
        }),
      }),
      new URL('http://local/v1/shared-run-ledger/signals'),
    );
    expect(sigRes?.status).toBe(201);

    const listRes = await route(
      new Request('http://local/v1/shared-run-ledger/signals?runId=run-55'),
      new URL('http://local/v1/shared-run-ledger/signals?runId=run-55'),
    );
    expect(listRes?.status).toBe(200);
    const listed = (await listRes!.json()) as { signals: Array<{ signalKind: string }> };
    expect(listed.signals.map((s) => s.signalKind)).toEqual(['approval-granted']);
  });

  test('bridges IncidentClaimStore onto the shared ledger for exclusive cross-host supervision', async () => {
    const db = new Database(':memory:');
    const ledger = new SqliteSharedRunLedger(db);
    const store = createSharedLedgerIncidentClaimStore(ledger);
    let clock = 1_760_000_000_000;

    const claim = await claimIncident(store, {
      incidentId: 'inc-host-drain-1',
      ownerLoopRef: 'loop:doctor@1',
      ownerOrder: ['loop:doctor@1', 'loop:guardian@1'],
      now: () => clock,
      leaseMs: 10_000,
    });
    expect(claim.disposition).toBe('claimed');
    if (claim.disposition !== 'claimed') throw new Error('expected claimed');

    // Second owner is denied before lease expires
    const denied = await claimIncident(store, {
      incidentId: 'inc-host-drain-1',
      ownerLoopRef: 'loop:guardian@1',
      ownerOrder: ['loop:doctor@1', 'loop:guardian@1'],
      now: () => clock + 2_000,
      leaseMs: 10_000,
    });
    expect(denied.disposition).toBe('denied');

    const executed = await withIncidentClaim(
      store,
      { incidentId: 'inc-host-drain-1', claimToken: claim.claim.claimToken, now: () => clock + 3_000 },
      () => 'healed',
      (val) => val === 'healed',
    );
    expect(executed).toEqual({ current: true, value: 'healed' });

    // Once completed, even after lease expiry, escalation is denied
    clock += 20_000;
    const afterComplete = await claimIncident(store, {
      incidentId: 'inc-host-drain-1',
      ownerLoopRef: 'loop:guardian@1',
      ownerOrder: ['loop:doctor@1', 'loop:guardian@1'],
      now: () => clock,
      leaseMs: 10_000,
    });
    expect(afterComplete.disposition).toBe('denied');
  });
});
