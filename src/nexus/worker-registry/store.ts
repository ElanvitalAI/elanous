// NEXUS · worker registry store — DRAFT, 정식 구현 아님 (OP #95243 / TC #95249)
//
// 원장 = sqlite(WAL). 단일 쓰기 규칙(D8): nexus 프로세스만 쓴다.
// watch 사건 흐름: appendEvent 가 watch emitter 로 배달 + worker_watch 표에
// append(재접속 replay 용). SSE 골격은 api.ts, WS 는 후속 PR.

import { Database } from 'bun:sqlite';
import { mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { isTailnetOrLoopback } from '../../els/hosts.js';
import { debug } from '../../debug/log.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { recordWorldEvents } from '../../resource-ledger/resource-ledger.js';
import type { WorldView } from '../../resource-ledger/world-registry.js';
import { isDamaged, isSettling, keepLog, logIdentity, lostItsTables, mendWorkerList } from './mend.js';
import { migrateWorkerRegistry } from './schema.js';
import {
  BINDING_KINDS, isWorkerKind, isWorkerRole, isWorkerState,
  type BindingKind, type HostRow, type WorkerKind, type WorkerRole, type WorkerRow,
  type WorkerRegistrySnapshot, type WorkerState, type WorkerWatchEvent,
} from './types.js';
import { foldWorkerWatch, workerWatchToWorldEvents, type WorkerWatchActorMeta } from './world-fold.js';

/** r2 ② TTL 허용 범위 — 1초 이상 24시간 이하. */
export const HEARTBEAT_TTL_MIN_MS = 1_000;
export const HEARTBEAT_TTL_MAX_MS = 86_400_000;
/** r2 ③ 시계 어긋남 허용폭 — 이 안의 미래 aliveAt 은 alive 로 인정(fail-closed 기준). */
export const MAX_CLOCK_SKEW_MS = 300_000;
/** r2 ③ — 스냅샷 최대 신선도 계약값. 이후 소비자는 스냅샷을 신선하지 않다고 간주. */
export const MAX_SNAPSHOT_FRESHNESS_MS = 30_000;

export interface RegisterWorkerInput {
  readonly id: string;
  readonly kind: WorkerKind;
  readonly goal?: string;
  readonly command?: string;
  readonly host?: string;
  readonly parent?: string;
  readonly fanout?: string;
  readonly owner?: string;
  readonly budget?: string;
  readonly isolation?: string;
  readonly role?: WorkerRole;
  readonly siblings?: readonly string[];
  readonly children?: readonly string[];
  readonly costMs?: number;
  readonly latencyMs?: number;
  readonly risk?: string;
  readonly bindings?: readonly BindingKind[];
  readonly capabilities?: Readonly<Record<string, unknown>>;
  readonly desiredState?: WorkerState;
  readonly paneId?: string;
  readonly eventId?: string;
}

export interface UpsertHostInput {
  readonly name: string;
  /** r2 — 인증 host principal. 달라진 principal 은 generation 회전(+1)을 일으킨다. */
  readonly principal?: string;
  readonly elsEndpoint?: string;
  readonly elsVersionSha?: string;
  readonly heartbeatTtlMs?: number;
}

type WatchListener = (event: WorkerWatchEvent) => void;

interface Emitter {
  subscribe(listener: WatchListener): () => void;
  emit(event: WorkerWatchEvent): void;
}

export function createWatchEmitter(): Emitter {
  const listeners = new Set<WatchListener>();
  return {
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    emit(event) { for (const listener of listeners) { try { listener(event); } catch { /* delivery is best effort after commit */ } } },
  };
}

function nowIso(now: () => Date = () => new Date()): string {
  return now().toISOString();
}

function validateBindings(bindings: readonly BindingKind[]): string | null {
  for (const binding of bindings) {
    if (!(BINDING_KINDS as readonly string[]).includes(binding)) return `bad binding: ${binding}`;
  }
  return null;
}

/** 엘라누스 규칙: elsEndpoint 는 tailnet/loopback origin 만. 공중망 URL 은 거절.
 *  r2 ① — userinfo(username·password)·query(search)·hash(fragment) 도 전부 거절: origin 만. */
export function validateElsEndpoint(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'not http(s)';
    if (url.username !== '' || url.password !== '') return 'no userinfo in endpoint';
    if (url.search !== '') return 'no query string in endpoint';
    if (url.hash !== '') return 'no fragment in endpoint';
    if (url.pathname !== '/' && url.pathname !== '') return 'must be an origin';
    if (!isTailnetOrLoopback(url.hostname)) return 'not a tailnet/loopback origin';
    return null;
  } catch {
    return 'not a URL';
  }
}

/** Lets go of a connection whose log was removed under it. The last connection that closes writes its log into the list, and this log is outdated:
 *  so it closes only while a second connection of this process holds the list, and then SQLite writes nothing. */
function letGo(cutOff: Database, holding: Database): void {
  holding.query('SELECT 1 FROM workers LIMIT 1').get();
  try { cutOff.close(true); } catch { cutOff.close(); }
}

export class WorkerRegistryStore {
  db: Database;
  /** What this process put into the list and has not ended: it goes back in when the list was begun anew. */
  private readonly own = new Map<string, { readonly input: RegisterWorkerInput; readonly generation: number; state: WorkerState; pid?: number }>();
  private log = '';
  private anew: string | null = null;
  private readonly emitter = createWatchEmitter();
  private pending: WorkerWatchEvent[] | null = null;
  private readonly delivery: WorkerWatchEvent[] = [];
  private delivering = false;

