// ── shared-run-ledger — 선점·요청·신호·런 상태 공유 원장 API ⊕ 로컬 SQLite 백엔드 ──
//
// 호스트 간 선점 배타(fencing token 포함), 멱등 요청, 런 신호, 공유 런 상태를
// 단일 인터페이스(SharedRunLedgerBackend)로 제공하고, 로컬 SQLite 백엔드와
// 넥서스 HTTP 라우트(`/v1/shared-run-ledger/*`), 그리고 `IncidentClaimStore` 어댑터를 묶는다.

import { randomUUID } from 'node:crypto';
import { Database } from 'bun:sqlite';
import type { IncidentClaim, IncidentClaimStore } from '../supervision/incident-claim.js';

export interface SharedLeaseClaim {
  readonly resourceKey: string;
  readonly claimToken: string;
  readonly fencingToken: number;
  readonly holderHost: string;
  readonly holderId: string;
  readonly claimedAtMs: number;
  readonly expiresAtMs: number;
}

export type SharedClaimAcquireResult =
  | { readonly ok: true; readonly claim: SharedLeaseClaim }
  | { readonly ok: false; readonly reason: 'already-held'; readonly current: SharedLeaseClaim };

export type SharedRequestStatus = 'queued' | 'claimed' | 'done' | 'failed';

export interface SharedRunRequest {
  readonly requestId: string;
  readonly idempotencyKey: string;
  readonly kind: string;
  readonly requesterHost: string;
  readonly status: SharedRequestStatus;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface SharedRunSignal {
  readonly seq: number;
  readonly signalId: string;
  readonly runId: string;
  readonly signalKind: string;
  readonly senderHost: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly emittedAtMs: number;
}

export interface SharedRunStateRecord {
  readonly runId: string;
  readonly graphId: string;
  readonly ownerHost: string;
  readonly status: string;
  readonly currentNodeId: string | null;
  readonly fencingToken: number;
  readonly updatedAtMs: number;
  readonly summary: Readonly<Record<string, unknown>>;
}

export type SharedRunStateWriteResult =
  | { readonly ok: true; readonly state: SharedRunStateRecord }
  | { readonly ok: false; readonly reason: 'stale-fencing-token'; readonly current: SharedRunStateRecord };

export interface SharedRunLedgerBackend {
  acquireClaim(input: {
    readonly resourceKey: string;
    readonly holderHost: string;
    readonly holderId: string;
    readonly leaseMs: number;
    readonly nowMs?: number;
  }): SharedClaimAcquireResult;
  renewClaim(input: {
    readonly resourceKey: string;
    readonly claimToken: string;
    readonly leaseMs: number;
    readonly nowMs?: number;
  }): { readonly ok: true; readonly claim: SharedLeaseClaim } | { readonly ok: false; readonly reason: string };
  releaseClaim(input: { readonly resourceKey: string; readonly claimToken: string }): boolean;
  getClaim(resourceKey: string, nowMs?: number): SharedLeaseClaim | null;

  submitRequest(input: {
    readonly idempotencyKey: string;
    readonly kind: string;
    readonly requesterHost: string;
    readonly payload?: Readonly<Record<string, unknown>>;
    readonly nowMs?: number;
  }): { readonly request: SharedRunRequest; readonly created: boolean };
  transitionRequest(input: {
    readonly requestId: string;
    readonly status: SharedRequestStatus;
    readonly nowMs?: number;
  }): SharedRunRequest | null;
  getRequest(requestId: string): SharedRunRequest | null;

  publishSignal(input: {
    readonly runId: string;
    readonly signalKind: string;
    readonly senderHost: string;
    readonly payload?: Readonly<Record<string, unknown>>;
    readonly nowMs?: number;
  }): SharedRunSignal;
  listSignals(runId: string, afterSeq?: number): readonly SharedRunSignal[];

  upsertRunState(input: {
    readonly runId: string;
    readonly graphId: string;
    readonly ownerHost: string;
    readonly status: string;
    readonly currentNodeId?: string | null;
    readonly fencingToken: number;
    readonly summary?: Readonly<Record<string, unknown>>;
    readonly nowMs?: number;
  }): SharedRunStateWriteResult;
  getRunState(runId: string): SharedRunStateRecord | null;
  listRunStates(statusFilter?: string): readonly SharedRunStateRecord[];

