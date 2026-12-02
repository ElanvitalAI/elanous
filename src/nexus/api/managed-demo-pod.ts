// MANAGED-DEMO-POD-DAILY (0.4.12):
// Daily managed demo Pod orchestrator (16GB warm pool, TTL auto-reclaim, separate entry link,
// BYO device-code login, Chromium+Playwright runtime, server-side Firecrawl slot with call cap,
// per-user OOM escalation to 24GB, and SQLite usage/cost ledger).

import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';

export interface ManagedDemoPodConfig {
  readonly baseMemoryGb: number;
  readonly oomEscalatedMemoryGb: number;
  readonly dailyTtlMs: number;
  readonly pilotSeatCap: number;
  readonly firecrawlCallCapPerDay: number;
  readonly entryBaseUrl: string;
}

export interface DemoPodLease {
  readonly leaseId: string;
  readonly userId: string;
  readonly memoryGb: number;
  readonly browserRuntime: 'chromium-playwright';
  readonly authMode: 'codex-device-code-byo';
  readonly entryUrl: string;
  readonly firecrawlCallsUsed: number;
  readonly firecrawlCallCap: number;
  readonly status: 'active' | 'reclaimed';
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

export interface DemoPodUsageLedgerRow {
  readonly seq: number;
  readonly leaseId: string;
  readonly userId: string;
  readonly eventKind: 'claimed' | 'oom_escalated_24gb' | 'firecrawl_slot_used' | 'firecrawl_cap_denied' | 'reclaimed';
  readonly memoryGb: number;
  readonly units: number;
  readonly atMs: number;
}

export type ClaimDemoPodResult =
  | { readonly ok: true; readonly lease: DemoPodLease; readonly reused: boolean }
  | { readonly ok: false; readonly reason: 'pilot-capacity-full' };

export type FirecrawlSlotResult =
  | { readonly ok: true; readonly callsUsed: number; readonly callsRemaining: number }
  | { readonly ok: false; readonly reason: 'no-active-lease' | 'lease-expired' | 'call-cap-exceeded' };

interface DemoPodLeaseRow {
  lease_id: string;
  user_id: string;
  memory_gb: number;
  entry_url: string;
  firecrawl_calls_used: number;
  status: 'active' | 'reclaimed';
  created_at_ms: number;
  expires_at_ms: number;
}

export class ManagedDemoPodManager {
  readonly #db: Database;
  readonly #cfg: ManagedDemoPodConfig;

  constructor(db: Database, config: ManagedDemoPodConfig) {
    this.#db = db;
    this.#cfg = config;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS demo_pod_leases (
        lease_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        memory_gb INTEGER NOT NULL,
        entry_url TEXT NOT NULL,
        firecrawl_calls_used INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS demo_pod_usage_ledger (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        lease_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        event_kind TEXT NOT NULL,
        memory_gb INTEGER NOT NULL,
        units INTEGER NOT NULL,
        at_ms INTEGER NOT NULL
      );
    `);
  }

  #recordLedger(row: Omit<DemoPodUsageLedgerRow, 'seq'>): void {
    this.#db
      .prepare(
        `INSERT INTO demo_pod_usage_ledger (lease_id, user_id, event_kind, memory_gb, units, at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(row.leaseId, row.userId, row.eventKind, row.memoryGb, row.units, row.atMs);
  }

  #rowToLease(row: DemoPodLeaseRow): DemoPodLease {
    return {
      leaseId: row.lease_id,
      userId: row.user_id,
      memoryGb: row.memory_gb,
      browserRuntime: 'chromium-playwright',
      authMode: 'codex-device-code-byo',
      entryUrl: row.entry_url,
      firecrawlCallsUsed: row.firecrawl_calls_used,
      firecrawlCallCap: this.#cfg.firecrawlCallCapPerDay,
      status: row.status,
      createdAtMs: row.created_at_ms,
      expiresAtMs: row.expires_at_ms,
    };
  }

