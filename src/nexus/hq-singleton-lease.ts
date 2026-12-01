import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface HqSingletonLeasePolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly defaultTtlMs: number;
  readonly minTtlMs: number;
  readonly maxTtlMs: number;
  readonly allowTakeoverAfterExpiry: boolean;
  readonly requireStrictCas: boolean;
}

export interface HqCoordinatorLease {
  readonly leaseId: string;
  readonly coordinatorId: string;
  readonly hostId: string;
  readonly gridId: string;
  readonly fencingToken: number;
  readonly version: number;
  readonly acquiredAtMs: number;
  readonly expiresAtMs: number;
}

export interface HqLeaseLedgerEntry {
  readonly seq: number;
  readonly timestampMs: number;
  readonly action: 'acquired' | 'renewed' | 'refused' | 'expired_takeover' | 'released';
  readonly coordinatorId: string;
  readonly hostId: string;
  readonly gridId: string;
  readonly fencingToken: number;
  readonly version: number;
  readonly reason?: string;
}

export type HqLeaseAcquireResult =
  | { readonly ok: true; readonly lease: HqCoordinatorLease; readonly takeover: boolean }
  | { readonly ok: false; readonly reason: 'hq_singleton_held' | 'invalid_ttl'; readonly holder?: HqCoordinatorLease };

export type HqLeaseCasResult =
  | { readonly ok: true; readonly lease: HqCoordinatorLease | null }
  | { readonly ok: false; readonly reason: 'no_active_lease' | 'cas_mismatch' | 'fenced' | 'expired' | 'invalid_ttl' };

interface PersistedSingletonState {
  readonly schema: 1;
  readonly fencingCounter: number;
  readonly versionCounter: number;
  readonly active: HqCoordinatorLease | null;
  readonly ledger: readonly HqLeaseLedgerEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`hq singleton policy field ${field} must be a non-empty string`);
  }
  return value.trim();
}

function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`hq singleton policy field ${field} must be a finite number`);
  }
  return value;
}

/** Load and validate the declarative Nexus HQ global singleton lease/CAS policy YAML. */
export function loadHqSingletonPolicy(yamlPath: string): HqSingletonLeasePolicy {
  const parsed = parseYaml(readFileSync(yamlPath, 'utf8'));
  if (!isRecord(parsed) || !isRecord(parsed.lease)) {
    throw new Error('hq singleton policy YAML must contain a lease mapping');
  }
  const lease = parsed.lease;
  return {
    schema: asFiniteNumber(parsed.schema, 'schema'),
    policyId: asNonEmptyString(parsed.policy_id, 'policy_id'),
    defaultTtlMs: asFiniteNumber(lease.default_ttl_ms, 'lease.default_ttl_ms'),
    minTtlMs: asFiniteNumber(lease.min_ttl_ms, 'lease.min_ttl_ms'),
    maxTtlMs: asFiniteNumber(lease.max_ttl_ms, 'lease.max_ttl_ms'),
    allowTakeoverAfterExpiry: lease.allow_takeover_after_expiry === true,
    requireStrictCas: lease.require_strict_cas === true,
  };
}

/**
 * Authoritative Nexus global singleton lease & CAS store for the single HQ coordinator across
 * local, remote, and grid hosts (ELS-HQ-GLOBAL-SINGLETON-NEXUS).
 */
export class NexusHqSingletonStore {
  private readonly policy: HqSingletonLeasePolicy;
  private readonly statePath?: string;
  private fencingCounter = 0;
  private versionCounter = 0;
  private active: HqCoordinatorLease | null = null;
  private ledgerEntries: HqLeaseLedgerEntry[] = [];

  constructor(policy: HqSingletonLeasePolicy, opts: { readonly statePath?: string } = {}) {
    this.policy = policy;
    if (opts.statePath) {
      this.statePath = opts.statePath;
      this.loadFromDisk();
    }
  }

  /** Return the currently active (unexpired) HQ coordinator lease, or null if vacant/expired. */
  currentLease(nowMs: number): HqCoordinatorLease | null {
    if (!this.active) return null;
    return nowMs < this.active.expiresAtMs ? this.active : null;
  }

  ledger(): readonly HqLeaseLedgerEntry[] {
    return [...this.ledgerEntries];
  }

  /** Atomically acquire global HQ coordinator singleton via CAS & monotonic fencing token. */
  acquire(req: {
    readonly coordinatorId: string;
    readonly hostId: string;
    readonly gridId: string;
    readonly ttlMs?: number;
    readonly nowMs: number;
  }): HqLeaseAcquireResult {
    const ttlMs = req.ttlMs ?? this.policy.defaultTtlMs;
    if (!Number.isFinite(ttlMs) || ttlMs < this.policy.minTtlMs || ttlMs > this.policy.maxTtlMs) {
      return { ok: false, reason: 'invalid_ttl' };
    }

    const existing = this.active;
    const existingLive = existing !== null && req.nowMs < existing.expiresAtMs;
    if (existingLive) {
      if (existing.coordinatorId === req.coordinatorId && existing.hostId === req.hostId && existing.gridId === req.gridId) {
        return { ok: true, lease: existing, takeover: false };
      }
      this.appendLedger({
        timestampMs: req.nowMs,
        action: 'refused',
        coordinatorId: req.coordinatorId,
        hostId: req.hostId,
        gridId: req.gridId,
        fencingToken: existing.fencingToken,
        version: existing.version,
        reason: `held_by:${existing.coordinatorId}@${existing.hostId}`,
      });
      this.persistToDisk();
      return { ok: false, reason: 'hq_singleton_held', holder: existing };
    }

    const takeover = existing !== null && req.nowMs >= existing.expiresAtMs;
    if (takeover && !this.policy.allowTakeoverAfterExpiry) {
      return { ok: false, reason: 'hq_singleton_held', holder: existing };
    }

    this.fencingCounter += 1;
    this.versionCounter += 1;
    const lease: HqCoordinatorLease = {
      leaseId: `hq-lease-${this.fencingCounter}-${this.versionCounter}`,
      coordinatorId: req.coordinatorId,
      hostId: req.hostId,
      gridId: req.gridId,
      fencingToken: this.fencingCounter,
      version: this.versionCounter,
      acquiredAtMs: req.nowMs,
      expiresAtMs: req.nowMs + ttlMs,
    };
    this.active = lease;
    this.appendLedger({
      timestampMs: req.nowMs,
      action: takeover ? 'expired_takeover' : 'acquired',
      coordinatorId: lease.coordinatorId,
      hostId: lease.hostId,
      gridId: lease.gridId,
      fencingToken: lease.fencingToken,
      version: lease.version,
    });
    this.persistToDisk();
    return { ok: true, lease, takeover };
  }