  private atomic<T>(fn: () => T): T {
    if (this.pending) throw new Error('reentrant mutation not allowed');
    if (this.db.inTransaction) throw new Error('outer transaction not allowed');
    let pending: WorkerWatchEvent[] = [];
    const write = (): T => {
      this.pending = pending = [];
      try { return this.db.transaction(fn).immediate(); } finally { this.pending = null; }
    };
    let result: T;
    for (let left = 5; ; left--) {
      try { this.current(); result = write(); break; } catch (error) {
        // A damaged list starts anew (mend.ts), and the write that found it is done again. While another process empties the list, the tables are missing
        // or half gone for a moment more than once, so this is not a single second try.
        if (left === 0 || (!isDamaged(error) && !lostItsTables(error))) throw error;
        if (isDamaged(error)) mendWorkerList(this.dbPath, error);
        try { migrateWorkerRegistry(this.db); } catch (again) { if (!isDamaged(again) && !lostItsTables(again)) throw again; }
      }
    }
    if (this.worldLedgerPath && pending.length) {
      const worldEvents = workerWatchToWorldEvents(pending, this.workerMetaMap(pending));
      if (worldEvents.length) recordWorldEvents(worldEvents, this.worldLedgerPath);
    }
    this.delivery.push(...pending);
    if (!this.delivering) {
      this.delivering = true;
      try { while (this.delivery.length) this.emitter.emit(this.delivery.shift()!); }
      finally { this.delivering = false; }
    }
    return result;
  }
  private readonly dbPath: string;
  private readonly fileIdentity: string;
  private readonly worldLedgerPath?: string;

