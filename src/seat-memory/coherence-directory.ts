/**
 * MEMORY-COHERENCE-DIRECTORY (0.4.6 · P0):
 * Directory-based memory coherence modeled after CXL 3.0 Back-Invalidate and reduced MESI
 * (`shared` / `invalid`).
 *
 * - Durable SQLite WAL directory ledger tracking `(actor_id × card_id × state × version)`
 *   so multi-process invalidations survive restarts and crash recovery.
 * - Card update/supersede invalidates ONLY the N actors currently holding that card in
 *   `shared` state (broadcastCount === 0; non-holders receive 0 notices).
 * - Each invalidated session consumes its back-invalidation on its next turn via
 *   `refreshActorOnTurn`, adopting the fresh card revision / replacement in `shared` state.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const MEMORY_COHERENCE_POLICY_REL = 'graphs/policies/memory-coherence.yaml';

export type CoherenceState = 'shared' | 'invalid';

export interface MemoryCoherencePolicy {
  readonly version: 1;
  readonly states: readonly CoherenceState[];
  readonly broadcastAllowed: boolean;
  readonly staleSessionTtlH: number;
  readonly busyTimeoutMs: number;
}

export interface DirectoryCardRow {
  readonly cardId: string;
  readonly version: number;
  readonly state: CoherenceState;
  readonly supersededBy: string | null;
  readonly updatedAt: string;
}

export interface DirectoryHolderRow {
  readonly actorId: string;
  readonly cardId: string;
  readonly heldVersion: number;
  readonly state: CoherenceState;
  readonly updatedAt: string;
}

export interface BackInvalidationNotice {
  readonly id: number;
  readonly actorId: string;
  readonly cardId: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly supersededBy: string | null;
  readonly reason: string;
  readonly deliveredAt: string;
  readonly consumedAt: string | null;
}

export interface InvalidateCardResult {
  readonly cardId: string;
  readonly version: number;
  readonly supersededBy: string | null;
  readonly invalidatedActors: readonly string[];
  readonly notices: readonly BackInvalidationNotice[];
  readonly broadcastCount: number;
}

export interface RefreshedCardEntry {
  readonly previousCardId: string;
  readonly activeCardId: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly body: string | null;
}

export interface ActorTurnRefreshResult {
  readonly actorId: string;
  readonly consumedCount: number;
  readonly refreshed: readonly RefreshedCardEntry[];
  readonly activeHolds: readonly DirectoryHolderRow[];
}

export interface DirectorySnapshot {
  readonly cards: readonly DirectoryCardRow[];
  readonly holders: readonly DirectoryHolderRow[];
  readonly pendingInvalidations: readonly BackInvalidationNotice[];
}

export const memoryCoherencePolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, MEMORY_COHERENCE_POLICY_REL);

/** Strict fail-closed parser for `graphs/policies/memory-coherence.yaml`. */
export function parseMemoryCoherencePolicy(yamlText: string): MemoryCoherencePolicy {
  const doc = (parseYaml(yamlText) ?? {}) as Record<string, unknown>;
  if (doc.version !== 1) throw new Error('memory-coherence policy: version must be 1');
  const dir = (doc.directory ?? {}) as Record<string, unknown>;
  const states = dir.states;
  if (
    !Array.isArray(states)
    || states.length !== 2
    || !states.includes('shared')
    || !states.includes('invalid')
  ) {
    throw new Error('memory-coherence policy: directory.states must be [shared, invalid]');
  }
  if (dir.broadcast_allowed !== false) {
    throw new Error('memory-coherence policy: directory.broadcast_allowed must be false (targeted back-invalidate only)');
  }
  const ttl = dir.stale_session_ttl_h;
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) {
    throw new Error('memory-coherence policy: directory.stale_session_ttl_h must be > 0');
  }
  const busy = dir.busy_timeout_ms;
  if (typeof busy !== 'number' || !Number.isInteger(busy) || busy <= 0) {
    throw new Error('memory-coherence policy: directory.busy_timeout_ms must be a positive integer');
  }
  return {
    version: 1,
    states: ['shared', 'invalid'],
    broadcastAllowed: false,
    staleSessionTtlH: ttl,
    busyTimeoutMs: busy,
  };
}

