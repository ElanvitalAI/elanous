/**
 * SIGNAL-BULLETIN-ACK (0.4.7 · 정본 E · 내부 문서 `SEAT-TURN-AND-SIGNAL` R6) —
 * 1:N directive = ONE announce message + per-seat ack ledger (zero N-DM fanout, zero N-reply mail storms).
 *
 * S: 1:N broadcasts fanned out into N separate DM rows or triggered N individual "ack" reply mails back to OP.
 * C: one `kind=announce` row in `msg_messages` (to='ALL', needsAck=false) carries the directive once; per-seat
 *    delivery/seen/ack/apply state lives in `msg_bulletin_acks` (keyed by announce_id × seat, monotonic state order).
 * Q: how does a coordinator send one 1:N directive to K seats and verify every seat acknowledged or applied it?
 * A: `postBulletin` writes 1 announce row + 1 `msg_bulletins` header (idempotent by announce_id); seats record
 *    progress via `ackBulletin` (writes 0 rows to `msg_messages`); `readBulletinAckLedger` reports per-seat state.
 */
import type { Database } from 'bun:sqlite';
import { debug } from '../debug/log.js';
import {
  ANNOUNCE_KIND,
  announceIdOf,
  announceRefs,
  newAnnounceId,
  normalizeAnnounceId,
  normalizeAnnounceScope,
  parseApplyField,
  recordAnnounceEvent,
  type AnnounceScope,
} from './announce.js';
import { canonicalSeatId, type Message, type MsgStore } from './msg-store.js';

export const BULLETIN_ACK_STATES = ['delivered', 'seen', 'acked', 'applied'] as const;
export type BulletinAckState = typeof BULLETIN_ACK_STATES[number];
export type BulletinSeatState = 'pending' | BulletinAckState;

const STATE_RANK: Readonly<Record<BulletinSeatState, number>> = {
  pending: 0,
  delivered: 1,
  seen: 2,
  acked: 3,
  applied: 4,
};

const TARGET_REF_PREFIX = 'target:';
export const BULLETIN_REF_TAG = 'bulletin:1n';

export const BULLETIN_ACK_SCHEMA = `CREATE TABLE IF NOT EXISTS msg_bulletins (
  announce_id TEXT PRIMARY KEY,
  message_id INTEGER NOT NULL,
  sender TEXT NOT NULL,
  scope TEXT NOT NULL,
  targets_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS msg_bulletin_acks (
  announce_id TEXT NOT NULL,
  seat TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','delivered','seen','acked','applied')),
  apply_line TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (announce_id, seat)
);
CREATE INDEX IF NOT EXISTS idx_msg_bulletin_acks_seat ON msg_bulletin_acks(seat, updated_at);`;

export function ensureBulletinAckSchema(db: Database): void {
  db.exec(BULLETIN_ACK_SCHEMA);
  const schema = db.query("SELECT sql FROM sqlite_master WHERE name = 'msg_bulletin_acks'").get() as { sql: string } | null;
  if (schema && !schema.sql.includes("'pending'")) {
    db.transaction(() => {
      db.exec('ALTER TABLE msg_bulletin_acks RENAME TO msg_bulletin_acks_old');
      db.exec("CREATE TABLE msg_bulletin_acks (announce_id TEXT NOT NULL, seat TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','delivered','seen','acked','applied')), apply_line TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL, PRIMARY KEY (announce_id, seat))");
      db.exec('INSERT INTO msg_bulletin_acks SELECT * FROM msg_bulletin_acks_old');
      db.exec('DROP TABLE msg_bulletin_acks_old');
      db.exec('CREATE INDEX IF NOT EXISTS idx_msg_bulletin_acks_seat ON msg_bulletin_acks(seat, updated_at)');
    })();
  }
}

export function normalizeBulletinAckState(raw: string | undefined): BulletinAckState {
  const value = (raw ?? 'acked').trim().toLowerCase();
  if (!(BULLETIN_ACK_STATES as readonly string[]).includes(value)) {
    throw new Error(`bulletin ack state must be ${BULLETIN_ACK_STATES.join(' | ')}: ${JSON.stringify(raw)}`);
  }
  return value as BulletinAckState;
}

