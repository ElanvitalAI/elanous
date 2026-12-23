// OP-SIGNAL-OWNER-BATCH: unified liaison-map, routing, and 30-min OP wake batching engine.
// Reads all numeric thresholds and owner lists from graphs/policies/cos-door.yaml (`signal_owner_batch`).
// Preserves existing RNR-ACTION-RIGHTS / AGENT-INBOX-SCHEDULER writer leases untouched while:
//   1) aligning liaison-map (A=COS, subscription assign=DSP, primary owners=TC/DSP/COS/JUDGE-BUTLER) + routing + wake
//   2) holding unresolved decisions at their primary owner (<15m never escalated; >=15m unresolved -> 30m OP batch only)
//   3) sending loop commitment/status directly to ContextBus (0 OP mail) with explicit failure recovery on bus write error
//   4) waking OP immediately ONLY for CEO/P0 (0 non-urgent individual OP turns), deduplicating concurrent bursts,
//      handling missing owners & loop delays, and persisting pending batch + bus recovery state across restarts.
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { busPost, readBus, type BusPostInput } from '../../op-context-bus/bus.js';
import { cosDoorVerdict, readCosDoorPolicy, type CosDoorPolicy, type SignalOwnerBatchPolicy } from './cos-door.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const DEFAULT_LIAISON_MAP = resolve(REPO_ROOT, 'graphs/policies/liaison-map.yaml');
const DEFAULT_UPWARD_MAIL = resolve(REPO_ROOT, 'graphs/policies/upward-mail.yaml');
const DEFAULT_STEWARD_MAIL = resolve(REPO_ROOT, 'src/kit/mail-route/steward-mail.yaml');
const msPerMinute = 60_000;
const msPerHour = 3_600_000;

export interface FourRuleAlignmentResult {
  readonly ok: boolean;
  readonly rules: {
    readonly ownersAndResponsibilities: boolean;
    readonly escalate15mBatch30m: boolean;
    readonly loopBusCommitmentStatus: boolean;
    readonly ceoP0ImmediateOnly: boolean;
  };
  readonly issues: readonly string[];
}

interface RawRecord {
  readonly [key: string]: unknown;
}

const asObj = (v: unknown): RawRecord => (v && typeof v === 'object' && !Array.isArray(v) ? v as RawRecord : {});
const asUpperList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(x => x.trim().toUpperCase()) : []);
const asLowerList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(x => x.trim().toLowerCase()) : []);