export function loadMemoryCoherencePolicy(root = resolve(import.meta.dir, '../..')): MemoryCoherencePolicy {
  return parseMemoryCoherencePolicy(readFileSync(memoryCoherencePolicyPath(root), 'utf8'));
}

/** Fail-soft policy loader for live session paths where the repo YAML may be absent (e.g. standalone install). */
export function safeLoadMemoryCoherencePolicy(root = resolve(import.meta.dir, '../..')): MemoryCoherencePolicy {
  try {
    return loadMemoryCoherencePolicy(root);
  } catch {
    return { version: 1, states: ['shared', 'invalid'], broadcastAllowed: false, staleSessionTtlH: 24, busyTimeoutMs: 5000 };
  }
}

export const coherenceDirectoryDbPath = (stateRoot: string): string =>
  join(stateRoot, 'memory-coherence', 'directory.db');

export function openMemoryCoherenceDirectory(
  stateRoot: string,
  policy: Pick<MemoryCoherencePolicy, 'busyTimeoutMs'> = loadMemoryCoherencePolicy(),
): Database {
  const dbPath = coherenceDirectoryDbPath(stateRoot);
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = ${policy.busyTimeoutMs}; PRAGMA synchronous = NORMAL;`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS coherence_cards (
      card_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('shared', 'invalid')),
      superseded_by TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS coherence_holders (
      actor_id TEXT NOT NULL,
      card_id TEXT NOT NULL,
      held_version INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('shared', 'invalid')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (actor_id, card_id)
    );
    CREATE INDEX IF NOT EXISTS idx_coherence_holders_card ON coherence_holders (card_id, state);
    CREATE TABLE IF NOT EXISTS coherence_invalidations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id TEXT NOT NULL,
      card_id TEXT NOT NULL,
      from_version INTEGER NOT NULL,
      to_version INTEGER NOT NULL,
      superseded_by TEXT,
      reason TEXT NOT NULL,
      delivered_at TEXT NOT NULL,
      consumed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_coherence_inv_actor ON coherence_invalidations (actor_id, consumed_at);
  `);
  return db;
}

/** Register or refresh an actor's shared hold on a card at a specific version. */
export function registerCardHold(
  db: Database,
  opts: { readonly actorId: string; readonly cardId: string; readonly version: number; readonly now?: Date },
): DirectoryHolderRow {
  const at = (opts.now ?? new Date()).toISOString();
  const tx = db.transaction(() => {
    const existingCard = db
      .query('SELECT version, state, superseded_by FROM coherence_cards WHERE card_id = ?')
      .get(opts.cardId) as { version: number; state: CoherenceState; superseded_by: string | null } | null;
    if (!existingCard || opts.version > existingCard.version) {
      db.query(`
        INSERT INTO coherence_cards (card_id, version, state, superseded_by, updated_at)
        VALUES (?, ?, 'shared', NULL, ?)
        ON CONFLICT(card_id) DO UPDATE SET
          version = excluded.version,
          state = 'shared',
          superseded_by = NULL,
          updated_at = excluded.updated_at
      `).run(opts.cardId, opts.version, at);
    }
    db.query(`
      INSERT INTO coherence_holders (actor_id, card_id, held_version, state, updated_at)
      VALUES (?, ?, ?, 'shared', ?)
      ON CONFLICT(actor_id, card_id) DO UPDATE SET
        held_version = excluded.held_version,
        state = 'shared',
        updated_at = excluded.updated_at
    `).run(opts.actorId, opts.cardId, opts.version, at);
  });
  tx();
  return {
    actorId: opts.actorId,
    cardId: opts.cardId,
    heldVersion: opts.version,
    state: 'shared',
    updatedAt: at,
  };
}