/** Extract explicit target seats encoded as `target:<SEAT>` refs on a 1:N bulletin announce. */
export function bulletinTargetsOf(refs: readonly string[] | undefined | null): string[] {
  if (!refs) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (!ref.startsWith(TARGET_REF_PREFIX)) continue;
    const raw = ref.slice(TARGET_REF_PREFIX.length).trim();
    if (!raw) continue;
    const seat = canonicalSeatId(raw);
    if (!seen.has(seat)) {
      seen.add(seat);
      out.push(seat);
    }
  }
  return out;
}

/** True when `seat` is targeted by the bulletin (all seats match if no explicit `target:` refs exist). */
export function isBulletinTarget(refs: readonly string[] | undefined | null, seat: string): boolean {
  const explicit = bulletinTargetsOf(refs);
  if (explicit.length === 0) return true;
  return explicit.includes(canonicalSeatId(seat));
}

export interface PostBulletinInput {
  readonly from: string;
  readonly body: string;
  /** Explicit 1:N target seats (deduplicated, canonicalized, sender excluded). */
  readonly targets?: readonly string[];
  readonly scope?: AnnounceScope;
  readonly announceId?: string;
  readonly refs?: readonly string[];
  readonly expiresAt?: string;
  readonly now?: Date;
}

export interface PostBulletinResult {
  readonly announceId: string;
  readonly scope: AnnounceScope;
  readonly message: Message;
  readonly targets: readonly string[];
  readonly created: boolean;
}

/**
 * Post a 1:N directive as ONE announce row (`to='ALL'`, `needsAck=false`) + one `msg_bulletins` header.
 * Idempotent on `announceId`: repeating the same bulletin returns the existing single row without fanout.
 */
