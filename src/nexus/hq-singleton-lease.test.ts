import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadHqSingletonPolicy, NexusHqSingletonStore } from './hq-singleton-lease.js';

const REPO = resolve(import.meta.dir, '../..');
const POLICY_YAML = join(REPO, 'graphs/policies/els-hq-global-singleton.yaml');

describe('ELS-HQ-GLOBAL-SINGLETON-NEXUS — authoritative global HQ coordinator lease/CAS across remote & grid hosts', () => {
  test('enforces single HQ coordinator across remote/grid hosts, strict CAS renewal, fencing token, and expiry takeover', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-hq-singleton-'));
    try {
      const statePath = join(dir, 'hq-singleton.json');
      const policy = loadHqSingletonPolicy(POLICY_YAML);
      const store = new NexusHqSingletonStore(policy, { statePath });
      const t0 = 1733011200000;

      // Host A on grid-primary acquires global HQ singleton lease.
      const first = store.acquire({
        coordinatorId: 'coord-hq-a',
        hostId: 'node-alpha',
        gridId: 'grid-primary',
        nowMs: t0,
      });
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error('expected first acquire ok');
      expect(first.lease.fencingToken).toBe(1);
      expect(first.lease.version).toBe(1);

      // Concurrent remote host B on grid-remote is REFUSED while lease is live.
      const rival = store.acquire({
        coordinatorId: 'coord-hq-b',
        hostId: 'node-beta',
        gridId: 'grid-remote',
        nowMs: t0 + 10_000,
      });
      expect(rival.ok).toBe(false);
      if (rival.ok) throw new Error('expected rival refusal');
      expect(rival.reason).toBe('hq_singleton_held');
      expect(rival.holder?.coordinatorId).toBe('coord-hq-a');

      // Reload from disk into a fresh store instance -> authoritative state persists.
      const reloaded = new NexusHqSingletonStore(policy, { statePath });
      expect(reloaded.currentLease(t0 + 15_000)?.leaseId).toBe(first.lease.leaseId);

      // Strict CAS renewal succeeds with matching version and rejects stale version.
      const renewed = reloaded.renew({
        leaseId: first.lease.leaseId,
        fencingToken: first.lease.fencingToken,
        expectedVersion: first.lease.version,
        nowMs: t0 + 20_000,
      });
      expect(renewed.ok).toBe(true);
      if (!renewed.ok || !renewed.lease) throw new Error('expected renew ok');
      expect(renewed.lease.version).toBe(2);

      const staleCas = reloaded.renew({
        leaseId: first.lease.leaseId,
        fencingToken: first.lease.fencingToken,
        expectedVersion: 1,
        nowMs: t0 + 25_000,
      });
      expect(staleCas).toEqual({ ok: false, reason: 'cas_mismatch' });

      // After lease expiry, remote host B takes over with strictly higher fencingToken (2 > 1).
      const afterExpiry = renewed.lease.expiresAtMs + 1;
      const takeover = reloaded.acquire({
        coordinatorId: 'coord-hq-b',
        hostId: 'node-beta',
        gridId: 'grid-remote',
        nowMs: afterExpiry,
      });
      expect(takeover.ok).toBe(true);
      if (!takeover.ok) throw new Error('expected takeover ok');
      expect(takeover.takeover).toBe(true);
      expect(takeover.lease.fencingToken).toBe(2);

      // Old host A's fencing token is fenced out and cannot release or write.
      expect(reloaded.verifyFencingToken(1, afterExpiry + 100).valid).toBe(false);
      expect(reloaded.verifyFencingToken(2, afterExpiry + 100).valid).toBe(true);
      expect(
        reloaded.release({
          leaseId: first.lease.leaseId,
          fencingToken: 1,
          expectedVersion: 2,
          nowMs: afterExpiry + 200,
        }),
      ).toEqual({ ok: false, reason: 'fenced' });

      expect(reloaded.ledger().map((e) => e.action)).toEqual([
        'acquired',
        'refused',
        'renewed',
        'expired_takeover',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
