// APP-TRAFFIC-CAP-TRANSPORT-FU (0.4.19):
// Verifies transport-level rejection for repeated over-cap 429 offenders:
// - Sliding-window escalation to transport cooldown after repeated over-cap 429 hits.
// - Raw socket destruction outside Request->Response (`enforceOverCapSocketGate`).
// - Cooldown expiration recovery and bounded LRU tracking under high-cardinality floods.

import { describe, expect, test } from 'bun:test';
import {
  enforceOverCapSocketGate,
  OverCapTransportGuard,
  type DestroyableSocketLike,
} from './over-cap-transport-guard.js';

describe('APP-TRAFFIC-CAP-TRANSPORT-FU (0.4.19): transport-level rejection on repeated over-cap 429', () => {
  test('escalates repeated over-cap 429s to transport drop, destroys sockets outside Request->Response, and recovers after cooldown', () => {
    const trackedCap = 100;
    const guard = new OverCapTransportGuard({
      dropThreshold: 3,
      windowMs: 10_000,
      cooldownMs: 30_000,
      maxTrackedKeys: trackedCap,
    });

    const t0 = Date.parse('2026-12-01T12:00:00Z');
    const offenderKey = 'app:demo-user/shop:ip:203.0.113.9';

    // First 2 over-cap 429 hits do not yet trigger transport drop
    expect(guard.recordOverCap429(offenderKey, t0).blocked).toBe(false);
    expect(guard.recordOverCap429(offenderKey, t0 + 1_000).blocked).toBe(false);
    expect(guard.checkTransportDrop(offenderKey, t0 + 1_500).blocked).toBe(false);

    // 3rd over-cap 429 within window activates transport-level rejection
    const third = guard.recordOverCap429(offenderKey, t0 + 2_000);
    expect(third.blocked).toBe(true);
    expect(third.blockedUntilMs).toBe(t0 + 32_000);

    // Incoming raw socket during cooldown is destroyed immediately outside Request->Response
    let destroyCount = 0;
    const fakeSocket: DestroyableSocketLike = {
      get destroyed() {
        return destroyCount > 0;
      },
      destroy() {
        destroyCount++;
      },
    };
    const dropped = enforceOverCapSocketGate(guard, offenderKey, fakeSocket, t0 + 5_000);
    expect(dropped.blocked).toBe(true);
    expect(destroyCount).toBe(1);

    // Unrelated clean client is never affected
    let cleanDestroyed = 0;
    const cleanSocket: DestroyableSocketLike = {
      destroy() {
        cleanDestroyed++;
      },
    };
    expect(enforceOverCapSocketGate(guard, 'app:demo-user/shop:ip:203.0.113.10', cleanSocket, t0 + 5_000).blocked).toBe(
      false,
    );
    expect(cleanDestroyed).toBe(0);

    const midStats = guard.getStats(t0 + 5_000);
    expect(midStats.total429Recorded).toBe(3);
    expect(midStats.totalTransportDrops).toBe(1);
    expect(midStats.activeBlockedKeys).toBe(1);

    // After cooldown expires, traffic is allowed again
    expect(guard.checkTransportDrop(offenderKey, t0 + 32_500).blocked).toBe(false);
    expect(guard.getStats(t0 + 32_500).activeBlockedKeys).toBe(0);
  });

  test('bounds memory with LRU eviction under high-cardinality client floods', () => {
    const lruSize = 3;
    const guard = new OverCapTransportGuard({
      dropThreshold: 1,
      windowMs: 60_000,
      cooldownMs: 60_000,
      maxTrackedKeys: lruSize,
    });
    const t0 = Date.parse('2026-12-01T12:00:00Z');
    guard.recordOverCap429('k1', t0);
    guard.recordOverCap429('k2', t0 + 1);
    guard.recordOverCap429('k3', t0 + 2);
    guard.recordOverCap429('k4', t0 + 3);

    expect(guard.getStats(t0 + 4).trackedKeys).toBe(3);
    expect(guard.checkTransportDrop('k1', t0 + 4).blocked).toBe(false);
    expect(guard.checkTransportDrop('k4', t0 + 4).blocked).toBe(true);
  });
});