  /** Renew the active HQ coordinator lease strictly via CAS (expectedVersion + fencingToken). */
  renew(req: {
    readonly leaseId: string;
    readonly fencingToken: number;
    readonly expectedVersion: number;
    readonly ttlMs?: number;
    readonly nowMs: number;
  }): HqLeaseCasResult {
    const ttlMs = req.ttlMs ?? this.policy.defaultTtlMs;
    if (!Number.isFinite(ttlMs) || ttlMs < this.policy.minTtlMs || ttlMs > this.policy.maxTtlMs) {
      return { ok: false, reason: 'invalid_ttl' };
    }
    const existing = this.active;
    if (!existing) return { ok: false, reason: 'no_active_lease' };
    if (req.fencingToken !== existing.fencingToken || req.leaseId !== existing.leaseId) {
      return { ok: false, reason: 'fenced' };
    }
    if (this.policy.requireStrictCas && req.expectedVersion !== existing.version) {
      return { ok: false, reason: 'cas_mismatch' };
    }
    if (req.nowMs >= existing.expiresAtMs) {
      return { ok: false, reason: 'expired' };
    }

    this.versionCounter += 1;
    const updated: HqCoordinatorLease = {
      ...existing,
      version: this.versionCounter,
      expiresAtMs: req.nowMs + ttlMs,
    };
    this.active = updated;
    this.appendLedger({
      timestampMs: req.nowMs,
      action: 'renewed',
      coordinatorId: updated.coordinatorId,
      hostId: updated.hostId,
      gridId: updated.gridId,
      fencingToken: updated.fencingToken,
      version: updated.version,
    });
    this.persistToDisk();
    return { ok: true, lease: updated };
  }

  /** Release the active HQ coordinator lease strictly via CAS so stale hosts cannot evict a newer holder. */
  release(req: {
    readonly leaseId: string;
    readonly fencingToken: number;
    readonly expectedVersion: number;
    readonly nowMs: number;
  }): HqLeaseCasResult {
    const existing = this.active;
    if (!existing) return { ok: false, reason: 'no_active_lease' };
    if (req.fencingToken !== existing.fencingToken || req.leaseId !== existing.leaseId) {
      return { ok: false, reason: 'fenced' };
    }
    if (this.policy.requireStrictCas && req.expectedVersion !== existing.version) {
      return { ok: false, reason: 'cas_mismatch' };
    }
    this.active = null;
    this.appendLedger({
      timestampMs: req.nowMs,
      action: 'released',
      coordinatorId: existing.coordinatorId,
      hostId: existing.hostId,
      gridId: existing.gridId,
      fencingToken: existing.fencingToken,
      version: existing.version,
    });
    this.persistToDisk();
    return { ok: true, lease: null };
  }

  /** Verify that an incoming HQ coordinator write carries the current unexpired fencing token. */
  verifyFencingToken(fencingToken: number, nowMs: number): { readonly valid: boolean; readonly reason?: string } {
    const live = this.currentLease(nowMs);
    if (!live) return { valid: false, reason: 'no_active_lease' };
    if (fencingToken !== live.fencingToken) {
      return { valid: false, reason: `stale_fencing_token:${fencingToken}!=${live.fencingToken}` };
    }
    return { valid: true };
  }

  canonicalHash(): string {
    return createHash('sha256')
      .update(JSON.stringify({ fencingCounter: this.fencingCounter, versionCounter: this.versionCounter, active: this.active, ledger: this.ledgerEntries }))
      .digest('hex');
  }

  private appendLedger(entry: Omit<HqLeaseLedgerEntry, 'seq'>): void {
    this.ledgerEntries.push({ seq: this.ledgerEntries.length + 1, ...entry });
  }

  private loadFromDisk(): void {
    if (!this.statePath || !existsSync(this.statePath)) return;
    const raw = JSON.parse(readFileSync(this.statePath, 'utf8')) as PersistedSingletonState;
    this.fencingCounter = raw.fencingCounter;
    this.versionCounter = raw.versionCounter;
    this.active = raw.active;
    this.ledgerEntries = [...raw.ledger];
  }

  private persistToDisk(): void {
    if (!this.statePath) return;
    mkdirSync(dirname(this.statePath), { recursive: true });
    const tmpPath = `${this.statePath}.tmp`;
    const payload: PersistedSingletonState = {
      schema: 1,
      fencingCounter: this.fencingCounter,
      versionCounter: this.versionCounter,
      active: this.active,
      ledger: this.ledgerEntries,
    };
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, this.statePath);
  }
}