/** Verify that liaison-map.yaml, cos-door.yaml, upward-mail.yaml, and steward-mail.yaml agree on all 4 rules. */
export function checkFourRuleAlignment(paths: {
  readonly cosDoorFile?: string;
  readonly liaisonMapFile?: string;
  readonly upwardMailFile?: string;
  readonly stewardMailFile?: string;
} = {}): FourRuleAlignmentResult {
  const issues: string[] = [];
  const cosDoor = readCosDoorPolicy(paths.cosDoorFile);
  const batch = cosDoor?.signalOwnerBatch;
  if (!cosDoor || !batch) {
    return {
      ok: false,
      rules: {
        ownersAndResponsibilities: false,
        escalate15mBatch30m: false,
        loopBusCommitmentStatus: false,
        ceoP0ImmediateOnly: false,
      },
      issues: ['cos-door.yaml missing valid signal_owner_batch policy'],
    };
  }

  let liaison: RawRecord = {};
  let upward: RawRecord = {};
  let steward: RawRecord = {};
  try { liaison = asObj(parseYaml(readFileSync(paths.liaisonMapFile ?? DEFAULT_LIAISON_MAP, 'utf8'))); } catch (e) { issues.push(`liaison-map unreadable: ${String(e)}`); }
  try { upward = asObj(parseYaml(readFileSync(paths.upwardMailFile ?? DEFAULT_UPWARD_MAIL, 'utf8'))); } catch (e) { issues.push(`upward-mail unreadable: ${String(e)}`); }
  try { steward = asObj(parseYaml(readFileSync(paths.stewardMailFile ?? DEFAULT_STEWARD_MAIL, 'utf8'))); } catch (e) { issues.push(`steward-mail unreadable: ${String(e)}`); }

  // Rule 1: OP 4 responsibilities + A=COS + subscription assign=DSP + primary hand-question owners exist in liaison-map.
  const actors = asObj(liaison.actors);
  const rnrDomains = asObj(asObj(liaison.rnr).domains);
  const opQueueA = String(asObj(rnrDomains['op-대기열']).A ?? '').toUpperCase();
  const opWakeA = String(asObj(rnrDomains['op-깨움']).A ?? '').toUpperCase();
  const assignA = String(asObj(rnrDomains['배정']).A ?? '').toUpperCase();
  const actorAliases = new Set<string>(Object.keys(actors));
  for (const actor of Object.values(actors)) {
    for (const alias of asUpperList(asObj(actor).aliases)) actorAliases.add(alias);
  }
  const missingPrimary = batch.primaryQuestionOwners.filter(owner => !actorAliases.has(owner.toUpperCase()));
  const requiredResp = ['org', 'kpi', 'message_structure', 'rnr'];
  const hasAllResp = requiredResp.every(r => batch.opResponsibilities.includes(r));
  const ownersOk = opQueueA === batch.ownerA
    && opWakeA === batch.ownerA
    && assignA === batch.subscriptionHandAssign
    && missingPrimary.length === 0
    && hasAllResp;
  if (!ownersOk) {
    issues.push(`rule1 mismatch: opQueueA=${opQueueA} opWakeA=${opWakeA} assignA=${assignA} missingPrimary=${missingPrimary.join(',')}`);
  }

  // Rule 2: 15m unresolved escalation -> 30m OP batch, important decisions routed to steward COS.
  const escalateOk = batch.decisionEscalateAfterMin === 15
    && batch.batchWindowMin === 30
    && cosDoor.steward === batch.ownerA
    && cosDoor.importantReasons.has('decision')
    && cosDoor.importantReasons.has('hand');
  if (!escalateOk) {
    issues.push(`rule2 mismatch: escalate=${batch.decisionEscalateAfterMin} batch=${batch.batchWindowMin} steward=${cosDoor.steward}`);
  }

  // Rule 3: loop commitment/status -> bus (upward status_kinds includes status, signal_owner_batch lists commitment+status).
  const upwardStatusKinds = asLowerList(asObj(upward.sub_coordinator).status_kinds);
  const busOk = batch.loopBusKinds.includes('commitment')
    && batch.loopBusKinds.includes('status')
    && upwardStatusKinds.includes('status');
  if (!busOk) {
    issues.push(`rule3 mismatch: loopBusKinds=${batch.loopBusKinds.join(',')} upwardStatus=${upwardStatusKinds.join(',')}`);
  }

  // Rule 4: CEO/P0 immediate only (cos-door urgent_reasons matches immediate_wake_reasons & steward-mail crown+P0).
  const wakeNow = asObj(steward.wakeNow);
  const urgentMatch = batch.immediateWakeReasons.every(r => cosDoor.urgentReasons.has(r))
    && cosDoor.urgentReasons.size === batch.immediateWakeReasons.length;
  const wakeOk = urgentMatch && wakeNow.crown === true && wakeNow.priorityAtLeast === 1;
  if (!wakeOk) {
    issues.push(`rule4 mismatch: urgentMatch=${urgentMatch} crown=${String(wakeNow.crown)} prio=${String(wakeNow.priorityAtLeast)}`);
  }

  return {
    ok: ownersOk && escalateOk && busOk && wakeOk && issues.length === 0,
    rules: {
      ownersAndResponsibilities: ownersOk,
      escalate15mBatch30m: escalateOk,
      loopBusCommitmentStatus: busOk,
      ceoP0ImmediateOnly: wakeOk,
    },
    issues,
  };
}

export type SignalKind =
  | 'ceo'
  | 'p0'
  | 'hand_question'
  | 'decision'
  | 'loop_commitment'
  | 'loop_status'
  | 'routine';