  reapExpiredPods(nowMs: number): readonly string[] {
    const expired = this.#db
      .prepare("SELECT lease_id, user_id, memory_gb, created_at_ms, expires_at_ms FROM demo_pod_leases WHERE status = 'active' AND expires_at_ms <= ?")
      .all(nowMs) as Array<{
      lease_id: string;
      user_id: string;
      memory_gb: number;
      created_at_ms: number;
      expires_at_ms: number;
    }>;

    const reclaimedIds: string[] = [];
    for (const row of expired) {
      this.#db.prepare("UPDATE demo_pod_leases SET status = 'reclaimed' WHERE lease_id = ?").run(row.lease_id);
      const durationMinutes = Math.max(1, Math.ceil((Math.min(nowMs, row.expires_at_ms) - row.created_at_ms) / 60_000));
      this.#recordLedger({
        leaseId: row.lease_id,
        userId: row.user_id,
        eventKind: 'reclaimed',
        memoryGb: row.memory_gb,
        units: durationMinutes,
        atMs: nowMs,
      });
      reclaimedIds.push(row.lease_id);
    }
    return reclaimedIds;
  }

  getActiveLease(userId: string, nowMs: number): DemoPodLease | null {
    this.reapExpiredPods(nowMs);
    const row = this.#db
      .prepare("SELECT * FROM demo_pod_leases WHERE user_id = ? AND status = 'active'")
      .get(userId) as DemoPodLeaseRow | null;
    return row ? this.#rowToLease(row) : null;
  }

  claimDemoPod(userId: string, nowMs: number): ClaimDemoPodResult {
    this.reapExpiredPods(nowMs);
    const existing = this.getActiveLease(userId, nowMs);
    if (existing) {
      return { ok: true, lease: existing, reused: true };
    }

    const activeCount = (
      this.#db.prepare("SELECT COUNT(*) AS c FROM demo_pod_leases WHERE status = 'active'").get() as { c: number }
    ).c;
    if (activeCount >= this.#cfg.pilotSeatCap) {
      return { ok: false, reason: 'pilot-capacity-full' };
    }

    const leaseId = `pod-${randomUUID().slice(0, 12)}`;
    const base = this.#cfg.entryBaseUrl.replace(/\/+$/, '');
    const entryUrl = `${base}/demo-pod/${leaseId}`;
    const expiresAtMs = nowMs + this.#cfg.dailyTtlMs;

    this.#db
      .prepare(
        `INSERT INTO demo_pod_leases
         (lease_id, user_id, memory_gb, entry_url, firecrawl_calls_used, status, created_at_ms, expires_at_ms)
         VALUES (?, ?, ?, ?, 0, 'active', ?, ?)`,
      )
      .run(leaseId, userId, this.#cfg.baseMemoryGb, entryUrl, nowMs, expiresAtMs);

    this.#recordLedger({
      leaseId,
      userId,
      eventKind: 'claimed',
      memoryGb: this.#cfg.baseMemoryGb,
      units: 1,
      atMs: nowMs,
    });

    return { ok: true, lease: this.getActiveLease(userId, nowMs)!, reused: false };
  }

  /** Escalates ONLY the affected user's Pod to 24GB on OOM without impacting peer Pods. */
  escalatePodOnOom(userId: string, nowMs: number): DemoPodLease | null {
    const active = this.getActiveLease(userId, nowMs);
    if (!active) return null;
    if (active.memoryGb < this.#cfg.oomEscalatedMemoryGb) {
      this.#db
        .prepare('UPDATE demo_pod_leases SET memory_gb = ? WHERE lease_id = ?')
        .run(this.#cfg.oomEscalatedMemoryGb, active.leaseId);
      this.#recordLedger({
        leaseId: active.leaseId,
        userId,
        eventKind: 'oom_escalated_24gb',
        memoryGb: this.#cfg.oomEscalatedMemoryGb,
        units: 1,
        atMs: nowMs,
      });
    }
    return this.getActiveLease(userId, nowMs);
  }

  /** Server-side shared Firecrawl slot gate enforcing per-user daily call cap (key never leaves server). */
  consumeSharedFirecrawlSlot(userId: string, nowMs: number): FirecrawlSlotResult {
    const active = this.getActiveLease(userId, nowMs);
    if (!active) return { ok: false, reason: 'no-active-lease' };
    if (nowMs >= active.expiresAtMs) return { ok: false, reason: 'lease-expired' };

    if (active.firecrawlCallsUsed >= this.#cfg.firecrawlCallCapPerDay) {
      this.#recordLedger({
        leaseId: active.leaseId,
        userId,
        eventKind: 'firecrawl_cap_denied',
        memoryGb: active.memoryGb,
        units: 0,
        atMs: nowMs,
      });
      return { ok: false, reason: 'call-cap-exceeded' };
    }

    const nextUsed = active.firecrawlCallsUsed + 1;
    this.#db
      .prepare('UPDATE demo_pod_leases SET firecrawl_calls_used = ? WHERE lease_id = ?')
      .run(nextUsed, active.leaseId);
    this.#recordLedger({
      leaseId: active.leaseId,
      userId,
      eventKind: 'firecrawl_slot_used',
      memoryGb: active.memoryGb,
      units: 1,
      atMs: nowMs,
    });
    return {
      ok: true,
      callsUsed: nextUsed,
      callsRemaining: this.#cfg.firecrawlCallCapPerDay - nextUsed,
    };
  }

  readUsageLedger(userId?: string): DemoPodUsageLedgerRow[] {
    const rows = (
      userId
        ? this.#db.prepare('SELECT * FROM demo_pod_usage_ledger WHERE user_id = ? ORDER BY seq ASC').all(userId)
        : this.#db.prepare('SELECT * FROM demo_pod_usage_ledger ORDER BY seq ASC').all()
    ) as Array<{
      seq: number;
      lease_id: string;
      user_id: string;
      event_kind: DemoPodUsageLedgerRow['eventKind'];
      memory_gb: number;
      units: number;
      at_ms: number;
    }>;
    return rows.map((r) => ({
      seq: r.seq,
      leaseId: r.lease_id,
      userId: r.user_id,
      eventKind: r.event_kind,
      memoryGb: r.memory_gb,
      units: r.units,
      atMs: r.at_ms,
    }));
  }
}