export function postBulletin(store: MsgStore, input: PostBulletinInput): PostBulletinResult {
  const sender = canonicalSeatId(input.from);
  if (!sender) throw new Error('bulletin post: --from is required');
  const body = input.body.trim();
  if (!body) throw new Error('bulletin post: body must be non-empty');
  const scope = normalizeAnnounceScope(input.scope);
  const now = input.now ?? new Date();
  const announceId = input.announceId !== undefined
    ? normalizeAnnounceId(input.announceId)
    : newAnnounceId(body, now);

  const targets: string[] = [];
  const seenTargets = new Set<string>();
  for (const raw of input.targets ?? []) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const seat = canonicalSeatId(trimmed);
    if (seat === sender || seenTargets.has(seat)) continue;
    seenTargets.add(seat);
    targets.push(seat);
  }

  ensureBulletinAckSchema(store.db);
  const existing = store.db.query(
    'SELECT announce_id, message_id, scope, targets_json FROM msg_bulletins WHERE announce_id = ?',
  ).get(announceId) as { announce_id: string; message_id: number; scope: string; targets_json: string } | null;

  if (existing !== null) {
    const existingMsg = store.getMessage(existing.message_id);
    if (existingMsg !== null) {
      let existingTargets: string[] = [];
      try {
        const parsed = JSON.parse(existing.targets_json);
        if (Array.isArray(parsed)) existingTargets = parsed.map(String);
      } catch { existingTargets = []; }
      return {
        announceId: existing.announce_id,
        scope: normalizeAnnounceScope(existing.scope),
        message: existingMsg,
        targets: existingTargets,
        created: false,
      };
    }
  }

  const refs = [
    ...(input.refs ?? []),
    ...announceRefs(announceId, scope),
    BULLETIN_REF_TAG,
    ...targets.map((seat) => `${TARGET_REF_PREFIX}${seat}`),
  ];

  const message = store.post({
    from: sender,
    to: 'ALL',
    body,
    kind: ANNOUNCE_KIND,
    intent: 'info',
    needsAck: false,
    refs,
    ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
  }, { dedupe: false });

  store.db.query(
    `INSERT OR REPLACE INTO msg_bulletins(announce_id, message_id, sender, scope, targets_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(announceId, message.id, sender, scope, JSON.stringify(targets), now.toISOString());

  const insertPending = store.db.query(
    "INSERT OR IGNORE INTO msg_bulletin_acks(announce_id, seat, state, apply_line, updated_at) VALUES (?, ?, 'pending', '', ?)",
  );
  for (const seat of targets) insertPending.run(announceId, seat, now.toISOString());

  try {
    debug.log('msg', 'bulletin.posted', { announceId, msgId: message.id, sender, scope, targets: targets.length });
  } catch { /* fail-open observability */ }

  return { announceId, scope, message, targets, created: true };
}

export interface AckBulletinInput {
  readonly announceId: string;
  readonly seat: string;
  readonly state?: BulletinAckState;
  readonly applyLine?: string | null;
  readonly now?: Date;
}

export interface AckBulletinResult {
  readonly announceId: string;
  readonly messageId: number;
  readonly seat: string;
  readonly state: BulletinAckState;
  readonly applyLine: string | null;
  readonly updated: boolean;
}

function findBulletinHeader(db: Database, announceId: string): { announceId: string; messageId: number; sender: string; scope: AnnounceScope; targets: string[]; createdAt: string } | null {
  ensureBulletinAckSchema(db);
  const header = db.query(
    'SELECT announce_id, message_id, sender, scope, targets_json, created_at FROM msg_bulletins WHERE announce_id = ?',
  ).get(announceId) as { announce_id: string; message_id: number; sender: string; scope: string; targets_json: string; created_at: string } | null;
  if (header !== null) {
    let targets: string[] = [];
    try {
      const parsed = JSON.parse(header.targets_json);
      if (Array.isArray(parsed)) targets = parsed.map((s) => canonicalSeatId(String(s)));
    } catch { targets = []; }
    return {
      announceId: header.announce_id,
      messageId: header.message_id,
      sender: header.sender,
      scope: normalizeAnnounceScope(header.scope),
      targets,
      createdAt: header.created_at,
    };
  }

  // Fallback for announces posted via `eln msg post --announce` prior to msg_bulletins table.
  const needle = `%${JSON.stringify(`announce:${announceId}`)}%`;
  const row = db.query(
    'SELECT id, sender, created_at, refs_json FROM msg_messages WHERE kind = ? AND refs_json LIKE ? ORDER BY id LIMIT 1',
  ).get(ANNOUNCE_KIND, needle) as { id: number; sender: string; created_at: string; refs_json: string | null } | null;
  if (row === null) return null;
  let refs: string[] = [];
  try {
    const parsed = row.refs_json ? JSON.parse(row.refs_json) : [];
    if (Array.isArray(parsed)) refs = parsed.map(String);
  } catch { refs = []; }
  if (announceIdOf(refs) !== announceId) return null;
  const scopeRef = refs.find((r) => r.startsWith('announce-scope:'));
  const scope = normalizeAnnounceScope(scopeRef ? scopeRef.slice('announce-scope:'.length) : 'federation');
  return {
    announceId,
    messageId: row.id,
    sender: row.sender,
    scope,
    targets: bulletinTargetsOf(refs),
    createdAt: row.created_at,
  };
}

/**
 * Record one seat's acknowledgement in `msg_bulletin_acks` without writing any reply mail row to `msg_messages`.
 * Monotonic: never regresses a higher state (e.g. `applied` stays `applied` if `seen` arrives later).
 */
export function ackBulletin(store: MsgStore, input: AckBulletinInput): AckBulletinResult {
  const announceId = normalizeAnnounceId(input.announceId);
  const seat = canonicalSeatId(input.seat);
  if (!seat) throw new Error('bulletin ack: seat is required');
  const applyLine = parseApplyField(input.applyLine);
  const requestedState = applyLine !== null ? 'applied' : normalizeBulletinAckState(input.state);
  const header = findBulletinHeader(store.db, announceId);
  if (header === null) throw new Error(`bulletin ack: unknown announce ${announceId}`);

  const now = input.now ?? new Date();
  const existing = store.db.query(
    'SELECT state, apply_line FROM msg_bulletin_acks WHERE announce_id = ? AND seat = ?',
  ).get(announceId, seat) as { state: BulletinSeatState; apply_line: string } | null;

  const prevRank = existing ? STATE_RANK[existing.state] : 0;
  const nextRank = STATE_RANK[requestedState];
  const finalState = (nextRank >= prevRank ? requestedState : existing!.state) as BulletinAckState;
  const finalApply = applyLine ?? (existing?.apply_line ? existing.apply_line : '');
  const updated = existing === null || finalState !== existing.state || finalApply !== existing.apply_line;

  if (updated) {
    store.db.query(
      `INSERT INTO msg_bulletin_acks(announce_id, seat, state, apply_line, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(announce_id, seat) DO UPDATE SET
         state = excluded.state,
         apply_line = excluded.apply_line,
         updated_at = excluded.updated_at`,
    ).run(announceId, seat, finalState, finalApply, now.toISOString());

    if (finalState === 'delivered') {
      recordAnnounceEvent(store.db, { announceId, seat, event: 'delivered', messageId: header.messageId }, () => now);
    } else if (finalState === 'seen' || finalState === 'acked') {
      recordAnnounceEvent(store.db, { announceId, seat, event: 'turn', detail: finalState, messageId: header.messageId }, () => now);
    } else if (finalState === 'applied' && finalApply) {
      recordAnnounceEvent(store.db, { announceId, seat, event: 'applied', detail: finalApply, messageId: header.messageId }, () => now);
    }

    try {
      debug.log('msg', 'bulletin.acked', { announceId, seat, state: finalState, hasApply: Boolean(finalApply) });
    } catch { /* fail-open observability */ }
  }

  return {
    announceId,
    messageId: header.messageId,
    seat,
    state: finalState,
    applyLine: finalApply || null,
    updated,
  };
}

export interface BulletinAckRow {
  readonly seat: string;
  readonly state: BulletinSeatState;
  readonly applyLine: string | null;
  readonly updatedAt: string | null;
}

export interface BulletinAckLedger {
  readonly announceId: string;
  readonly messageId: number;
  readonly sender: string;
  readonly scope: AnnounceScope;
  readonly createdAt: string;
  readonly targets: readonly string[];
  readonly rows: readonly BulletinAckRow[];
  readonly counts: Readonly<Record<BulletinSeatState, number>>;
  readonly ackedSeats: readonly string[];
  readonly pendingSeats: readonly string[];
  readonly allAcked: boolean;
}

const hasTable = (db: Database, name: string): boolean =>
  db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== null;

/** Read the per-seat ack ledger for a 1:N bulletin (or null when the announce is not in the ledger). */
export function readBulletinAckLedger(
  db: Database,
  announceId: string,
  opts: { readonly fallbackSeats?: readonly string[] } = {},
): BulletinAckLedger | null {
  const header = findBulletinHeader(db, announceId);
  if (header === null) return null;

  const ackRows = db.query(
    'SELECT seat, state, apply_line, updated_at FROM msg_bulletin_acks WHERE announce_id = ?',
  ).all(announceId) as Array<{ seat: string; state: BulletinSeatState; apply_line: string; updated_at: string }>;
  const bySeat = new Map<string, { state: BulletinSeatState; applyLine: string | null; updatedAt: string | null }>();
  for (const r of ackRows) {
    bySeat.set(canonicalSeatId(r.seat), {
      state: r.state,
      applyLine: r.apply_line || null,
      updatedAt: r.updated_at || null,
    });
  }

  // Merge any direct message acks for compatibility when seats used `eln msg ack <msgId>`.
  if (hasTable(db, 'msg_message_acks')) {
    const msgAcks = db.query(
      'SELECT recipient, status FROM msg_message_acks WHERE message_id = ?',
    ).all(header.messageId) as Array<{ recipient: string; status: string }>;
    for (const ma of msgAcks) {
      const seat = canonicalSeatId(ma.recipient);
      const cur = bySeat.get(seat);
      if (!cur || STATE_RANK[cur.state] < STATE_RANK.acked) {
        bySeat.set(seat, { state: 'acked', applyLine: cur?.applyLine ?? null, updatedAt: cur?.updatedAt ?? null });
      }
    }
  }

  const targetList = header.targets.length > 0
    ? [...header.targets]
    : [...new Set([
      ...(opts.fallbackSeats ?? []).map((s) => canonicalSeatId(s)).filter((s) => s !== header.sender),
      ...bySeat.keys(),
    ])];

  // Include any seat that acked even if not pre-listed.
  for (const seat of bySeat.keys()) {
    if (!targetList.includes(seat)) targetList.push(seat);
  }
  targetList.sort();

  const counts: Record<BulletinSeatState, number> = {
    pending: 0,
    delivered: 0,
    seen: 0,
    acked: 0,
    applied: 0,
  };
  const rows: BulletinAckRow[] = [];
  const ackedSeats: string[] = [];
  const pendingSeats: string[] = [];

  for (const seat of targetList) {
    const rec = bySeat.get(seat);
    const state: BulletinSeatState = rec?.state ?? 'pending';
    counts[state] += 1;
    rows.push({
      seat,
      state,
      applyLine: rec?.applyLine ?? null,
      updatedAt: rec?.updatedAt ?? null,
    });
    if (STATE_RANK[state] >= STATE_RANK.acked) ackedSeats.push(seat);
    else pendingSeats.push(seat);
  }

  return {
    announceId: header.announceId,
    messageId: header.messageId,
    sender: header.sender,
    scope: header.scope,
    createdAt: header.createdAt,
    targets: targetList,
    rows,
    counts,
    ackedSeats,
    pendingSeats,
    allAcked: targetList.length > 0 && pendingSeats.length === 0,
  };
}

export function formatBulletinAckLedger(ledger: BulletinAckLedger): string[] {
  const summary = `pending=${ledger.counts.pending} delivered=${ledger.counts.delivered} seen=${ledger.counts.seen} acked=${ledger.counts.acked} applied=${ledger.counts.applied}`;
  const lines = [
    `bulletin ${ledger.announceId} (#${ledger.messageId}) · scope ${ledger.scope} · from ${ledger.sender} · ${ledger.ackedSeats.length}/${ledger.targets.length} acked (${summary})`,
  ];
  for (const row of ledger.rows) {
    const detail = [
      row.applyLine ? `적용: ${row.applyLine}` : '',
      row.updatedAt ? `at=${row.updatedAt}` : '',
    ].filter(Boolean).join(' · ');
    lines.push(`  ${row.seat.padEnd(10)} ${row.state}${detail ? ` · ${detail}` : ''}`);
  }
  return lines;
}

/** Reserve at most one reminder per unacknowledged target and invoke the existing wake port. */
export async function remindBulletin(
  store: MsgStore, announceId: string,
  wake: (seat: string, messageId: number, sender: string) => Promise<unknown>,
): Promise<string[]> {
  const ledger = readBulletinAckLedger(store.db, normalizeAnnounceId(announceId));
  if (!ledger) throw new Error(`bulletin remind: unknown announce ${announceId}`);
  store.db.exec(`CREATE TABLE IF NOT EXISTS msg_bulletin_reminders (
    announce_id TEXT NOT NULL, seat TEXT NOT NULL, PRIMARY KEY (announce_id, seat)
  )`);
  const reminded: string[] = [];
  for (const seat of ledger.pendingSeats) {
    const claimed = store.db.query(`INSERT OR IGNORE INTO msg_bulletin_reminders(announce_id, seat)
      SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM msg_bulletin_acks
        WHERE announce_id = ? AND seat = ? AND state IN ('acked', 'applied'))`)
      .run(ledger.announceId, seat, ledger.announceId, seat);
    if (!claimed.changes) continue;
    reminded.push(seat);
    await wake(seat, ledger.messageId, ledger.sender);
  }
  return reminded;
}