export interface IncomingSignal {
  readonly id: string;
  readonly kind: SignalKind;
  readonly from: string;
  readonly targetOwner?: string | null;
  readonly correlationKey?: string;
  readonly body: string;
  readonly owner?: string;
  readonly doneWhen?: string;
  readonly existingWriter?: { readonly cell: string; readonly seat: string };
}

export interface SignalRouteResult {
  readonly signalId: string;
  readonly action: 'op_immediate' | 'owner_routed' | 'owner_fallback' | 'bus_posted' | 'bus_deferred_retry' | 'deduplicated';
  readonly target: string;
  readonly wokeOp: boolean;
  readonly error?: string;
}

export interface FlushBatchResult {
  readonly escalatedCount: number;
  readonly batchFlushed: boolean;
  readonly flushedIds: readonly string[];
  readonly busRecoveredCount: number;
  readonly loopDelayObserved: boolean;
}

export interface OpSignalWindowKpi {
  readonly windowMs: number;
  readonly opInboundCount: number;
  readonly opInboundPerHour: number;
  readonly mailTriggerTurns: number;
  readonly allTurns: number;
  readonly mailTriggerTurnRatio: number;
  readonly targets: {
    readonly opInboundPerHourMax: number;
    readonly mailTriggerTurnRatioMax: number;
  };
  readonly ceoBaseline: {
    readonly source: 'CEO제시 기준선';
    readonly opInboundPerHour: number;
    readonly mailTriggerTurnRatio: number;
  };
  readonly meetsTargets: boolean;
}

export interface SignalOwnerBatchEngineOptions {
  readonly dbPath: string;
  readonly busStateRoot: string;
  readonly policy?: CosDoorPolicy;
  readonly busSpace?: string;
  readonly nowMs: () => number;
  readonly stewardAgeMs?: () => number | null;
  readonly busWriter?: (stateRoot: string, input: BusPostInput, opts: { space: string; now: number }) => void;
}

/** Durable SQLite-backed coordinator for OP-SIGNAL-OWNER-BATCH with synthetic clock & fault injection support. */
export class SignalOwnerBatchEngine {
  private readonly db: Database;
  private readonly policy: CosDoorPolicy;
  private readonly batch: SignalOwnerBatchPolicy;
  private readonly busStateRoot: string;
  private readonly busSpace: string;
  private readonly nowMs: () => number;
  private readonly stewardAgeMs: () => number | null;
  private readonly busWriter: (stateRoot: string, input: BusPostInput, opts: { space: string; now: number }) => void;
  private readonly primaryOwnerSet: ReadonlySet<string>;