/** Release all card holds owned by an actor/session (e.g. on clean shutdown). */
export function releaseActorHolds(db: Database, actorId: string): number {
  return db.query('DELETE FROM coherence_holders WHERE actor_id = ?').run(actorId).changes;
}

/** Return the highest unconsumed invalidation row id currently queued for an actor (0 if none). */
export function latestPendingInvalidationId(db: Database, actorId: string): number {
  const row = db
    .query('SELECT COALESCE(MAX(id), 0) AS maxId FROM coherence_invalidations WHERE actor_id = ? AND consumed_at IS NULL')
    .get(actorId) as { maxId: number } | null;
  return row?.maxId ?? 0;
}

/**
 * Atomically replace an actor's active holds with the exact card set currently loaded in its session index,
 * consuming any pending back-invalidation notices for that actor up to `upToInvalidationId` (or all when omitted)
 * in the same transaction.
 */
export function syncActorCardHolds(
  db: Database,
  opts: { readonly actorId: string; readonly cardIds: readonly string[]; readonly now?: Date; readonly upToInvalidationId?: number | null },
): void {
  const at = (opts.now ?? new Date()).toISOString();
  const uniqueCards = [...new Set(opts.cardIds)];
  const tx = db.transaction(() => {
    if (opts.upToInvalidationId === undefined) {
      db.query('UPDATE coherence_invalidations SET consumed_at = ? WHERE actor_id = ? AND consumed_at IS NULL').run(at, opts.actorId);
    } else if (opts.upToInvalidationId !== null && opts.upToInvalidationId > 0) {
      db.query('UPDATE coherence_invalidations SET consumed_at = ? WHERE actor_id = ? AND consumed_at IS NULL AND id <= ?').run(at, opts.actorId, opts.upToInvalidationId);
    }
    db.query('DELETE FROM coherence_holders WHERE actor_id = ?').run(opts.actorId);
    for (const cardId of uniqueCards) {
      const existing = db.query('SELECT version FROM coherence_cards WHERE card_id = ?').get(cardId) as { version: number } | null;
      const version = Math.max(1, existing?.version ?? 1);
      if (!existing) {
        db.query(`
          INSERT INTO coherence_cards (card_id, version, state, superseded_by, updated_at)
          VALUES (?, ?, 'shared', NULL, ?)
          ON CONFLICT(card_id) DO NOTHING
        `).run(cardId, version, at);
      }
      db.query(`
        INSERT INTO coherence_holders (actor_id, card_id, held_version, state, updated_at)
        VALUES (?, ?, ?, 'shared', ?)
        ON CONFLICT(actor_id, card_id) DO UPDATE SET
          held_version = excluded.held_version,
          state = 'shared',
          updated_at = excluded.updated_at
      `).run(opts.actorId, cardId, version, at);
    }
  });
  tx();
}

/**
 * CXL 3.0 Back-Invalidate:
 * When a card is updated or superseded, transition ONLY its current `shared` holders to `invalid`
 * and enqueue 1 targeted invalidation notice per holder (broadcastCount === 0).
 */