  transactIncidentClaim<T>(
    incidentId: string,
    update: (current: IncidentClaim | null) => { readonly next: IncidentClaim | null; readonly result: T },
  ): T;
}

interface ClaimRow {
  resource_key: string;
  claim_token: string;
  fencing_token: number;
  holder_host: string;
  holder_id: string;
  claimed_at_ms: number;
  expires_at_ms: number;
}

interface RequestRow {
  request_id: string;
  idempotency_key: string;
  kind: string;
  requester_host: string;
  status: SharedRequestStatus;
  payload_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

interface SignalRow {
  seq: number;
  signal_id: string;
  run_id: string;
  signal_kind: string;
  sender_host: string;
  payload_json: string;
  emitted_at_ms: number;
}

interface RunStateRow {
  run_id: string;
  graph_id: string;
  owner_host: string;
  status: string;
  current_node_id: string | null;
  fencing_token: number;
  updated_at_ms: number;
  summary_json: string;
}

function rowToClaim(row: ClaimRow): SharedLeaseClaim {
  return {
    resourceKey: row.resource_key,
    claimToken: row.claim_token,
    fencingToken: row.fencing_token,
    holderHost: row.holder_host,
    holderId: row.holder_id,
    claimedAtMs: row.claimed_at_ms,
    expiresAtMs: row.expires_at_ms,
  };
}

function rowToRequest(row: RequestRow): SharedRunRequest {
  return {
    requestId: row.request_id,
    idempotencyKey: row.idempotency_key,
    kind: row.kind,
    requesterHost: row.requester_host,
    status: row.status,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function rowToSignal(row: SignalRow): SharedRunSignal {
  return {
    seq: row.seq,
    signalId: row.signal_id,
    runId: row.run_id,
    signalKind: row.signal_kind,
    senderHost: row.sender_host,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    emittedAtMs: row.emitted_at_ms,
  };
}

function rowToRunState(row: RunStateRow): SharedRunStateRecord {
  return {
    runId: row.run_id,
    graphId: row.graph_id,
    ownerHost: row.owner_host,
    status: row.status,
    currentNodeId: row.current_node_id,
    fencingToken: row.fencing_token,
    updatedAtMs: row.updated_at_ms,
    summary: JSON.parse(row.summary_json) as Record<string, unknown>,
  };
}

/** 로컬 SQLite WAL 기반 공유 런 원장 백엔드(단일 노드·테스트·플랫폼 확장 기준 구현). */
export class SqliteSharedRunLedger implements SharedRunLedgerBackend {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS shared_claims (
        resource_key TEXT PRIMARY KEY,
        claim_token TEXT NOT NULL,
        fencing_token INTEGER NOT NULL,
        holder_host TEXT NOT NULL,
        holder_id TEXT NOT NULL,
        claimed_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shared_requests (
        request_id TEXT PRIMARY KEY,
        idempotency_key TEXT UNIQUE NOT NULL,
        kind TEXT NOT NULL,
        requester_host TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shared_signals (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        signal_id TEXT UNIQUE NOT NULL,
        run_id TEXT NOT NULL,
        signal_kind TEXT NOT NULL,
        sender_host TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        emitted_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shared_run_states (
        run_id TEXT PRIMARY KEY,
        graph_id TEXT NOT NULL,
        owner_host TEXT NOT NULL,
        status TEXT NOT NULL,
        current_node_id TEXT,
        fencing_token INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        summary_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shared_incident_claims (
        incident_id TEXT PRIMARY KEY,
        claim_json TEXT NOT NULL
      );
    `);
  }

  acquireClaim(input: {
    readonly resourceKey: string;
    readonly holderHost: string;
    readonly holderId: string;
    readonly leaseMs: number;
    readonly nowMs?: number;
  }): SharedClaimAcquireResult {
    const nowMs = input.nowMs ?? Date.now();
    if (!input.resourceKey.trim() || !input.holderHost.trim() || !input.holderId.trim()) {
      throw new Error('acquireClaim requires resourceKey, holderHost, and holderId');
    }
    if (!Number.isSafeInteger(input.leaseMs) || input.leaseMs <= 0) {
      throw new Error('acquireClaim requires positive integer leaseMs');
    }

    const tx = this.#db.transaction((): SharedClaimAcquireResult => {
      const existing = this.#db
        .prepare('SELECT * FROM shared_claims WHERE resource_key = ?')
        .get(input.resourceKey) as ClaimRow | null;
      if (existing && existing.expires_at_ms > nowMs) {
        return { ok: false, reason: 'already-held', current: rowToClaim(existing) };
      }
      const nextFencing = existing ? existing.fencing_token + 1 : 1;
      const claim: SharedLeaseClaim = {
        resourceKey: input.resourceKey,
        claimToken: randomUUID(),
        fencingToken: nextFencing,
        holderHost: input.holderHost,
        holderId: input.holderId,
        claimedAtMs: nowMs,
        expiresAtMs: nowMs + input.leaseMs,
      };
      this.#db
        .prepare(
          `INSERT INTO shared_claims
             (resource_key, claim_token, fencing_token, holder_host, holder_id, claimed_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(resource_key) DO UPDATE SET
             claim_token = excluded.claim_token,
             fencing_token = excluded.fencing_token,
             holder_host = excluded.holder_host,
             holder_id = excluded.holder_id,
             claimed_at_ms = excluded.claimed_at_ms,
             expires_at_ms = excluded.expires_at_ms`,
        )
        .run(
          claim.resourceKey,
          claim.claimToken,
          claim.fencingToken,
          claim.holderHost,
          claim.holderId,
          claim.claimedAtMs,
          claim.expiresAtMs,
        );
      return { ok: true, claim };
    });
    return tx();
  }

  renewClaim(input: {
    readonly resourceKey: string;
    readonly claimToken: string;
    readonly leaseMs: number;
    readonly nowMs?: number;
  }): { readonly ok: true; readonly claim: SharedLeaseClaim } | { readonly ok: false; readonly reason: string } {
    const nowMs = input.nowMs ?? Date.now();
    const tx = this.#db.transaction(() => {
      const existing = this.#db
        .prepare('SELECT * FROM shared_claims WHERE resource_key = ?')
        .get(input.resourceKey) as ClaimRow | null;
      if (!existing) return { ok: false as const, reason: 'claim-not-found' };
      if (existing.claim_token !== input.claimToken) return { ok: false as const, reason: 'claim-token-mismatch' };
      if (existing.expires_at_ms <= nowMs) return { ok: false as const, reason: 'claim-expired' };
      const nextExpiresAt = nowMs + input.leaseMs;
      this.#db
        .prepare('UPDATE shared_claims SET expires_at_ms = ? WHERE resource_key = ? AND claim_token = ?')
        .run(nextExpiresAt, input.resourceKey, input.claimToken);
      return { ok: true as const, claim: { ...rowToClaim(existing), expiresAtMs: nextExpiresAt } };
    });
    return tx();
  }

  releaseClaim(input: { readonly resourceKey: string; readonly claimToken: string }): boolean {
    const info = this.#db
      .prepare('DELETE FROM shared_claims WHERE resource_key = ? AND claim_token = ?')
      .run(input.resourceKey, input.claimToken);
    return info.changes > 0;
  }

  getClaim(resourceKey: string, nowMs: number = Date.now()): SharedLeaseClaim | null {
    const row = this.#db
      .prepare('SELECT * FROM shared_claims WHERE resource_key = ?')
      .get(resourceKey) as ClaimRow | null;
    if (!row || row.expires_at_ms <= nowMs) return null;
    return rowToClaim(row);
  }

  submitRequest(input: {
    readonly idempotencyKey: string;
    readonly kind: string;
    readonly requesterHost: string;
    readonly payload?: Readonly<Record<string, unknown>>;
    readonly nowMs?: number;
  }): { readonly request: SharedRunRequest; readonly created: boolean } {
    const nowMs = input.nowMs ?? Date.now();
    const tx = this.#db.transaction(() => {
      const existing = this.#db
        .prepare('SELECT * FROM shared_requests WHERE idempotency_key = ?')
        .get(input.idempotencyKey) as RequestRow | null;
      if (existing) return { request: rowToRequest(existing), created: false };
      const requestId = `req-${randomUUID().slice(0, 12)}`;
      const payload = { ...(input.payload ?? {}) };
      this.#db
        .prepare(
          `INSERT INTO shared_requests
             (request_id, idempotency_key, kind, requester_host, status, payload_json, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`,
        )
        .run(requestId, input.idempotencyKey, input.kind, input.requesterHost, JSON.stringify(payload), nowMs, nowMs);
      return {
        created: true,
        request: {
          requestId,
          idempotencyKey: input.idempotencyKey,
          kind: input.kind,
          requesterHost: input.requesterHost,
          status: 'queued' as const,
          payload,
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
        },
      };
    });
    return tx();
  }

  transitionRequest(input: {
    readonly requestId: string;
    readonly status: SharedRequestStatus;
    readonly nowMs?: number;
  }): SharedRunRequest | null {
    const nowMs = input.nowMs ?? Date.now();
    const info = this.#db
      .prepare('UPDATE shared_requests SET status = ?, updated_at_ms = ? WHERE request_id = ?')
      .run(input.status, nowMs, input.requestId);
    if (info.changes === 0) return null;
    return this.getRequest(input.requestId);
  }

  getRequest(requestId: string): SharedRunRequest | null {
    const row = this.#db
      .prepare('SELECT * FROM shared_requests WHERE request_id = ?')
      .get(requestId) as RequestRow | null;
    return row ? rowToRequest(row) : null;
  }

  publishSignal(input: {
    readonly runId: string;
    readonly signalKind: string;
    readonly senderHost: string;
    readonly payload?: Readonly<Record<string, unknown>>;
    readonly nowMs?: number;
  }): SharedRunSignal {
    const nowMs = input.nowMs ?? Date.now();
    const signalId = `sig-${randomUUID().slice(0, 12)}`;
    const payload = { ...(input.payload ?? {}) };
    const info = this.#db
      .prepare(
        `INSERT INTO shared_signals (signal_id, run_id, signal_kind, sender_host, payload_json, emitted_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(signalId, input.runId, input.signalKind, input.senderHost, JSON.stringify(payload), nowMs);
    return {
      seq: Number(info.lastInsertRowid),
      signalId,
      runId: input.runId,
      signalKind: input.signalKind,
      senderHost: input.senderHost,
      payload,
      emittedAtMs: nowMs,
    };
  }

  listSignals(runId: string, afterSeq = 0): readonly SharedRunSignal[] {
    const rows = this.#db
      .prepare('SELECT * FROM shared_signals WHERE run_id = ? AND seq > ? ORDER BY seq ASC')
      .all(runId, afterSeq) as SignalRow[];
    return rows.map(rowToSignal);
  }

  upsertRunState(input: {
    readonly runId: string;
    readonly graphId: string;
    readonly ownerHost: string;
    readonly status: string;
    readonly currentNodeId?: string | null;
    readonly fencingToken: number;
    readonly summary?: Readonly<Record<string, unknown>>;
    readonly nowMs?: number;
  }): SharedRunStateWriteResult {
    const nowMs = input.nowMs ?? Date.now();
    const tx = this.#db.transaction((): SharedRunStateWriteResult => {
      const existing = this.#db
        .prepare('SELECT * FROM shared_run_states WHERE run_id = ?')
        .get(input.runId) as RunStateRow | null;
      if (existing && input.fencingToken < existing.fencing_token) {
        return { ok: false, reason: 'stale-fencing-token', current: rowToRunState(existing) };
      }
      const record: SharedRunStateRecord = {
        runId: input.runId,
        graphId: input.graphId,
        ownerHost: input.ownerHost,
        status: input.status,
        currentNodeId: input.currentNodeId ?? null,
        fencingToken: input.fencingToken,
        updatedAtMs: nowMs,
        summary: { ...(input.summary ?? {}) },
      };
      this.#db
        .prepare(
          `INSERT INTO shared_run_states
             (run_id, graph_id, owner_host, status, current_node_id, fencing_token, updated_at_ms, summary_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(run_id) DO UPDATE SET
             graph_id = excluded.graph_id,
             owner_host = excluded.owner_host,
             status = excluded.status,
             current_node_id = excluded.current_node_id,
             fencing_token = excluded.fencing_token,
             updated_at_ms = excluded.updated_at_ms,
             summary_json = excluded.summary_json`,
        )
        .run(
          record.runId,
          record.graphId,
          record.ownerHost,
          record.status,
          record.currentNodeId,
          record.fencingToken,
          record.updatedAtMs,
          JSON.stringify(record.summary),
        );
      return { ok: true, state: record };
    });
    return tx();
  }

  getRunState(runId: string): SharedRunStateRecord | null {
    const row = this.#db
      .prepare('SELECT * FROM shared_run_states WHERE run_id = ?')
      .get(runId) as RunStateRow | null;
    return row ? rowToRunState(row) : null;
  }

  listRunStates(statusFilter?: string): readonly SharedRunStateRecord[] {
    const rows = (
      statusFilter
        ? this.#db
            .prepare('SELECT * FROM shared_run_states WHERE status = ? ORDER BY updated_at_ms DESC')
            .all(statusFilter)
        : this.#db.prepare('SELECT * FROM shared_run_states ORDER BY updated_at_ms DESC').all()
    ) as RunStateRow[];
    return rows.map(rowToRunState);
  }

  transactIncidentClaim<T>(
    incidentId: string,
    update: (current: IncidentClaim | null) => { readonly next: IncidentClaim | null; readonly result: T },
  ): T {
    const tx = this.#db.transaction((): T => {
      const row = this.#db
        .prepare('SELECT claim_json FROM shared_incident_claims WHERE incident_id = ?')
        .get(incidentId) as { claim_json: string } | null;
      const current = row ? (JSON.parse(row.claim_json) as IncidentClaim) : null;
      const { next, result } = update(current);
      if (next !== current) {
        if (next === null) {
          this.#db.prepare('DELETE FROM shared_incident_claims WHERE incident_id = ?').run(incidentId);
        } else {
          this.#db
            .prepare(
              `INSERT INTO shared_incident_claims (incident_id, claim_json)
               VALUES (?, ?)
               ON CONFLICT(incident_id) DO UPDATE SET claim_json = excluded.claim_json`,
            )
            .run(incidentId, JSON.stringify(next));
        }
      }
      return result;
    });
    return tx();
  }
}

/** `src/supervision/incident-claim.ts` 의 `IncidentClaimStore` 를 공유 원장 백엔드로 연결하는 어댑터. */
export function createSharedLedgerIncidentClaimStore(
  ledger: SharedRunLedgerBackend,
): IncidentClaimStore {
  return {
    async transact<T>(
      incidentId: string,
      update: (current: IncidentClaim | null) => { readonly next: IncidentClaim | null; readonly result: T },
    ): Promise<T> {
      return ledger.transactIncidentClaim(incidentId, update);
    },
    async withCurrent<T>(
      input: { readonly incidentId: string; readonly claimToken: string; readonly now: () => number },
      action: () => T | Promise<T>,
      completeWhen?: (value: T) => boolean,
    ): Promise<{ readonly current: false } | { readonly current: true; readonly value: T }> {
      const stillCurrent = ledger.transactIncidentClaim(input.incidentId, (current) => {
        const nowMs = input.now();
        const valid =
          current !== null &&
          current.claimToken === input.claimToken &&
          current.completedAtMs === undefined &&
          current.expiresAtMs > nowMs;
        return { next: current, result: valid };
      });
      if (!stillCurrent) return { current: false };

      const value = await action();
      if (completeWhen?.(value)) {
        ledger.transactIncidentClaim(input.incidentId, (current) => {
          if (!current || current.claimToken !== input.claimToken) {
            return { next: current, result: undefined };
          }
          return { next: { ...current, completedAtMs: input.now() }, result: undefined };
        });
      }
      return { current: true, value };
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** 넥서스 HTTP 라우트 핸들러(`/v1/shared-run-ledger/*`). 일치하지 않으면 null 반환. */
export function createSharedRunLedgerRoute(ledger: SharedRunLedgerBackend) {
  return async (request: Request, url: URL): Promise<Response | null> => {
    if (!url.pathname.startsWith('/v1/shared-run-ledger/')) return null;

    if (request.method === 'POST' && url.pathname === '/v1/shared-run-ledger/claims/acquire') {
      const body = (await request.json()) as Parameters<SharedRunLedgerBackend['acquireClaim']>[0];
      const result = ledger.acquireClaim(body);
      return jsonResponse(result, result.ok ? 200 : 409);
    }
    if (request.method === 'POST' && url.pathname === '/v1/shared-run-ledger/claims/release') {
      const body = (await request.json()) as Parameters<SharedRunLedgerBackend['releaseClaim']>[0];
      return jsonResponse({ released: ledger.releaseClaim(body) }, 200);
    }
    if (request.method === 'POST' && url.pathname === '/v1/shared-run-ledger/requests') {
      const body = (await request.json()) as Parameters<SharedRunLedgerBackend['submitRequest']>[0];
      const out = ledger.submitRequest(body);
      return jsonResponse(out, out.created ? 201 : 200);
    }
    if (request.method === 'POST' && url.pathname === '/v1/shared-run-ledger/signals') {
      const body = (await request.json()) as Parameters<SharedRunLedgerBackend['publishSignal']>[0];
      return jsonResponse(ledger.publishSignal(body), 201);
    }
    if (request.method === 'GET' && url.pathname === '/v1/shared-run-ledger/signals') {
      const runId = url.searchParams.get('runId') ?? '';
      const afterSeq = Number.parseInt(url.searchParams.get('afterSeq') ?? '0', 10) || 0;
      return jsonResponse({ signals: ledger.listSignals(runId, afterSeq) }, 200);
    }
    if (request.method === 'PUT' && url.pathname === '/v1/shared-run-ledger/runs') {
      const body = (await request.json()) as Parameters<SharedRunLedgerBackend['upsertRunState']>[0];
      const result = ledger.upsertRunState(body);
      return jsonResponse(result, result.ok ? 200 : 409);
    }
    if (request.method === 'GET' && url.pathname === '/v1/shared-run-ledger/runs') {
      const status = url.searchParams.get('status') ?? undefined;
      return jsonResponse({ runs: ledger.listRunStates(status) }, 200);
    }
    return jsonResponse({ error: 'not-found' }, 404);
  };
}