  constructor(opts: SignalOwnerBatchEngineOptions) {
    const policy = opts.policy ?? readCosDoorPolicy();
    if (!policy || !policy.signalOwnerBatch) {
      throw new Error('OP-SIGNAL-OWNER-BATCH requires cos-door.yaml with signal_owner_batch');
    }
    this.policy = policy;
    this.batch = policy.signalOwnerBatch;
    this.primaryOwnerSet = new Set(this.batch.primaryQuestionOwners);
    this.busStateRoot = opts.busStateRoot;
    this.busSpace = opts.busSpace ?? policy.seat;
    this.nowMs = opts.nowMs;
    this.stewardAgeMs = opts.stewardAgeMs ?? (() => 0);
    this.busWriter = opts.busWriter ?? ((root, input, bo) => {
      const res = busPost(root, input, bo);
      if (!res) throw new Error('busPost returned empty');
    });

    mkdirSync(dirname(opts.dbPath), { recursive: true });
    this.db = new Database(opts.dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS decisions (
        dedupe_key TEXT PRIMARY KEY,
        signal_id TEXT NOT NULL,
        owner TEXT NOT NULL,
        sender TEXT NOT NULL,
        body TEXT NOT NULL,
        created_ms INTEGER NOT NULL,
        resolved_ms INTEGER,
        escalated_ms INTEGER,
        flushed_ms INTEGER,
        duplicate_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS op_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        at_ms INTEGER NOT NULL,
        event_kind TEXT NOT NULL,
        signal_id TEXT NOT NULL,
        woke_op INTEGER NOT NULL,
        detail TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS writer_leases (
        cell TEXT PRIMARY KEY,
        seat TEXT NOT NULL,
        preserved_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bus_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        signal_id TEXT NOT NULL,
        bus_type TEXT NOT NULL,
        sender TEXT NOT NULL,
        body TEXT NOT NULL,
        owner TEXT,
        done_when TEXT,
        dedupe_key TEXT,
        created_ms INTEGER NOT NULL,
        delivered_ms INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    this.db.query('INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)').run('last_batch_flush_ms', String(this.nowMs()));
  }

  close(): void {
    this.db.close();
  }

  /** Record or assert preservation of an existing cell writer lease (e.g. RNR-ACTION-RIGHTS, AGENT-INBOX-SCHEDULER). */
  preserveWriter(cell: string, seat: string): void {
    this.db.query('INSERT OR IGNORE INTO writer_leases(cell, seat, preserved_at_ms) VALUES (?, ?, ?)').run(cell, seat, this.nowMs());
  }

  listWriters(): Readonly<Record<string, string>> {
    const rows = this.db.query('SELECT cell, seat FROM writer_leases ORDER BY cell').all() as Array<{ cell: string; seat: string }>;
    return Object.fromEntries(rows.map(r => [r.cell, r.seat]));
  }

  /** Mark a tracked decision resolved before the 15-min escalation threshold. */
  resolveDecision(correlationKey: string): boolean {
    const res = this.db.query('UPDATE decisions SET resolved_ms = ? WHERE dedupe_key = ? AND resolved_ms IS NULL').run(this.nowMs(), correlationKey);
    return res.changes !== 0;
  }

  /** Process one incoming signal under the 4-rule contract. */
  ingest(signal: IncomingSignal): SignalRouteResult {
    const now = this.nowMs();
    if (signal.existingWriter) {
      this.preserveWriter(signal.existingWriter.cell, signal.existingWriter.seat);
    }

    // Rule 4: CEO / P0 -> immediate OP wake via real cosDoorVerdict pass-through.
    if (signal.kind === 'ceo' || signal.kind === 'p0') {
      const reason = signal.kind === 'ceo' ? 'crown' : 'p0';
      const verdict = cosDoorVerdict(this.policy, { from: signal.from, to: this.policy.seat, refs: [] }, { verdict: 'wake-now', reason }, this.stewardAgeMs());
      // OP-SENDERS-REROUTE (seat_reader: organ): no tab reads OP's box — crown stays at OP (the Director's box) and P0 goes to the
      // OP organ's captain intake at once (COS · door-tier:urgent). Both are an immediate wake of OP (seat or organ).
      const urgentIntake = verdict.action === 'steward' && verdict.tier === 'urgent';
      const woke = verdict.action === 'pass' || urgentIntake;
      const target = urgentIntake ? verdict.to : this.policy.seat;
      this.db.query('INSERT INTO op_events(at_ms, event_kind, signal_id, woke_op, detail) VALUES (?, ?, ?, ?, ?)').run(
        now, `immediate_${reason}`, signal.id, woke ? 1 : 0, signal.body,
      );
      return { signalId: signal.id, action: 'op_immediate', target, wokeOp: woke };
    }

    // Rule 3: loop commitment / status -> ContextBus (zero OP mail, durable retry on write failure).
    if (signal.kind === 'loop_commitment' || signal.kind === 'loop_status') {
      const busType = signal.kind === 'loop_commitment' ? 'commitment' : 'status';
      const key = signal.correlationKey ?? `sig:${signal.id}`;
      const existing = this.db.query('SELECT id, delivered_ms FROM bus_outbox WHERE dedupe_key = ?').get(key) as { id: number; delivered_ms: number | null } | null;
      if (existing) {
        return { signalId: signal.id, action: 'deduplicated', target: `bus:${this.busSpace}`, wokeOp: false };
      }
      const input: BusPostInput = {
        type: busType,
        from: signal.from,
        body: signal.body,
        key,
        ...(busType === 'commitment' ? { owner: signal.owner ?? signal.from, doneWhen: signal.doneWhen ?? 'completed' } : {}),
      };
      try {
        this.busWriter(this.busStateRoot, input, { space: this.busSpace, now });
        this.db.query(
          'INSERT INTO bus_outbox(signal_id, bus_type, sender, body, owner, done_when, dedupe_key, created_ms, delivered_ms, attempts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)',
        ).run(signal.id, busType, signal.from, signal.body, input.owner ?? null, input.doneWhen ?? null, key, now, now);
        return { signalId: signal.id, action: 'bus_posted', target: `bus:${this.busSpace}`, wokeOp: false };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.db.query(
          'INSERT INTO bus_outbox(signal_id, bus_type, sender, body, owner, done_when, dedupe_key, created_ms, delivered_ms, attempts, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)',
        ).run(signal.id, busType, signal.from, signal.body, input.owner ?? null, input.doneWhen ?? null, key, now, message);
        this.db.query('INSERT INTO op_events(at_ms, event_kind, signal_id, woke_op, detail) VALUES (?, ?, ?, 0, ?)').run(
          now, 'bus_write_failure', signal.id, message,
        );
        return { signalId: signal.id, action: 'bus_deferred_retry', target: `bus:${this.busSpace}`, wokeOp: false, error: message };
      }
    }

    // Rule 2 + Rule 1: hand questions & routine signals -> primary owner (TC/DSP/COS/JUDGE-BUTLER) or fallback owner; never wake OP.
    const requested = signal.targetOwner?.trim().toUpperCase() ?? '';
    const hasPrimary = requested !== '' && this.primaryOwnerSet.has(requested);
    const assignedOwner = hasPrimary ? requested : this.batch.fallbackOwner;

    if (signal.kind === 'hand_question' || signal.kind === 'routine') {
      const verdict = cosDoorVerdict(
        this.policy,
        { from: signal.from, to: this.policy.seat, refs: [] },
        { verdict: 'digest', reason: 'info' },
        this.stewardAgeMs(),
      );
      const target = hasPrimary ? assignedOwner : (verdict.action === 'steward' ? verdict.to : this.batch.fallbackOwner);
      this.db.query('INSERT INTO op_events(at_ms, event_kind, signal_id, woke_op, detail) VALUES (?, ?, ?, 0, ?)').run(
        now, hasPrimary ? 'owner_routed' : 'owner_fallback', signal.id, `${signal.from}->${target}`,
      );
      return {
        signalId: signal.id,
        action: hasPrimary ? 'owner_routed' : 'owner_fallback',
        target,
        wokeOp: false,
      };
    }

    // Unresolved decisions: deduplicate by correlationKey, hold at owner until >=15m unresolved, then 30m OP batch only.
    const dedupeKey = signal.correlationKey ?? `${assignedOwner}:${signal.id}`;
    const existing = this.db.query('SELECT dedupe_key FROM decisions WHERE dedupe_key = ?').get(dedupeKey) as { dedupe_key: string } | null;
    if (existing) {
      this.db.query('UPDATE decisions SET duplicate_count = duplicate_count + 1 WHERE dedupe_key = ?').run(dedupeKey);
      this.db.query('INSERT INTO op_events(at_ms, event_kind, signal_id, woke_op, detail) VALUES (?, ?, ?, 0, ?)').run(
        now, 'decision_deduplicated', signal.id, dedupeKey,
      );
      return { signalId: signal.id, action: 'deduplicated', target: assignedOwner, wokeOp: false };
    }

    this.db.query(
      'INSERT INTO decisions(dedupe_key, signal_id, owner, sender, body, created_ms) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(dedupeKey, signal.id, assignedOwner, signal.from, signal.body, now);
    this.db.query('INSERT INTO op_events(at_ms, event_kind, signal_id, woke_op, detail) VALUES (?, ?, ?, 0, ?)').run(
      now, hasPrimary ? 'decision_held_owner' : 'decision_held_fallback', signal.id, `${assignedOwner}:${dedupeKey}`,
    );
    return {
      signalId: signal.id,
      action: hasPrimary ? 'owner_routed' : 'owner_fallback',
      target: assignedOwner,
      wokeOp: false,
    };
  }

  /** Advance sweep at synthetic clock `nowMs()`: escalate >=15m unresolved decisions, flush 30m OP batch, retry failed bus writes. */
  sweep(): FlushBatchResult {
    const now = this.nowMs();
    const age = this.stewardAgeMs();
    const loopDelayObserved = age === null || age > this.policy.staleAfterMs;
    if (loopDelayObserved) {
      this.db.query('INSERT INTO op_events(at_ms, event_kind, signal_id, woke_op, detail) VALUES (?, ?, ?, 0, ?)').run(
        now, 'loop_delay_observed', 'sweep', age === null ? 'unknown' : `stale_ms:${age}`,
      );
    }

    // Retry pending failed bus writes so no commitment/status is lost.
    const pendingBus = this.db.query('SELECT * FROM bus_outbox WHERE delivered_ms IS NULL ORDER BY id').all() as Array<{
      id: number; signal_id: string; bus_type: 'commitment' | 'status'; sender: string; body: string;
      owner: string | null; done_when: string | null; dedupe_key: string | null;
    }>;
    let busRecoveredCount = 0;
    for (const row of pendingBus) {
      try {
        this.busWriter(this.busStateRoot, {
          type: row.bus_type,
          from: row.sender,
          body: row.body,
          ...(row.dedupe_key ? { key: row.dedupe_key } : {}),
          ...(row.bus_type === 'commitment' ? { owner: row.owner ?? row.sender, doneWhen: row.done_when ?? 'completed' } : {}),
        }, { space: this.busSpace, now });
        this.db.query('UPDATE bus_outbox SET delivered_ms = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?').run(now, row.id);
        this.db.query('INSERT INTO op_events(at_ms, event_kind, signal_id, woke_op, detail) VALUES (?, ?, ?, 0, ?)').run(
          now, 'bus_write_recovered', row.signal_id, `outbox:${row.id}`,
        );
        busRecoveredCount++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.db.query('UPDATE bus_outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?').run(message, row.id);
      }
    }

    // Escalate unresolved decisions whose age reached decision_escalate_after_min (15m). Never escalate at 14m.
    const escalateThresholdMs = this.batch.decisionEscalateAfterMin * msPerMinute;
    const eligible = this.db.query(
      'SELECT dedupe_key, signal_id, created_ms FROM decisions WHERE resolved_ms IS NULL AND escalated_ms IS NULL',
    ).all() as Array<{ dedupe_key: string; signal_id: string; created_ms: number }>;
    let escalatedCount = 0;
    for (const row of eligible) {
      if (now - row.created_ms >= escalateThresholdMs) {
        this.db.query('UPDATE decisions SET escalated_ms = ? WHERE dedupe_key = ?').run(now, row.dedupe_key);
        this.db.query('INSERT INTO op_events(at_ms, event_kind, signal_id, woke_op, detail) VALUES (?, ?, ?, 0, ?)').run(
          now, 'decision_escalated_to_batch', row.signal_id, row.dedupe_key,
        );
        escalatedCount++;
      }
    }

    // Flush consolidated 30-min OP batch when batch_window_min elapsed and there are escalated unresolved decisions.
    const lastFlushRow = this.db.query('SELECT value FROM meta WHERE key = ?').get('last_batch_flush_ms') as { value: string } | null;
    const lastFlushMs = lastFlushRow ? Number(lastFlushRow.value) : now;
    const batchWindowMs = this.batch.batchWindowMin * msPerMinute;
    const pendingBatch = this.db.query(
      'SELECT dedupe_key, signal_id FROM decisions WHERE resolved_ms IS NULL AND escalated_ms IS NOT NULL AND flushed_ms IS NULL ORDER BY created_ms',
    ).all() as Array<{ dedupe_key: string; signal_id: string }>;

    const flushedIds: string[] = [];
    let batchFlushed = false;
    if (pendingBatch.length !== 0 && now - lastFlushMs >= batchWindowMs) {
      batchFlushed = true;
      for (const row of pendingBatch) {
        this.db.query('UPDATE decisions SET flushed_ms = ? WHERE dedupe_key = ?').run(now, row.dedupe_key);
        flushedIds.push(row.signal_id);
      }
      this.db.query('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('last_batch_flush_ms', String(now));
      this.db.query('INSERT INTO op_events(at_ms, event_kind, signal_id, woke_op, detail) VALUES (?, ?, ?, 1, ?)').run(
        now, 'op_batch_flush_30m', `batch:${flushedIds.join(',')}`, `count=${flushedIds.length}`,
      );
    }

    return { escalatedCount, batchFlushed, flushedIds, busRecoveredCount, loopDelayObserved };
  }

  /** Snapshot current durable state (decisions, bus outbox, OP wake counts, bus entries). */
  snapshot() {
    const decisions = this.db.query('SELECT * FROM decisions ORDER BY created_ms').all() as Array<{
      dedupe_key: string; signal_id: string; owner: string; created_ms: number;
      resolved_ms: number | null; escalated_ms: number | null; flushed_ms: number | null; duplicate_count: number;
    }>;
    const outbox = this.db.query('SELECT * FROM bus_outbox ORDER BY id').all() as Array<{
      id: number; signal_id: string; bus_type: string; delivered_ms: number | null; attempts: number; last_error: string | null;
    }>;
    const events = this.db.query('SELECT * FROM op_events ORDER BY seq').all() as Array<{
      seq: number; at_ms: number; event_kind: string; signal_id: string; woke_op: number; detail: string;
    }>;
    const busItems = readBus(this.busStateRoot, this.busSpace);
    const immediateWakes = events.filter(e => e.woke_op === 1 && e.event_kind.startsWith('immediate_')).length;
    const batchWakes = events.filter(e => e.woke_op === 1 && e.event_kind === 'op_batch_flush_30m').length;
    const nonUrgentIndividualOpTurns = events.filter(
      e => e.woke_op === 1 && !e.event_kind.startsWith('immediate_') && e.event_kind !== 'op_batch_flush_30m',
    ).length;
    return {
      decisions,
      outbox,
      events,
      busItems,
      writers: this.listWriters(),
      immediateWakes,
      batchWakes,
      nonUrgentIndividualOpTurns,
    };
  }
}

/** Measure OP inbound rate & mail-trigger/all-turn ratio in the same window, explicitly separating CEO baseline values. */
export function measureOpSignalWindowKpi(input: {
  readonly windowMs: number;
  readonly opInboundCount: number;
  readonly mailTriggerTurns: number;
  readonly allTurns: number;
  readonly policy?: SignalOwnerBatchPolicy;
}): OpSignalWindowKpi {
  const policy = input.policy ?? readCosDoorPolicy()?.signalOwnerBatch;
  if (!policy) throw new Error('missing signal_owner_batch policy');
  if (!Number.isFinite(input.windowMs) || input.windowMs <= 0
    || ![input.opInboundCount, input.mailTriggerTurns, input.allTurns].every(n => Number.isSafeInteger(n) && n >= 0)
    || input.allTurns === 0 || input.mailTriggerTurns > input.allTurns) {
    throw new Error('invalid or insufficient OP signal KPI observations');
  }
  const hours = input.windowMs / msPerHour;
  const rawInboundPerHour = input.opInboundCount / hours;
  const rawTurnRatio = input.mailTriggerTurns / input.allTurns;
  const opInboundPerHour = Number(rawInboundPerHour.toFixed(2));
  const mailTriggerTurnRatio = Number(rawTurnRatio.toFixed(4));
  // Round for display only: a measurement just over a target must not produce a green receipt.
  const meetsTargets = rawInboundPerHour <= policy.kpiTargets.opInboundPerHourMax
    && rawTurnRatio <= policy.kpiTargets.mailTriggerTurnRatioMax;
  return {
    windowMs: input.windowMs,
    opInboundCount: input.opInboundCount,
    opInboundPerHour,
    mailTriggerTurns: input.mailTriggerTurns,
    allTurns: input.allTurns,
    mailTriggerTurnRatio,
    targets: { ...policy.kpiTargets },
    ceoBaseline: {
      source: 'CEO제시 기준선',
      opInboundPerHour: policy.ceoBaselines.opInboundPerHour,
      mailTriggerTurnRatio: policy.ceoBaselines.mailTriggerTurnRatio,
    },
    meetsTargets,
  };
}