export function invalidateCard(
  db: Database,
  opts: {
    readonly cardId: string;
    readonly newVersion?: number;
    readonly supersededBy?: string | null;
    readonly reason: string;
    readonly now?: Date;
    readonly push?: (notice: BackInvalidationNotice) => void;
  },
): InvalidateCardResult {
  const at = (opts.now ?? new Date()).toISOString();
  const supersededBy = opts.supersededBy ?? null;
  const notices: BackInvalidationNotice[] = [];
  let targetVersion = opts.newVersion ?? 1;

  const tx = db.transaction(() => {
    const existing = db
      .query('SELECT version FROM coherence_cards WHERE card_id = ?')
      .get(opts.cardId) as { version: number } | null;
    targetVersion = opts.newVersion ?? ((existing?.version ?? 0) + 1);
    const nextCardState: CoherenceState = supersededBy ? 'invalid' : 'shared';
    db.query(`
      INSERT INTO coherence_cards (card_id, version, state, superseded_by, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(card_id) DO UPDATE SET
        version = excluded.version,
        state = excluded.state,
        superseded_by = excluded.superseded_by,
        updated_at = excluded.updated_at
    `).run(opts.cardId, targetVersion, nextCardState, supersededBy, at);

    const holders = db
      .query(`SELECT actor_id, held_version FROM coherence_holders WHERE card_id = ? AND state = 'shared' ORDER BY actor_id ASC`)
      .all(opts.cardId) as Array<{ actor_id: string; held_version: number }>;

    for (const holder of holders) {
      db.query(`UPDATE coherence_holders SET state = 'invalid', updated_at = ? WHERE actor_id = ? AND card_id = ?`)
        .run(at, holder.actor_id, opts.cardId);
      const inserted = db.query(`
        INSERT INTO coherence_invalidations (actor_id, card_id, from_version, to_version, superseded_by, reason, delivered_at, consumed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
        RETURNING id
      `).get(holder.actor_id, opts.cardId, holder.held_version, targetVersion, supersededBy, opts.reason, at) as { id: number };
      notices.push({
        id: inserted.id,
        actorId: holder.actor_id,
        cardId: opts.cardId,
        fromVersion: holder.held_version,
        toVersion: targetVersion,
        supersededBy,
        reason: opts.reason,
        deliveredAt: at,
        consumedAt: null,
      });
    }
  });
  tx();

  if (opts.push) {
    for (const notice of notices) opts.push(notice);
  }

  return {
    cardId: opts.cardId,
    version: targetVersion,
    supersededBy,
    invalidatedActors: notices.map((n) => n.actorId),
    notices,
    broadcastCount: 0,
  };
}

/** Pending unconsumed back-invalidation notices for a specific actor (durable across restarts). */
export function pendingInvalidationsForActor(db: Database, actorId: string): BackInvalidationNotice[] {
  const rows = db.query(`
    SELECT id, actor_id, card_id, from_version, to_version, superseded_by, reason, delivered_at, consumed_at
    FROM coherence_invalidations
    WHERE actor_id = ? AND consumed_at IS NULL
    ORDER BY id ASC
  `).all(actorId) as Array<{
    id: number;
    actor_id: string;
    card_id: string;
    from_version: number;
    to_version: number;
    superseded_by: string | null;
    reason: string;
    delivered_at: string;
    consumed_at: string | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    actorId: r.actor_id,
    cardId: r.card_id,
    fromVersion: r.from_version,
    toVersion: r.to_version,
    supersededBy: r.superseded_by,
    reason: r.reason,
    deliveredAt: r.delivered_at,
    consumedAt: r.consumed_at,
  }));
}

export function listActorHolds(db: Database, actorId: string): DirectoryHolderRow[] {
  const rows = db.query(`
    SELECT actor_id, card_id, held_version, state, updated_at
    FROM coherence_holders
    WHERE actor_id = ?
    ORDER BY card_id ASC
  `).all(actorId) as Array<{
    actor_id: string;
    card_id: string;
    held_version: number;
    state: CoherenceState;
    updated_at: string;
  }>;
  return rows.map((r) => ({
    actorId: r.actor_id,
    cardId: r.card_id,
    heldVersion: r.held_version,
    state: r.state,
    updatedAt: r.updated_at,
  }));
}

/**
 * Called at the start of an actor's next turn:
 * Consumes all pending back-invalidations, loads the fresh revision / replacement card,
 * updates the directory hold to the new card/version in `shared` state, and drops superseded holds.
 */
