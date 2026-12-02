// MANAGED-DEMO-POD-DAILY (0.4.12):
// Verifies daily 16GB managed demo Pod warm-pool claim, pilot seat cap, Chromium+Playwright & BYO device-code flags,
// isolated per-user OOM escalation to 24GB, server-side Firecrawl call-cap slot, TTL auto-reclaim, and usage ledger.

import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { ManagedDemoPodManager } from './managed-demo-pod.js';

describe('MANAGED-DEMO-POD-DAILY (0.4.12): daily 16GB warm pool, OOM 24GB upgrade, Firecrawl slot & TTL reclaim', () => {
  test('enforces pilot capacity, isolates per-user 24GB OOM upgrade, caps shared Firecrawl slot, and reclaims on TTL', () => {
    const db = new Database(':memory:');
    try {
      const pilotSeats = 2;
      const crawlCalls = 2;
      const mgr = new ManagedDemoPodManager(db, {
        baseMemoryGb: 16,
        oomEscalatedMemoryGb: 24,
        dailyTtlMs: 86_400_000,
        pilotSeatCap: pilotSeats,
        firecrawlCallCapPerDay: crawlCalls,
        entryBaseUrl: 'https://demo.elanous.app',
      });

      const t0 = Date.parse('2026-12-01T09:00:00Z');
      const u1 = mgr.claimDemoPod('pilot-1', t0);
      const u2 = mgr.claimDemoPod('pilot-2', t0 + 1_000);
      const u3 = mgr.claimDemoPod('pilot-3', t0 + 2_000);

      expect(u1.ok).toBe(true);
      expect(u2.ok).toBe(true);
      expect(u3).toEqual({ ok: false, reason: 'pilot-capacity-full' });

      if (!u1.ok || !u2.ok) throw new Error('expected ok');
      expect(u1.lease.memoryGb).toBe(16);
      expect(u1.lease.browserRuntime).toBe('chromium-playwright');
      expect(u1.lease.authMode).toBe('codex-device-code-byo');
      expect(u1.lease.entryUrl).toContain('https://demo.elanous.app/demo-pod/pod-');

      // OOM upgrades ONLY pilot-1 to 24GB; pilot-2 stays 16GB
      const upgraded = mgr.escalatePodOnOom('pilot-1', t0 + 10_000);
      expect(upgraded?.memoryGb).toBe(24);
      expect(mgr.getActiveLease('pilot-2', t0 + 10_000)?.memoryGb).toBe(16);

      // Shared Firecrawl server slot enforces per-user daily call cap
      expect(mgr.consumeSharedFirecrawlSlot('pilot-1', t0 + 20_000)).toEqual({ ok: true, callsUsed: 1, callsRemaining: 1 });
      expect(mgr.consumeSharedFirecrawlSlot('pilot-1', t0 + 21_000)).toEqual({ ok: true, callsUsed: 2, callsRemaining: 0 });
      expect(mgr.consumeSharedFirecrawlSlot('pilot-1', t0 + 22_000)).toEqual({ ok: false, reason: 'call-cap-exceeded' });

      // After 24h TTL, Pods auto-reclaim and seat opens for pilot-3
      const reclaimed = mgr.reapExpiredPods(t0 + 86_405_000);
      expect(reclaimed).toHaveLength(2);
      expect(mgr.getActiveLease('pilot-1', t0 + 86_405_000)).toBeNull();

      const u3After = mgr.claimDemoPod('pilot-3', t0 + 86_406_000);
      expect(u3After.ok).toBe(true);

      const ledger = mgr.readUsageLedger('pilot-1');
      expect(ledger.map((r) => r.eventKind)).toEqual([
        'claimed',
        'oom_escalated_24gb',
        'firecrawl_slot_used',
        'firecrawl_slot_used',
        'firecrawl_cap_denied',
        'reclaimed',
      ]);
    } finally {
      db.close();
    }
  });
});