  constructor(dbPath: string, private readonly now: () => Date = () => new Date(), opts?: { readonly worldLedgerPath?: string }) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.dbPath = dbPath;
    this.worldLedgerPath = opts?.worldLedgerPath;
    this.db = this.open();
    this.fileIdentity = this.watchFileIdentity();
    try { this.anew = this.anewSince(); } catch { /* damaged: the first write finds it */ }
  }

  private open(): Database {
    let db = new Database(this.dbPath);
    const began = Date.now();
    for (let left = 5; ; left--) {
      try { migrateWorkerRegistry(db); break; } catch (error) {
        db.close();
        // Two programs make a new list at the same moment: SQLite refuses one of them at once, without its usual wait.
        if ((error as { code?: unknown }).code === 'SQLITE_BUSY' && Date.now() - began < 2000) { Bun.sleepSync(10); left++; db = new Database(this.dbPath); continue; } // wait-reason: the other program finishes making the list
        if (left === 0 || (!isDamaged(error) && !lostItsTables(error))) throw error;
        if (isDamaged(error)) mendWorkerList(this.dbPath, error);
        db = new Database(this.dbPath);
      }
    }
    keepLog(db);
    this.log = logIdentity(this.dbPath);
    return db;
  }

  close(): void {
    if (!this.cutOff()) { this.db.close(); return; }
    const cutOff = this.db;
    this.db = this.open();
    letGo(cutOff, this.db);
    this.db.close();
  }

  /** The list is still this file, but its log is not the one this connection writes. */
  private cutOff(): boolean {
    try { return this.watchFileIdentity() === this.fileIdentity && logIdentity(this.dbPath) !== this.log; } catch { return false; } // the whole list is gone: nothing to spoil
  }

  private anewSince(): string | null {
    return (this.db.query('SELECT MAX(at) AS at FROM worker_list_anew').get() as { at: string | null }).at;
  }

  /** The list was emptied a short while ago: a worker of another process that is not in it may still run. */
  settling(): boolean { return isSettling(this.anewSince(), this.now().getTime()); }

  /** Before each use: is this still the list everybody writes, and are our own workers in it?
   *  · its log was removed by another program (this connection had lost its file locks): what is written here now would reach nobody, and come back as
   *    an old copy over the newer list when this process stops (12-30, two servers). So the list is opened again.
   *  · it was emptied by a repair (mend.ts): «not in the list» must not become «ended» for a worker that runs here. */
  private current(): void {
    if (this.db.inTransaction) return;
    const moved = this.cutOff();
    if (moved) {
      const cutOff = this.db;
      let wait = 5000;
      try { wait = (cutOff.query('PRAGMA busy_timeout').get() as { timeout: number }).timeout; } catch { /* the usual wait */ } // wait-reason: only reads how long the old connection waits
      this.db = this.open();
      letGo(cutOff, this.db);
      this.db.exec(`PRAGMA busy_timeout = ${wait}`); // wait-reason: the new connection waits as long as the old one did
      debug.log('nexus.worker-registry', 'log-removed-reopened', { path: this.dbPath, own: this.own.size }, { level: 'warn' });
    }
    let anew: string | null;
    try { anew = this.anewSince(); } catch (error) {
      if (!lostItsTables(error)) return; // the use itself tells what is wrong
      try { migrateWorkerRegistry(this.db); anew = this.anewSince(); } catch { return; }
    }
    if (!moved && anew === this.anew) return;
    this.anew = anew;
    for (const [id, own] of [...this.own]) {
      if (this.getRow(id)) continue;
      try { this.atomic(() => this.putBack(id, own)); } catch (error) {
        debug.log('nexus.worker-registry', 'own-worker-not-put-back', { id, error: String(error).slice(0, 200) }, { level: 'warn' });
      }
    }
  }

  /** The same worker, not a new one: its generation, state and process stay, or its own lease would be refused. */
  private putBack(id: string, own: { readonly input: RegisterWorkerInput; readonly generation: number; readonly state: WorkerState; readonly pid?: number }): void {
    if (this.getRow(id)) return;
    this.db.query(`INSERT INTO worker_registration_counts (worker_id, count) VALUES (?, ?)
      ON CONFLICT(worker_id) DO UPDATE SET count = excluded.count`).run(id, own.generation - 1);
    this.db.query('DELETE FROM worker_watch WHERE worker_id = ?').run(id);
    this.registerWorkerInTransaction(own.input);
    if (own.pid) this.recordWorkerPid(id, own.generation, own.pid);
    if (own.state !== 'working') this.setActualStateInTransaction(id, own.state);
  }

  private watchFileIdentity(): string {
    if (this.dbPath === ':memory:') return ':memory:';
    const st = statSync(this.dbPath);
    return `${st.dev}:${st.ino}`;
  }

  // Read committed log only; callers must resnapshot on any uncertainty.
  watchNext(seq: number): WorkerWatchEvent | undefined {
    if (this.watchFileIdentity() !== this.fileIdentity) throw new Error('watch database replaced; resnapshot');
    if (this.db.inTransaction) throw new Error('watch unavailable during transaction');
    return this.db.transaction(() => {
      if (seq && !this.db.query('SELECT 1 FROM worker_watch_history WHERE seq = ?').get(seq))
        throw new Error('watch cursor expired; resnapshot');
      const row = this.db.query('SELECT * FROM worker_watch_history WHERE seq > ? ORDER BY seq LIMIT 1').get(seq) as Record<string, unknown> | undefined;
      if (row && (!Number.isSafeInteger(Number(row.seq)) || Number(row.seq) !== seq + 1)) throw new Error('watch history gap; resnapshot');
      return row ? this.toWatchEvent(row) : undefined;
    })();
  }

  // ----- 등록 -----

  registerWorker(input: RegisterWorkerInput): WorkerRow {
    const row = this.atomic(() => this.registerWorkerInTransaction(input));
    this.own.set(row.id, { input, generation: row.generation, state: row.actualState });
    return row;
  }

  private registerWorkerInTransaction(input: RegisterWorkerInput): WorkerRow {
    if (!isWorkerKind(input.kind)) throw new Error(`bad kind: ${input.kind}`);
    if (input.role !== undefined && input.role !== null && !isWorkerRole(input.role)) {
      throw new Error(`bad role: ${input.role}`);
    }
    if (input.bindings) {
      const bad = validateBindings(input.bindings);
      if (bad) throw new Error(bad);
    }
    // r2 — 교차호스트·위조 등록 거부: host 를 주 장하는 worker 는 반드시
    // 살아 있는(폐기되지 않은) worker_hosts 행에 결속되어 있어야 한다.
    if (input.host) {
      const hostRow = this.getHost(input.host);
      if (!hostRow) throw new Error(`unknown host: ${input.host} — worker_hosts 에 먼저 등록하라`);
      if (hostRow.revokedAt) throw new Error(`host revoked: ${input.host} (revokedAt ${hostRow.revokedAt})`);
    }
    // OP #105253 ⓐ — 재등록 소유자 가드: 존재하는 worker id 는 같은 owner(둘 다 null 포함)만
    // 재등록할 수 있다. 다른 owner 의 재등록은 소유/주체 위조이므로 거부(fail-closed).
    const existing = this.db
      .query('-- FU re-register: same-owner only (prevents identity takeover)\n'
        + 'SELECT owner FROM workers WHERE id = ?')
      .get(input.id) as { owner: string | null } | undefined;
    if (existing && (existing.owner ?? null) !== (input.owner ?? null)) {
      throw new Error(`worker ${input.id} already registered by ${existing.owner}`);
    }
    const at = nowIso(this.now);
    // r2 ⑤ — generation: 같은 id 의 'registered' watch 사건 수 + 1. 삭제 후 재등록도
    // watch 원장은 남으므로 항상 새(증가) 세대 번호를 받는다.
    const generation = this.nextGeneration(input.id);
    this.db
      .query(`INSERT INTO workers (id, kind, goal, command, host, parent, fanout, owner, budget, isolation,
              generation, role, siblings_json, children_json, cost_ms, latency_ms, risk,
              capabilities_json, desired_state, actual_state, pane_id, event_id, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'working', ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET generation = excluded.generation,
                capabilities_json = json_remove(workers.capabilities_json, '$.pid'),
                created_at = excluded.created_at, updated_at = excluded.updated_at`)
      .run(input.id, input.kind, input.goal ?? null, input.command ?? null, input.host ?? null,
        input.parent ?? null, input.fanout ?? null, input.owner ?? null, input.budget ?? null,
        input.isolation ?? null,
        generation,
        input.role ?? null,
        input.siblings ? JSON.stringify(input.siblings) : null,
        input.children ? JSON.stringify(input.children) : null,
        input.costMs ?? null, input.latencyMs ?? null, input.risk ?? null,
        input.bindings || input.capabilities
          ? JSON.stringify({
              ...(input.capabilities ?? {}),
              ...(input.bindings ? { bindings: input.bindings } : {}),
            })
          : null,
        input.desiredState ?? null, input.paneId ?? null, input.eventId ?? null, at, at);
    // Same-owner re-registration preserves other capabilities, but not an old process identity.
    const pid = input.capabilities?.pid;
    if (existing && typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0) {
      this.recordWorkerPid(input.id, generation, pid);
    }
    const row = this.getWorker(input.id)!;
    const registered = this.appendEventInTransaction({ workerId: input.id, type: 'registered', paneId: row.paneId, eventId: row.eventId });
    this.db.query('INSERT OR IGNORE INTO worker_watch_active_ranges (worker_id, start_seq) VALUES (?, ?)').run(input.id, registered.seq);
    return row;
  }

  /** Legacy report: state and output must commit together; not an authentication boundary. */
  applyLegacyPaneState(paneId: string, eventId: string | null, state: string): string | null {
    return this.atomic(() => {
      const worker = this.listWorkers().find(row => row.paneId === paneId);
      if (!worker) return null;
      if (!isWorkerState(state)) throw new Error(`bad worker state from els: ${state}`);
      this.setActualStateInTransaction(worker.id, state);
      this.appendEventInTransaction({ workerId: worker.id, type: 'output', paneId, eventId });
      return worker.id;
    });
  }

  recordWorkerPid(id: string, generation: number, pid: number): void {
    this.current();
    const own = this.own.get(id);
    if (own?.generation === generation) own.pid = pid;
    this.db.query("UPDATE workers SET capabilities_json = json_set(coalesce(capabilities_json, '{}'), '$.pid', ?) WHERE id = ? AND generation = ?")
      .run(pid, id, generation);
  }

  /** A worker that holds several goals shows how many run now, so a host at work never reads as idle. A beat (touchWorker) with the count. */
  touchWorkerLoad(id: string, active: number): void {
    this.current();
    this.db.query("UPDATE workers SET updated_at = ?, capabilities_json = json_set(coalesce(capabilities_json, '{}'), '$.active', ?) WHERE id = ?").run(nowIso(this.now), active, id);
  }

  getWorker(id: string): WorkerRow | undefined {
    this.current();
    return this.getRow(id);
  }

  private getRow(id: string): WorkerRow | undefined {
    const row = this.db.query('SELECT * FROM workers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.toWorkerRow(row) : undefined;
  }

  listWorkers(): WorkerRow[] {
    this.current();
    return (this.db.query('SELECT * FROM workers ORDER BY id').all() as Record<string, unknown>[])
      .map((row) => this.toWorkerRow(row));
  }

  /** Start of this generation's current state, excluding repeated same-state reports and heartbeats. */
  stateSince(id: string, state: WorkerState): string | null {
    const row = this.db.query(`SELECT at FROM worker_watch_history
      WHERE worker_id = ? AND (type = 'registered' OR (type = 'state' AND to_state = ? AND from_state IS NOT to_state))
        AND seq >= COALESCE((SELECT MAX(seq) FROM worker_watch_history WHERE worker_id = ? AND type = 'registered'), 0)
        AND EXISTS (SELECT 1 FROM workers WHERE id = ? AND actual_state = ?)
      ORDER BY seq DESC LIMIT 1`).get(id, state, id, id, state) as { at: string } | undefined;
    return row?.at ?? null;
  }

  /** r2 ⑤ — 삭제 + 'stopped' watch 사건. 원장(watch)은 남으므로 재등록 generation 은 계속 증가.
   *  반환 = 해당 행이 있어 삭제되었으면 true. */
  deleteWorker(id: string): boolean {
    this.own.delete(id);
    return this.atomic(() => this.deleteWorkerInTransaction(id));
  }

  private deleteWorkerInTransaction(id: string): boolean {
    const before = this.getWorker(id);
    if (!before) return false;
    if (this.db.query('DELETE FROM workers WHERE id = ?').run(id).changes !== 1) throw new Error('worker changed');
    const stopped = this.appendEventInTransaction({ workerId: id, type: 'stopped',
      fromState: before.actualState, toState: null, paneId: before.paneId, eventId: before.eventId });
    this.db.query(`INSERT INTO worker_watch_finished_ranges (worker_id, start_seq, end_seq)
      SELECT worker_id, start_seq, ? FROM worker_watch_active_ranges WHERE worker_id = ?`).run(stopped.seq, id);
    this.db.query('DELETE FROM worker_watch_active_ranges WHERE worker_id = ?').run(id);
    return true;
  }

  /** r2 ⑤ — generation count: live 'registered' watch rows + pruned registration count + 1. */
  private nextGeneration(id: string): number {
    const live = this.db
      .query(`SELECT COUNT(*) AS c FROM worker_watch WHERE worker_id = ? AND type = 'registered'`)
      .get(id) as { c: number };
    const pruned = this.db
      .query(`SELECT count FROM worker_registration_counts WHERE worker_id = ?`)
      .get(id) as { count: number } | undefined;
    return Number(live.c) + Number(pruned?.count ?? 0) + 1;
  }

  /**
   * Move old, proven finished-worker rows out of the live table, preserving replay in the archive.
   * Legacy rows without a recorded completion range stay live: arbitrary appendEvent rows cannot prove completion.
   * Keep MAX(seq) live and preserve pruned registration counts for generation numbering.
   */
  pruneWatch(opts?: { readonly retentionMs?: number; readonly stateRoot?: string }): number {
    const retentionMs = opts?.retentionMs !== undefined
      ? opts.retentionMs
      : opsNumber('els-worker-ledger.yaml#watch_keep_hours', opts?.stateRoot) * 3_600_000;
    if (!Number.isFinite(retentionMs) || retentionMs < 0) {
      throw new Error(`bad watch retentionMs: ${retentionMs}`);
    }
    const cutoffIso = new Date(this.now().getTime() - retentionMs).toISOString();
    return this.atomic(() => {
      const maxRow = this.db.query('SELECT MAX(seq) AS m FROM worker_watch').get() as { m: number | null };
      if (maxRow.m == null) return 0;
      const maxSeq = Number(maxRow.m);
      const where = `at < ? AND seq < ?
        AND NOT EXISTS (SELECT 1 FROM workers w WHERE w.id = worker_watch.worker_id)
        AND worker_id NOT LIKE 'host:%'
        AND EXISTS (SELECT 1 FROM worker_watch_finished_ranges r WHERE r.worker_id = worker_watch.worker_id
          AND worker_watch.seq BETWEEN r.start_seq AND r.end_seq)`;
      this.db.query(`INSERT INTO worker_registration_counts (worker_id, count)
        SELECT worker_id, COUNT(*) FROM worker_watch
        WHERE type = 'registered' AND ${where}
        GROUP BY worker_id
        ON CONFLICT(worker_id) DO UPDATE SET count = worker_registration_counts.count + excluded.count`)
        .run(cutoffIso, maxSeq);
      this.db.query(`INSERT INTO worker_watch_archive (seq, worker_id, type, from_state, to_state, pane_id, event_id, detail, at)
        SELECT seq, worker_id, type, from_state, to_state, pane_id, event_id, detail, at FROM worker_watch WHERE ${where}`).run(cutoffIso, maxSeq);
      return this.db.query(`DELETE FROM worker_watch WHERE ${where}`).run(cutoffIso, maxSeq).changes;
    });
  }

  /** r2 ③ — 완전 스냅샷: 비페이징 전체 투영 + revision 와이어.
   *  원자성: 읽기 트랜잭션 하나로 revision·workers·hosts 를 한 시점에 읽는다
   *  (WAL 스냅샷 격리 — 트랜잭션 밖이면 세 읽기가 서로 다른 시점을 볼 수 있다).
   *  어느 읽기 하나라도 실패하면 스냅샷 전체가 실패(fail-closed) —
   *  부분 투영은 반환하지 않는다(계약 주석 types.ts 참조). */
  snapshot(): WorkerRegistrySnapshot {
    this.current();
    const readSnapshot = this.db.transaction((): WorkerRegistrySnapshot => ({
      revision: this.currentRevision(),
      at: nowIso(this.now),
      maxFreshnessMs: MAX_SNAPSHOT_FRESHNESS_MS,
      workers: this.listWorkers(),
      hosts: this.listHosts(),
    }));
    return readSnapshot();
  }

  /** 현재 revision = worker_watch 최대 seq(사건이 없으면 0). 쓰기마다 단조 증가. */
  currentRevision(): number {
    const row = this.db.query('SELECT MAX(seq) AS m FROM worker_watch').get() as { m: number | null };
    return row.m == null ? 0 : Number(row.m);
  }

  /** 실제 상태 갱신 — els 보고 경로가 부른다. */
  setActualState(id: string, state: WorkerState, expectedGeneration?: number): WorkerRow | undefined {
    const row = this.atomic(() => this.setActualStateInTransaction(id, state, expectedGeneration)), own = this.own.get(id);
    if (row && own) { if (state === 'done' || state === 'failed') this.own.delete(id); else own.state = state; }
    return row;
  }

  private setActualStateInTransaction(id: string, state: WorkerState, expectedGeneration?: number): WorkerRow | undefined {
    if (!isWorkerState(state)) throw new Error(`bad state: ${state}`);
    const before = this.getWorker(id);
    if (!before || (expectedGeneration !== undefined && before.generation !== expectedGeneration)) return undefined;
    const at = nowIso(this.now);
    if (this.db.query('UPDATE workers SET actual_state = ?, updated_at = ? WHERE id = ?')
      .run(state, at, id).changes !== 1) throw new Error('worker changed');
    this.appendEventInTransaction({ workerId: id, type: 'state', fromState: before.actualState, toState: state,
      paneId: before.paneId, eventId: before.eventId });
    return this.getWorker(id);
  }

  /**
   * WORKER-UNIFY-STALL-DOOR-ONE — the stall decision as ONE conditional write: working ∧ no beat since `cutoffIso` → stalled.
   * A beat from any process that lands first keeps the row working (changes 0 · false); one that lands after finds it stalled.
   * A row already stalled and still silent is claimable again — a stop that never landed (and whose release failed) is retried.
   */
  claimStalled(id: string, cutoffIso: string): boolean {
    return this.atomic(() => {
      const before = this.getWorker(id);
      if (!before) return false;
      if (this.db.query("UPDATE workers SET actual_state = 'stalled', updated_at = updated_at WHERE id = ? AND actual_state IN ('working', 'stalled') AND updated_at < ?")
        .run(id, cutoffIso).changes !== 1) return false;
      this.appendEventInTransaction({ workerId: id, type: 'state', fromState: before.actualState, toState: 'stalled',
        paneId: before.paneId, eventId: before.eventId });
      return true;
    });
  }

  /** STALL-DOOR-CROSS-PROCESS-2 — a remote requester leaves one pending row. The owner process acks it. */
  enqueueRemoteStop(id: string, who: string, reason: string, guard?: (row: WorkerRow) => boolean): { readonly state: 'pending' | 'stopped'; readonly createdAt: string } | null {
    return this.atomic(() => {
      const row = this.getWorker(id);
      if (!row || row.actualState === 'done' || row.actualState === 'failed') return null;
      if (guard && !guard(row)) return null;
      const existing = this.db.query('SELECT state, created_at AS createdAt FROM worker_stop_requests WHERE worker_id = ?')
        .get(id) as { state: 'pending' | 'stopped'; createdAt: string } | null;
      if (existing) return existing;
      const createdAt = nowIso(this.now);
      this.db.query(`INSERT INTO worker_stop_requests (worker_id, who, reason, state, created_at) VALUES (?, ?, ?, 'pending', ?)`)
        .run(id, who || 'unknown', (reason || 'unspecified').replace(/\s+/g, ' ').slice(0, 240), createdAt);
      return { state: 'pending' as const, createdAt };
    });
  }

  /** The owning process reads its pending remote stops. */
  pendingRemoteStops(): readonly { readonly workerId: string; readonly who: string; readonly reason: string }[] {
    return (this.db.query(`SELECT worker_id, who, reason FROM worker_stop_requests WHERE state = 'pending' ORDER BY created_at`).all() as { worker_id: string; who: string; reason: string }[])
      .map((row) => ({ workerId: row.worker_id, who: row.who, reason: row.reason }));
  }

  /** The owning process records the stopped ack after its local door stops the worker. */
  ackRemoteStop(id: string): boolean {
    return this.atomic(() => this.db.query(`UPDATE worker_stop_requests SET state = 'stopped', acked_at = ? WHERE worker_id = ? AND state = 'pending'`)
      .run(nowIso(this.now), id).changes === 1);
  }

  remoteStopState(id: string): 'pending' | 'stopped' | null {
    const row = this.db.query('SELECT state FROM worker_stop_requests WHERE worker_id = ?').get(id) as { state: 'pending' | 'stopped' } | null;
    return row?.state ?? null;
  }

  /** WORKER-UNIFY-STALL-DOOR-ONE — a stall claim whose stop did not land goes back to working (updated_at kept: the next sweep retries). */
  releaseStalled(id: string): boolean {
    return this.atomic(() => {
      const before = this.getWorker(id);
      if (!before) return false;
      if (this.db.query("UPDATE workers SET actual_state = 'working' WHERE id = ? AND actual_state = 'stalled'").run(id).changes !== 1) return false;
      this.appendEventInTransaction({ workerId: id, type: 'state', fromState: 'stalled', toState: 'working',
        paneId: before.paneId, eventId: before.eventId });
      return true;
    });
  }

  /** SUBAGENT-WIP-INVISIBLE — a live worker's heartbeat: updated_at only (no watch event · like heartbeatHost). */
  touchWorker(id: string): void {
    this.current();
    this.db.query('UPDATE workers SET updated_at = ? WHERE id = ?').run(nowIso(this.now), id);
  }

  /** 원하는 상태 설정(좌석/사람). */
  setDesiredState(id: string, state: WorkerState): WorkerRow | undefined {
    return this.atomic(() => this.setDesiredStateInTransaction(id, state));
  }

  private setDesiredStateInTransaction(id: string, state: WorkerState): WorkerRow | undefined {
    if (!isWorkerState(state)) throw new Error(`bad state: ${state}`);
    const before = this.getWorker(id);
    if (!before) return undefined;
    if (this.db.query('UPDATE workers SET desired_state = ?, updated_at = ? WHERE id = ?')
      .run(state, nowIso(this.now), id).changes !== 1) throw new Error('worker changed');
    this.appendEventInTransaction({ workerId: id, type: 'steer', fromState: before.desiredState,
      toState: state, paneId: before.paneId, eventId: before.eventId });
    return this.getWorker(id);
  }

  // ----- 호스트 행 계약 (CC-4 기다림: 필드·수명만) -----

  upsertHost(input: UpsertHostInput): HostRow {
    return this.atomic(() => this.upsertHostInTransaction(input));
  }

  private upsertHostInTransaction(input: UpsertHostInput): HostRow {
    if (input.elsEndpoint !== undefined && input.elsEndpoint !== null) {
      const bad = validateElsEndpoint(input.elsEndpoint);
      if (bad) throw new Error(`bad elsEndpoint (${bad}): ${input.elsEndpoint}`);
    }
    // r2 ② — heartbeatTtlMs 는 주어졌으면 양수 정수, 1_000 이상 86_400_000 이하. null 은 허용(등록만 하고 TTL 은 나중).
    if (input.heartbeatTtlMs !== undefined && input.heartbeatTtlMs !== null) {
      const ttl = input.heartbeatTtlMs;
      if (!Number.isInteger(ttl) || ttl < HEARTBEAT_TTL_MIN_MS || ttl > HEARTBEAT_TTL_MAX_MS) {
        throw new Error(`bad heartbeatTtlMs: ${ttl} (must be integer ${HEARTBEAT_TTL_MIN_MS}..${HEARTBEAT_TTL_MAX_MS})`);
      }
    }
    const at = nowIso(this.now);
    // r2 결속 — principal 회전 판정: 기존 행의 principal 과 달라지면 generation +1,
    // 회전 시에만 폐기(revoked_at)가 풀린다(재등록 = 새 principal 세대). 같은 principal 의
    // 재등록은 폐기를 풀지 않는다 — 폐기 해제는 반드시 세대 교체로만.
    const prev = this.db
      .query('SELECT principal, generation FROM worker_hosts WHERE name = ?')
      .get(input.name) as { principal: string | null; generation: number } | undefined;
    const newPrincipal = input.principal ?? null;
    const rotated = prev != null && newPrincipal !== null && (prev.principal ?? null) !== newPrincipal;
    const generation = prev == null ? 1 : rotated ? Number(prev.generation) + 1 : Number(prev.generation);
    this.db.query(`INSERT INTO worker_hosts (name, els_endpoint, els_version_sha, alive_at, heartbeat_ttl_ms,
                                       principal, generation, revoked_at, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(name) DO UPDATE SET
                     -- 새 세대는 새로 제공된 정보만 쓴다. 같은 세대의 생략값은 보존한다.
                     els_endpoint = CASE WHEN excluded.generation > worker_hosts.generation THEN excluded.els_endpoint
                                         ELSE COALESCE(excluded.els_endpoint, worker_hosts.els_endpoint) END,
                     els_version_sha = CASE WHEN excluded.generation > worker_hosts.generation THEN excluded.els_version_sha
                                            ELSE COALESCE(excluded.els_version_sha, worker_hosts.els_version_sha) END,
                     alive_at = excluded.alive_at,
                     heartbeat_ttl_ms = COALESCE(excluded.heartbeat_ttl_ms, worker_hosts.heartbeat_ttl_ms),
                     principal = COALESCE(excluded.principal, worker_hosts.principal),
                     generation = excluded.generation,
                     revoked_at = CASE WHEN excluded.generation > worker_hosts.generation THEN NULL
                                       ELSE worker_hosts.revoked_at END,
                     updated_at = excluded.updated_at`)
      .run(input.name, input.elsEndpoint ?? null, input.elsVersionSha ?? null, at,
        input.heartbeatTtlMs ?? null, newPrincipal, generation,
        prev == null ? null : rotated ? null : (this.getHost(input.name)?.revokedAt ?? null),
        at, at);
    const row = this.db.query('SELECT * FROM worker_hosts WHERE name = ?').get(input.name) as Record<string, unknown>;
    const host = this.toHostRow(row);
    // r2 ② — 모든 쓰기 앞문은 watch 사건: 호스트 upsert(생성·갱신·세대 회전 모두)도
    // 원장에 남고 revision(=MAX seq)을 단조 증가시킨다 — 호스트만 바뀌어도 스냅샷 캐시는 무효화.
    // workerId 규약: `host:<name>`(types.ts WorkerWatchEvent 주석 참조).
    this.appendEventInTransaction({ workerId: `host:${input.name}`, type: 'host-upserted' });
    return host;
  }

  listHosts(): HostRow[] {
    return (this.db.query('SELECT * FROM worker_hosts ORDER BY name').all() as Record<string, unknown>[])
      .map((row) => this.toHostRow(row));
  }

  /** r2 ④ — alive 행만(만료 행은 보존되지만 여기서는 걸러짐). */
  listAliveHosts(): HostRow[] {
    return this.listHosts().filter((host) => host.alive);
  }

  /** r2 — 이름 단일 호스트 행 읽기(alive 계산 포함). 없으면 undefined. */
  getHost(name: string): HostRow | undefined {
    const row = this.db.query('SELECT * FROM worker_hosts WHERE name = ?').get(name) as Record<string, unknown> | undefined;
    return row ? this.toHostRow(row) : undefined;
  }

  /** r2 — 폐기(revocation): revoked_at 을 찍는다. 폐기 행은 alive=false · 등록/박동 거절.
   *  폐기 해제는 같은 이름의 새 principal 등록(세대 회전)으로만 일어난다. 반환 = 갱신된 행.
   *  폐기도 쓰기 앞문 — 실제로 폐기된 경우에만 host-revoked watch 사건을 남긴다
   *  (이미 폐기된 행의 재호출은 멱등: 사건을 중복으로 남기지 않는다). */
  revokeHost(name: string): HostRow | undefined {
    return this.atomic(() => this.revokeHostInTransaction(name));
  }

  private revokeHostInTransaction(name: string): HostRow | undefined {
    const at = nowIso(this.now);
    const result = this.db
      .query('UPDATE worker_hosts SET revoked_at = ?, updated_at = ? WHERE name = ? AND revoked_at IS NULL')
      .run(at, at, name);
    const row = this.getHost(name);
    if (result.changes > 0 && row) {
      this.appendEventInTransaction({ workerId: `host:${name}`, type: 'host-revoked' });
    }
    return row;
  }

  /** heartbeat — aliveAt 를 지금으로. TTL 만료 판정은 isHostAlive.
   *  r2 수명 계약:
   *   - 폐기된 호스트의 박동은 거절(throw) — 오프라인 TTL 만료와 달리 폐기는 영구(재등록 필요).
   *   - expectedGeneration 이 주어졌으면 현재 세대와 같아야 한다 — 이전 세대의 재생(replay) 거절.
   *   - host-bound(r2 ⑧): principal 이 결속된 호스트는 박동마다 "자기" principal 을 내놓아야 한다 —
   *     다른 호스트 자리가 대신 박동하는 교차호스트 쓰기를 거절한다(fail-closed: 결속된 호스트에
   *     principal 없는 박동도 거절). 결속 전(principal 없는 호스트)의 박동은 받되 결속하지 않는다
   *     — 결속은 upsertHost 의 세대 회전으로만 일어난다.
   *  박동은 liveness tick — watch 원장에 사건을 남기지 않고 행의 alive_at 이 원장 기록이 된다
   *  (revision 을 흔들지 않아 스냅샷 캐시가 박동마다 무효화되지 않는다; 신선도는 maxFreshnessMs). */
  heartbeatHost(name: string, opts?: { principal?: string; expectedGeneration?: number }): HostRow | undefined {
    return this.atomic(() => this.heartbeatHostInTransaction(name, opts));
  }

  private heartbeatHostInTransaction(name: string, opts?: { principal?: string; expectedGeneration?: number }): HostRow | undefined {
    const before = this.getHost(name);
    if (!before) return undefined;
    if (before.revokedAt) {
      throw new Error(`host revoked: ${name} (revokedAt ${before.revokedAt}) — 새 principal 로 재등록하라`);
    }
    if (opts?.expectedGeneration != null && opts.expectedGeneration !== before.generation) {
      throw new Error(
        `stale host generation: ${name} expected ${opts.expectedGeneration} actual ${before.generation} — 재생(replay) 거절`);
    }
    if (before.principal != null) {
      if (opts?.principal == null) {
        throw new Error(
          `host principal required: ${name} (bound ${before.principal}) — 결속된 호스트는 자기 principal 로 박동하라`);
      }
      if (opts.principal !== before.principal) {
        throw new Error(
          `host principal mismatch: ${name} bound ${before.principal} got ${opts.principal} — 교차호스트 거부`);
      }
    }
    this.db.query('UPDATE worker_hosts SET alive_at = ?, updated_at = ? WHERE name = ?')
      .run(nowIso(this.now), nowIso(this.now), name);
    return this.getHost(name);
  }

  /** r2 — 스냅샷 신선도 판정: at 로부터 maxFreshnessMs(기본 MAX_SNAPSHOT_FRESHNESS_MS) 안이면 신선.
   *  fail-closed: 파싱 실패·미래 시각(시계 어긋남 허용폭 초과)은 신선하지 않음. */
  isSnapshotFresh(snapshot: Pick<WorkerRegistrySnapshot, 'at' | 'maxFreshnessMs'>): boolean {
    const atMs = Date.parse(snapshot.at);
    if (!Number.isFinite(atMs)) return false;
    const nowMs = this.now().getTime();
    if (atMs > nowMs + MAX_CLOCK_SKEW_MS) return false;
    return nowMs - atMs < (snapshot.maxFreshnessMs ?? MAX_SNAPSHOT_FRESHNESS_MS);
  }

  isHostAlive(host: Pick<HostRow, 'aliveAt' | 'heartbeatTtlMs' | 'revokedAt'>): boolean {
    if (host.revokedAt) return false; // r2 — 폐기는 오프라인 TTL 과 달리 영구: 박동으로 되살지 않는다.
    if (!host.aliveAt || host.heartbeatTtlMs == null) return false;
    const aliveAt = Date.parse(host.aliveAt);
    if (!Number.isFinite(aliveAt)) return false;
    // r2 ② — alive 판정은 주입 시계(this.now)로. 시험 시계로 결정적 만료 검증 가능.
    const nowMs = this.now().getTime();
    // r2 ③ — fail-closed: 미래 aliveAt 은 무효. 단 MAX_CLOCK_SKEW_MS 이내의 미래는 시계 어긋남으로 alive 인정.
    if (aliveAt > nowMs + MAX_CLOCK_SKEW_MS) return false;
    return nowMs - aliveAt < host.heartbeatTtlMs;
  }

  // ----- watch 사건 -----

  appendEvent(input: {
    workerId: string; type: WorkerWatchEvent['type'];
    fromState?: WorkerState | null; toState?: WorkerState | null;
    paneId?: string | null; eventId?: string | null; detail?: string | null;
  }): WorkerWatchEvent {
    return this.atomic(() => this.appendEventInTransaction(input));
  }

  /** Append only while the caller still owns this generation, under the same write lock. */
  appendEventForGeneration(input: {
    workerId: string; generation: number; type: WorkerWatchEvent['type'];
    fromState?: WorkerState | null; toState?: WorkerState | null;
    paneId?: string | null; eventId?: string | null; detail?: string | null;
  }): WorkerWatchEvent | null {
    return this.atomic(() => {
      const current = this.getWorker(input.workerId);
      if (!current || current.generation !== input.generation) return null;
      return this.appendEventInTransaction(input);
    });
  }

  private appendEventInTransaction(input: {
    workerId: string; type: WorkerWatchEvent['type'];
    fromState?: WorkerState | null; toState?: WorkerState | null;
    paneId?: string | null; eventId?: string | null; detail?: string | null;
  }): WorkerWatchEvent {
    const at = nowIso(this.now);
    const result = this.db.query(`INSERT INTO worker_watch (worker_id, type, from_state, to_state, pane_id, event_id, detail, at)
                                  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.workerId, input.type, input.fromState ?? null, input.toState ?? null,
        input.paneId ?? null, input.eventId ?? null, input.detail ?? null, at);
    const event: WorkerWatchEvent = {
      seq: Number(result.lastInsertRowid),
      workerId: input.workerId,
      type: input.type,
      fromState: input.fromState ?? null,
      toState: input.toState ?? null,
      paneId: input.paneId ?? null,
      eventId: input.eventId ?? null,
      ...(input.detail != null ? { detail: input.detail } : {}),
      at,
    };
    this.pending!.push(event);
    return event;
  }

  /** Mission output and tool events can advance while actual_state remains working. */
  lastActivity(id: string, since: string): string | null {
    const hit = this.db.query(`SELECT at FROM worker_watch_history WHERE worker_id = ? AND at >= ?
      AND type IN ('tool', 'output', 'result') ORDER BY seq DESC LIMIT 1`).get(id, since) as { at: string } | null;
    return hit?.at ?? null;
  }

  /** WORKER-UNIFY-STALL-DOOR-ONE — has this worker ever recorded a watch event of this type (indexed by worker_id). */
  hasEvent(workerId: string, type: WorkerWatchEvent['type']): boolean {
    return Boolean(this.db.query('SELECT 1 FROM worker_watch_history WHERE worker_id = ? AND type = ? LIMIT 1').get(workerId, type));
  }

  /** Recent capsule receipts, scoped before limiting; never scan another worker's logs. */
  capsuleEvents(workerId: string, limit: number): WorkerWatchEvent[] {
    return (this.db.query(`SELECT * FROM worker_watch_history WHERE worker_id = ?
      AND seq >= COALESCE((SELECT MAX(seq) FROM worker_watch_history WHERE worker_id = ? AND type = 'registered'), 0)
      ORDER BY seq DESC LIMIT ?`)
      .all(workerId, workerId, limit) as Record<string, unknown>[]).map((row) => this.toWatchEvent(row));
  }

  eventsSince(seq: number): WorkerWatchEvent[] {
    return (this.db.query('SELECT * FROM worker_watch_history WHERE seq > ? ORDER BY seq').all(seq) as Record<string, unknown>[])
      .map((row) => this.toWatchEvent(row));
  }

  private workerMetaMap(events: readonly WorkerWatchEvent[]): Map<string, WorkerWatchActorMeta> {
    const map = new Map<string, WorkerWatchActorMeta>();
    for (const event of events) {
      if (map.has(event.workerId)) continue;
      const worker = this.getWorker(event.workerId);
      if (worker) map.set(event.workerId, worker);
    }
    return map;
  }

  /** Fold the canonical worker_watch log into world-ledger actor rows. */
  foldWorldView(now: Date = this.now()): WorldView {
    const events = this.eventsSince(0);
    return foldWorkerWatch(events, now, this.workerMetaMap(events));
  }

  /** Project worker_watch events after `sinceSeq` to the world ledger JSONL. */
  syncWorldLedger(ledgerPath: string, sinceSeq = 0): number {
    const events = this.eventsSince(sinceSeq);
    const worldEvents = workerWatchToWorldEvents(events, this.workerMetaMap(events));
    if (worldEvents.length) recordWorldEvents(worldEvents, ledgerPath);
    return worldEvents.length;
  }

  subscribe(listener: WatchListener): () => void {
    return this.emitter.subscribe(listener);
  }

  /** Replay committed events after the cursor before delivering live events. */
  subscribeSince(cursor: number, listener: WatchListener): () => void {
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('invalid watch cursor');
    let draining = false;
    const drain = () => {
      if (draining) return;
      draining = true;
      try {
        let event: WorkerWatchEvent | undefined;
        while ((event = this.watchNext(cursor))) {
          cursor = event.seq;
          listener(event);
        }
      } finally { draining = false; }
    };
    const unsubscribe = this.subscribe(drain);
    try {
      drain();
      return unsubscribe;
    } catch (error) {
      unsubscribe();
      throw error;
    }
  }

  // ----- 직렬화 -----

  private toWorkerRow(row: Record<string, unknown>): WorkerRow {
    return {
      id: row.id as string,
      kind: row.kind as WorkerKind,
      goal: (row.goal as string | null) ?? null,
      command: (row.command as string | null) ?? null,
      host: (row.host as string | null) ?? null,
      parent: (row.parent as string | null) ?? null,
      fanout: (row.fanout as string | null) ?? null,
      owner: (row.owner as string | null) ?? null,
      budget: (row.budget as string | null) ?? null,
      isolation: (row.isolation as string | null) ?? null,
      generation: row.generation == null ? 1 : Number(row.generation),
      role: (row.role as WorkerRole | null) ?? null,
      siblingsJson: (row.siblings_json as string | null) ?? null,
      childrenJson: (row.children_json as string | null) ?? null,
      costMs: row.cost_ms == null ? null : Number(row.cost_ms),
      latencyMs: row.latency_ms == null ? null : Number(row.latency_ms),
      risk: (row.risk as string | null) ?? null,
      capabilitiesJson: (row.capabilities_json as string | null) ?? null,
      desiredState: (row.desired_state as WorkerState | null) ?? null,
      actualState: row.actual_state as WorkerState,
      paneId: (row.pane_id as string | null) ?? null,
      eventId: (row.event_id as string | null) ?? null,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  private toHostRow(row: Record<string, unknown>): HostRow {
    const host: Omit<HostRow, 'alive'> = {
      name: row.name as string,
      principal: (row.principal as string | null) ?? null,
      generation: row.generation == null ? 1 : Number(row.generation),
      revokedAt: (row.revoked_at as string | null) ?? null,
      elsEndpoint: (row.els_endpoint as string | null) ?? null,
      // r2 — elsVersionSha 는 자기보고(self-reported)·보존 필드: artifact 증명 아님(TC-H-CC-4 판정 준용).
      elsVersionSha: (row.els_version_sha as string | null) ?? null,
      aliveAt: (row.alive_at as string | null) ?? null,
      heartbeatTtlMs: row.heartbeat_ttl_ms == null ? null : Number(row.heartbeat_ttl_ms),
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
    // r2 ④ — alive 는 계산 필드: 저장 안 하고 읽기 시점에 판정.
    return { ...host, alive: this.isHostAlive(host) };
  }

  private toWatchEvent(row: Record<string, unknown>): WorkerWatchEvent {
    return {
      seq: Number(row.seq),
      workerId: row.worker_id as string,
      type: row.type as WorkerWatchEvent['type'],
      fromState: (row.from_state as WorkerState | null) ?? null,
      toState: (row.to_state as WorkerState | null) ?? null,
      paneId: (row.pane_id as string | null) ?? null,
      eventId: (row.event_id as string | null) ?? null,
      ...(row.detail != null ? { detail: row.detail as string } : {}),
      at: row.at as string,
    };
  }
}