export function refreshActorOnTurn(
  db: Database,
  opts: {
    readonly actorId: string;
    readonly resolveCard: (cardId: string, supersededBy: string | null) => { readonly cardId: string; readonly version: number; readonly body: string } | null;
    readonly now?: Date;
  },
): ActorTurnRefreshResult {
  const at = (opts.now ?? new Date()).toISOString();
  const pending = pendingInvalidationsForActor(db, opts.actorId);
  const refreshed: RefreshedCardEntry[] = [];

  const tx = db.transaction(() => {
    for (const notice of pending) {
      const next = opts.resolveCard(notice.cardId, notice.supersededBy);
      db.query('UPDATE coherence_invalidations SET consumed_at = ? WHERE id = ?').run(at, notice.id);
      if (next) {
        if (next.cardId !== notice.cardId) {
          db.query('DELETE FROM coherence_holders WHERE actor_id = ? AND card_id = ?').run(opts.actorId, notice.cardId);
        }
        db.query(`
          INSERT INTO coherence_cards (card_id, version, state, superseded_by, updated_at)
          VALUES (?, ?, 'shared', NULL, ?)
          ON CONFLICT(card_id) DO UPDATE SET
            version = CASE WHEN excluded.version > coherence_cards.version THEN excluded.version ELSE coherence_cards.version END,
            state = 'shared',
            updated_at = excluded.updated_at
        `).run(next.cardId, next.version, at);
        db.query(`
          INSERT INTO coherence_holders (actor_id, card_id, held_version, state, updated_at)
          VALUES (?, ?, ?, 'shared', ?)
          ON CONFLICT(actor_id, card_id) DO UPDATE SET
            held_version = excluded.held_version,
            state = 'shared',
            updated_at = excluded.updated_at
        `).run(opts.actorId, next.cardId, next.version, at);
        refreshed.push({
          previousCardId: notice.cardId,
          activeCardId: next.cardId,
          fromVersion: notice.fromVersion,
          toVersion: next.version,
          body: next.body,
        });
      } else {
        db.query('DELETE FROM coherence_holders WHERE actor_id = ? AND card_id = ?').run(opts.actorId, notice.cardId);
        refreshed.push({
          previousCardId: notice.cardId,
          activeCardId: notice.supersededBy ?? notice.cardId,
          fromVersion: notice.fromVersion,
          toVersion: notice.toVersion,
          body: null,
        });
      }
    }
  });
  tx();

  return {
    actorId: opts.actorId,
    consumedCount: pending.length,
    refreshed,
    activeHolds: listActorHolds(db, opts.actorId),
  };
}

/** Full read-only snapshot of the coherence directory for Nexus observability & audit. */
export function directorySnapshot(db: Database): DirectorySnapshot {
  const cards = (db.query('SELECT card_id, version, state, superseded_by, updated_at FROM coherence_cards ORDER BY card_id ASC').all() as Array<{
    card_id: string;
    version: number;
    state: CoherenceState;
    superseded_by: string | null;
    updated_at: string;
  }>).map((r) => ({
    cardId: r.card_id,
    version: r.version,
    state: r.state,
    supersededBy: r.superseded_by,
    updatedAt: r.updated_at,
  }));

  const holders = (db.query('SELECT actor_id, card_id, held_version, state, updated_at FROM coherence_holders ORDER BY actor_id ASC, card_id ASC').all() as Array<{
    actor_id: string;
    card_id: string;
    held_version: number;
    state: CoherenceState;
    updated_at: string;
  }>).map((r) => ({
    actorId: r.actor_id,
    cardId: r.card_id,
    heldVersion: r.held_version,
    state: r.state,
    updatedAt: r.updated_at,
  }));

  const pendingInvalidations = (db.query(`
    SELECT id, actor_id, card_id, from_version, to_version, superseded_by, reason, delivered_at, consumed_at
    FROM coherence_invalidations
    WHERE consumed_at IS NULL
    ORDER BY id ASC
  `).all() as Array<{
    id: number;
    actor_id: string;
    card_id: string;
    from_version: number;
    to_version: number;
    superseded_by: string | null;
    reason: string;
    delivered_at: string;
    consumed_at: string | null;
  }>).map((r) => ({
    id: r.id,
    actorId: r.actor_id,
    cardId: r.card_id,
    fromVersion: r.from_version,
    toVersion: r.to_version,
    supersededBy: r.superseded_by,
    reason: r.reason,
    deliveredAt: r.delivered_at,
    consumedAt: r.consumed_at,
  }));

  return { cards, holders, pendingInvalidations };
}
