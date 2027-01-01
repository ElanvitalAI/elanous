// ── LogStore — 통합 로그 패브릭 LF0 적재 백본 (2026-07-13) ──────────────────
//
// 문제: 로그가 6종 싱크(파일 트레일·ring·auth-trace·debug-tap JSONL·tab
// stdout·ops_events.db)로 파편화돼 "전 서피스를 한 번에 조회/tail" 하는 면이
// 없다. adb logcat 급 크로스서피스 관측(레벨·서피스·컴포넌트 필터)을 위해
// 단일 조회 스토어를 신설한다. 설계: 내부 문서 `PLAN-unified-log-fabric-2026-07-13` §LF0.
//
// 원칙:
//   • 파일 트레일이 항상 1순위 — 본 스토어는 조회면. 스토어 실패가 로깅
//     자체를 절대 막지 않는다(fail-soft · ops-log.ts 패턴).
//   • 게이트 의미론 보존 — StoreSink 는 debug.registerSink() 확장점으로
//     꽂혀 FileSink 와 같은 조건의 이벤트만 받는다(trail 기본값에서
//     hot-path 비용 불변).
//   • 자기참조 금지 — 로그 평면 자신의 카테고리(`logs.*`)는 스토어에
//     재진입하지 않는다(debug-bridge acp.* 46k fanout 사건 교훈).
//   • 스키마는 ECS-호환 필드 지향 — 후일 외부 ELK export 무마찰.
//     severity 는 SCHEME(이벤트 접미사) → `level` 컬럼으로 물질화.

import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readlinkSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import { LOG_LEVEL_ORDER, type LogLevel, type LogRecord } from './record.js';
import type { LogSink } from './sink.js';
import { logDiagnostic } from './diagnostic-sink.js';
import { DebugLogBatchQueue, defaultDebugBatchScheduler, type DebugBatchScheduler } from '../../debug/batch-queue.js';

type InstanceIdentityApi = { setInstanceName(name: string | undefined): void; resolveInstanceName(): string };
type TestWriteGuardApi = { assertNotTestWritingOps(path: string, operation: string): void };

function statePathsApi(): { elanousStateRoot(): string } {
  const modulePath: string = '../../autopilot/state-paths.js';
  return require(modulePath) as { elanousStateRoot(): string };
}

function instanceIdentityApi(): InstanceIdentityApi {
  const modulePath: string = '../../instance-identity.js';
  return require(modulePath) as InstanceIdentityApi;
}

function testWriteGuardApi(): TestWriteGuardApi {
  const modulePath: string = '../../instance/test-write-guard.js';
  return require(modulePath) as TestWriteGuardApi;
}

function observeNestAtBoot(): void {
  const modulePath: string = '../../agent/nest-depth.js';
  (require(modulePath) as { observeNestAtBoot(): void }).observeNestAtBoot();
}

/** 스토어 경로 — `ELANOUS_STATE_DIR` 존중(격리 테스트/`nexus run --test` 의
 *  기존 knob 그대로), 기본 `~/.elanous/logs/logs.db`. lazy 함수 — env 를
 *  임포트 시점이 아니라 호출 시점에 읽는다(telegram-test 등이 부팅 전 세팅). */
export function logsDbPath(): string {
  return join(statePathsApi().elanousStateRoot(), 'logs', 'logs.db');
}

// ── 인스턴스 identity (LF7-a · 2026-07-13) ───────────────────────────
//
// 멀티 엘라누스(prod 1 + 폴더별 test N) 운영에서 "이 로그를 누가 남겼나"를
// 레코드에 박제한다. 스토어가 state dir 로 물리 격리돼 있어도, 연합 조회
// (elanous logs --all · PWA 인스턴스 셀렉터)와 로그 공유 시 출처가 필요.
//
// 이름 유도(우선순위):
//   1. setLogInstanceName() — 데몬 부팅이 config(logs.instanceName) 값을
//      주입(user-config 순환 의존 회피 — 본 모듈은 config 를 읽지 않는다).
//   2. ELANOUS_STATE_DIR 미설정 → 'prod'
//   3. state dir 이름이 '.elanous-test' → `test:<부모 폴더명>` (repo 이름)
//   4. 그 외 → `test:<state dir 이름>` (예: telegram-test)

// 인스턴스명 유도는 세션 저장소와 공유한다(같은 격리 경계 = 같은 이름·연합 정합).
// 로직/오버라이드 상태는 `../../instance-identity.ts` 로 일원화(중복 제거) — 아래는
// 로그 도메인 이름을 유지하는 얇은 위임(호출처 무변경).

/** 데몬/러너 부팅 1회 — config 의 logs.instanceName 을 주입. 빈 문자열 무시. */
export function setLogInstanceName(name: string | undefined): void {
  instanceIdentityApi().setInstanceName(name);
}

export function resolveLogInstanceName(): string {
  return instanceIdentityApi().resolveInstanceName();
}

// ── severity — 명시 채널(opts.level) 이 유일 공급원 (OH10 PR-b2 · 2026-07-24) ──
//
// 이전엔 이벤트/카테고리 접미사(`.error`/`.timeout`/`.done` …)로 severity 를
// 유추했으나, 그 규약은 코드와 어긋나고(예: `.return`/`.miss` 누락) "명시가
// 아니라 문자열 관행에 severity 를 싣는다" 는 취약성이 있었다. OH10 수술에서
// `debug.log(cat, ev, data?, { level })` 명시 채널을 신설(PR-a)하고 error/warn
// 사이트를 전수 명시 전환(PR-b1)한 뒤, 본 PR-b2 에서 접미사 유도를 삭제한다.
// 이제 severity 공급원은 **명시 `rec.level` only**, 미명시는 `debug`.
// info 접미사(boot/ready/done 등)는 명시 대상이 아니어서 debug 로 강등되나
// 이는 PLAN 의도(정보손실 아님 — 중요 신호는 B축에서 error/warn 로 승격됨).

export function deriveLogLevel(rec: Pick<LogRecord, 'event' | 'level' | 'category'>): LogLevel {
  return rec.level ?? 'debug';
}

export interface LogStoreRetention {
  /** 보존 일수. 0 이하 = age 정리 안 함. 기본 7. */
  maxAgeDays: number;
  /** DB 상한(MB). 초과 시 오래된 행부터 삭제. 0 이하 = 크기 정리 안 함. 기본 500. */
  maxDbMb: number;
  /** 🩸 LOGS-RETENTION-WINDOW-1(10-10): size-cap floor in hours — the size pass never deletes rows newer than
   *  this; when rows outside the floor are not enough it stops and logs `retention-floor-held`.
   *  0 = legacy behaviour (oldest-first with no floor). Missing = 24. Age pass (`maxAgeDays`) is unaffected. */
  minRetainHours?: number;
}

export const LOG_RETENTION_DEFAULTS: LogStoreRetention = { maxAgeDays: 7, maxDbMb: 500, minRetainHours: 24 };
/** What headquarters writes in three days, measured 12-29 (LOG-SAYS-IT-ONCE): 951 MB a day. Everybody else keeps the defaults above. */
export const HQ_LOG_RETENTION: LogStoreRetention = { maxAgeDays: 7, maxDbMb: 3_000, minRetainHours: 72 };

/** Is this computer the headquarters that its own federation names (the lease holder, else the declaration)? A computer that belongs to none is not. */
function isHeadquartersHere(): boolean {
  const declaration: string = '../../hq/declaration.js', hq: string = '../../hq/hq.js';
  const named = (require(declaration) as { declaredHqHost(): string | null }).declaredHqHost();
  return named !== null && named === (require(hq) as { hqLocalHostName(): string }).hqLocalHostName();
}

/** The defaults, or on headquarters its own; a retention the caller chose itself stays. */
export function retentionHere(asked: LogStoreRetention, isHq: () => boolean = isHeadquartersHere): LogStoreRetention {
  if (asked !== LOG_RETENTION_DEFAULTS) return asked;
  try { return isHq() ? HQ_LOG_RETENTION : asked; }
  catch (error) { logDiagnostic('log-store.retention', 'headquarters-unknown', { reason: error instanceof Error ? error.message : String(error) }); return asked; }
}

/** 스토어 OOM 백스톱 — 정책 상한이 아니다. 정책은 각 경계(HTTP·툴)가 갖는다. */
export const STORE_SAFETY_MAX = 100_000;

/**
 * ⭐ 페이지 커서가 가리키는 행이 이 스토어에 없다 — **조용히 한 쪽을 더 내주지 않는다.**
 * 커서가 딴 인스턴스의 id 이거나(연합), 보존 정리로 사라진 행이면 어떤 결과도 정직하지 않다.
 */
/** Read-only federation waits briefly for a concurrent writer before surfacing an unreadable store. */
export const LOG_STORE_READONLY_BUSY_TIMEOUT_MS = 2_000;
const LOG_STORE_WRITE_BUSY_TIMEOUT_MS = 5_000;
const LOG_STORE_OPEN_BUSY_TIMEOUT_MS = 250;
const LOG_STORE_OPEN_RETRY_DELAYS_MS = [100, 200, 400, 800, 1600] as const;
const LOG_STORE_BUSY_RETRY_MAX_ATTEMPTS = 3;
const LOG_STORE_BUSY_RETRY_BUFFER_MAX_ROWS = 2_000;
type LogStoreInsertRow = { rec: LogRecord; surface: string; instance?: string; federatedId?: string; hostId?: string };
type LogStoreRetryBatch = { rows: LogStoreInsertRow[]; attempts: number; preserveRows: boolean };
const sqliteOpenWait = new Int32Array(new SharedArrayBuffer(4));
let pendingBusyOpenLosses: Array<{ path: string; loss: { store: 'logs'; op: 'open'; waitedMs: number } }> = [];
function sqliteBusy(error: unknown): boolean {
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database is busy/i.test(String(error));
}

function emitInsertBusyLost(data: Record<string, unknown>): void {
  try { process.stderr.write(`[store.sqlite] busy-lost ${JSON.stringify(data)}\n`); } catch { /* diagnostics must not block callers */ }
  try { logDiagnostic('store.sqlite', 'busy-lost', data); } catch { /* diagnostics must not block callers */ }
}

function topCategories(rows: readonly LogStoreInsertRow[]): string[] {
  const counts = new Map<string, number>();
  for (const { rec } of rows) counts.set(rec.category, (counts.get(rec.category) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([category]) => category);
}

export class LogCursorNotFoundError extends Error {
  constructor(public readonly beforeId: number) {
    super(`page cursor row ${beforeId} not found in this store`);
    this.name = 'LogCursorNotFoundError';
  }
}

export interface LogQuery {
  /** 이 레벨 이상만 (LOG_LEVEL_ORDER 기준). */
  minLevel?: LogLevel;
  /** instance 정확 일치(복수 OR) — 연합 조회에서 출처 필터. */
  instances?: string[];
  /** surface 정확 일치(복수 OR). */
  surfaces?: string[];
  /** category prefix 매치(복수 OR) — 'voice' 는 voice.* 전부. */
  categories?: string[];
  /** category 정확 일치(복수 OR) — 자식 category 는 제외. */
  exactCategories?: string[];
  /** event 정확 일치(복수 OR). */
  events?: string[];
  /** event/data/category LIKE 부분 일치. */
  grep?: string;
  /** CLI-only pipe alternation; absent for logs_query literal compatibility. */
  grepAlternation?: boolean;
  /** Exact callId in the structured data payload. */
  trace?: string;
  sessionId?: string;
  /** Trace ownership: explicit row projectId takes precedence over session ownership. */
  projectId?: string;
  projectSessionIds?: readonly string[];
  sinceMs?: number;
  untilMs?: number;
  /** 증분 커서 — id > afterId 를 오름차순으로(SSE 드레인). */
  afterId?: number;
  /**
   * ⭐ **역방향 페이지 커서** — `id < beforeId` 를 최근순으로. 다음 **더 오래된** 한 쪽을 준다.
   *
   * ⛔ 왜 필요한가(2026-07-29 실측): `--limit` 상한이 1000 이고 정렬이 최근순이라
   *   **`--since` 를 아무리 넓혀도 최근 1000건만** 온다. `frame-stall` 전수 조회가
   *   12h·24h·…·168h 어느 창을 걸어도 **정확히 1000행**을 냈고, 그걸 *"7일치"* 로 읽어
   *   **두 트랙이 같은 오독**을 했다. 창을 넓히는 것으로는 과거로 못 간다.
   * ⛔⭐ **`id` 단독으로 자르지 않는다**(2026-07-29 라이브 실측이 초판을 반증했다).
   *   정렬이 `ts_ms DESC, id DESC` 인데 커서만 `id` 면 **정렬 키와 커서 키가 다르다**.
   *   id 는 삽입 순서라 ts 와 어긋날 수 있어(비동기 flush) 두 순서가 갈리는 경계에서
   *   **행이 조용히 유실**됐다 — 전수 70건 vs 페이징 60건. ⇒ 앵커 행의 `ts_ms` 를 찾아
   *   `(ts_ms, id)` **복합 커서**로 자르고, id 는 **같은 밀리초의 tie-break** 로만 쓴다.
   */
  beforeId?: number;
  /** 기본 100 · 상한은 `STORE_SAFETY_MAX`(OOM 백스톱). 정책 상한은 각 경계가 갖는다. */
  limit?: number;
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export interface LogStoreDataKeyQuery {
  exactCategories: readonly string[];
  runIds?: readonly string[];
  sessionIds?: readonly string[];
  correlationIds?: readonly string[];
}

export interface LogStoreRunChainRows {
  rows: readonly LogStoreRow[];
  unreadableRunIds: readonly string[];
}

export interface LogStoreRow {
  id: number;
  ts: string;
  ts_ms: number;
  level: string;
  instance: string;
  host_id?: string;
  surface: string;
  category: string;
  event: string;
  session_id: string | null;
  trace_id: string | null;
  data: string | null;
}

/** SQLite 적재 스토어. WAL — 데몬(nexus)·TUI 등 복수 프로세스가 같은
 *  파일에 append 해도 안전. 조회 API(LF1)가 이 위에 앉는다. */
export class LogStore {
  private db: Database;
  readonly path: string;
  /** insert 시 각 행에 박제되는 출처 이름. 조회 전용 open 에는 무의미. */
  readonly instance: string;
  /** read-only open (LF7-b 연합 조회) — 스키마 생성/마이그레이션/insert 불가. */
  readonly readonly: boolean;
  private busyRetryBuffer: LogStoreRetryBatch[] = [];

  /** 타 인스턴스 스토어의 연합 조회용 read-only open — "연합은 read-only 로만"
   *  불변식의 구조적 집행(마이그레이션 포함 어떤 write 도 발생 불가). */
  static openReadOnly(path: string): LogStore {
    return new LogStore(path, { readonly: true });
  }

  constructor(path: string = logsDbPath(), opts: { instance?: string; readonly?: boolean } = {}) {
    this.path = path;
    this.instance = opts.instance ?? resolveLogInstanceName();
    this.readonly = opts.readonly === true;
    if (this.readonly) {
      // 존재하는 DB 를 열기만 — 스키마 생성/ALTER/backfill 전부 스킵.
      // 구 스키마(instance 컬럼 없음)여도 SELECT * 는 동작(컬럼 부재 시
      // row.instance 는 undefined — 소비자가 fallback).
      this.db = new Database(path, { readonly: true });
      this.db.run(`PRAGMA busy_timeout = ${LOG_STORE_READONLY_BUSY_TIMEOUT_MS}`);
      return;
    }
    // TEST-PROD-LEAK: a test process never opens the ops logs.db for write, preload or not.
    testWriteGuardApi().assertNotTestWritingOps(path, 'open logs.db for write');
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const openedAt = Date.now();
    for (let attempt = 0; ; attempt++) {
      let db: Database | undefined;
      try {
        db = new Database(path);
        db.run(`PRAGMA busy_timeout = ${LOG_STORE_OPEN_BUSY_TIMEOUT_MS}`);
        this.db = db;
        this.initializeWriter();
        db.run(`PRAGMA busy_timeout = ${LOG_STORE_WRITE_BUSY_TIMEOUT_MS}`);
        break;
      } catch (error) {
        db?.close();
        if (!sqliteBusy(error)) throw error;
        if (attempt >= LOG_STORE_OPEN_RETRY_DELAYS_MS.length) {
          const loss = { store: 'logs' as const, op: 'open' as const, waitedMs: Date.now() - openedAt };
          pendingBusyOpenLosses.push({ path, loss });
          try { process.stderr.write(`[store.sqlite] busy-lost ${JSON.stringify(loss)}\n`); } catch { /* diagnostics must not block callers */ }
          throw error;
        }
        Atomics.wait(sqliteOpenWait, 0, 0, LOG_STORE_OPEN_RETRY_DELAYS_MS[attempt]);
      }
    }
    for (const item of pendingBusyOpenLosses.filter((entry) => entry.path === path)) {
      try {
        this.insertBatch([{ rec: { ts: new Date().toISOString(), category: 'store.sqlite', event: 'busy-lost', data: item.loss }, surface: 'nexus' }]);
        logDiagnostic('store.sqlite', 'busy-lost', item.loss);
        pendingBusyOpenLosses.splice(pendingBusyOpenLosses.indexOf(item), 1);
      } catch { /* retain the observation for the next writable connection */ }
    }
  }

  private initializeWriter(): void {
    const journalMode = this.db.query('PRAGMA journal_mode').get() as { journal_mode?: string } | null;
    if (journalMode?.journal_mode?.toLowerCase() !== 'wal') this.db.run('PRAGMA journal_mode = WAL');
    this.db.run(`CREATE TABLE IF NOT EXISTS logs(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      ts_ms INTEGER NOT NULL,
      level TEXT NOT NULL,
      instance TEXT NOT NULL DEFAULT '',
      host_id TEXT NOT NULL DEFAULT '',
      surface TEXT NOT NULL,
      category TEXT NOT NULL,
      event TEXT NOT NULL,
      session_id TEXT,
      trace_id TEXT,
      data TEXT
    )`);
    // LF7-a 마이그레이션 — 기존 DB 에 instance 컬럼 추가. 이 스토어는 인스턴스당
    // 1개(state dir 격리)이므로 구행은 전부 자기 이름으로 backfill (ALTER 직후 1회).
    const cols = this.db.query("PRAGMA table_info(logs)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'instance')) {
      this.db.run("ALTER TABLE logs ADD COLUMN instance TEXT NOT NULL DEFAULT ''");
      this.db.run('UPDATE logs SET instance = ?', [this.instance]);
    }
    if (!cols.some((c) => c.name === 'host_id')) {
      this.db.run("ALTER TABLE logs ADD COLUMN host_id TEXT NOT NULL DEFAULT ''");
    }
    this.db.run('CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs(ts_ms)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_logs_level ON logs(level, ts_ms)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_logs_surface ON logs(surface, ts_ms)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_logs_category ON logs(category, ts_ms)');
    this.db.run(`CREATE TABLE IF NOT EXISTS pod_log_imports (
      job TEXT NOT NULL,
      line INTEGER NOT NULL,
      PRIMARY KEY (job, line)
    )`);
    this.db.run(`CREATE TABLE IF NOT EXISTS log_federation_receipts (
      instance TEXT NOT NULL,
      source_id TEXT NOT NULL,
      PRIMARY KEY (instance, source_id)
    )`);
  }

  /** Insert each returned Pod line at most once per job, atomically with its receipt. */
  insertPodBatch(job: string, rows: Array<{ rec: LogRecord; surface: string; line: number }>): number {
    if (rows.length === 0) return 0;
    const receipt = this.db.prepare('INSERT OR IGNORE INTO pod_log_imports (job, line) VALUES (?, ?)');
    return this.db.transaction(() => {
      const unseen = rows.filter(({ line }) => receipt.run(job, line).changes > 0);
      this.insertBatch(unseen, { preserveRows: true });
      return unseen.length;
    })();
  }

  /** 배치 insert(단일 트랜잭션). SQLITE_BUSY 는 bounded in-memory buffer 후 throw — fail-soft 는 호출측(StoreSink) 책임. */
  insertBatch(rows: Array<{ rec: LogRecord; surface: string; instance?: string; federatedId?: string; hostId?: string }>, opts: { preserveRows?: boolean } = {}): void {
    if (rows.length === 0) return;
    const retrying = this.busyRetryBuffer;
    const current: LogStoreRetryBatch = { rows, attempts: 0, preserveRows: opts.preserveRows === true };
    const batches = [...retrying, current];
    const stmt = this.db.prepare(
      `INSERT INTO logs (ts, ts_ms, level, instance, host_id, surface, category, event, session_id, trace_id, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const decisionRow = this.db.prepare(`SELECT id FROM logs WHERE instance = ? AND category = 'loop.steward' AND event = 'decision'
      AND json_valid(data) AND json_extract(data, '$.runId') = ? ORDER BY id DESC LIMIT 1`);
    const updateDecision = this.db.prepare(`UPDATE logs SET ts = ?, ts_ms = ?, level = ?, surface = ?, data = ? WHERE id = ?`);
    const federationReceipt = this.db.prepare('INSERT OR IGNORE INTO log_federation_receipts (instance, source_id) VALUES (?, ?)');
    const insertAll = this.db.transaction((batch: Array<{ row: LogStoreInsertRow; preserveRows: boolean }>) => {
      for (const { row, preserveRows } of batch) {
        const { rec, surface } = row;
        const instance = row.instance ?? this.instance;
        if (row.federatedId && federationReceipt.run(instance, row.federatedId).changes === 0) continue;
        const tsMs = Date.parse(rec.ts);
        const timestamp = Number.isFinite(tsMs) ? tsMs : Date.now();
        const level = deriveLogLevel(rec);
        const data = rec.data !== undefined ? JSON.stringify(rec.data) : null;
        const runId = rec.category === 'loop.steward' && rec.event === 'decision' &&
          rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)
          ? (rec.data as Record<string, unknown>).runId : undefined;
        const existing = !preserveRows && typeof runId === 'string' && runId
          ? decisionRow.get(instance, runId) as { id: number } | undefined : undefined;
        if (existing) {
          updateDecision.run(rec.ts, timestamp, level, surface, data, existing.id);
          continue;
        }
        stmt.run(
          rec.ts,
          timestamp,
          level,
          instance,
          row.hostId ?? (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)
            && typeof (rec.data as Record<string, unknown>).hostId === 'string'
            ? (rec.data as Record<string, string>).hostId
            : process.env.ELANOUS_HOST_ID ?? ''),
          surface,
          rec.category,
          rec.event,
          (rec as { session_id?: string }).session_id ?? null,
          rec.trace_id ?? null,
          data,
        );
      }
    });
    const allRows = batches.flatMap((batch) => batch.rows.map((row) => ({ row, preserveRows: batch.preserveRows })));
    const startedAt = Date.now();
    try {
      insertAll(allRows);
      this.busyRetryBuffer = [];
      for (const batch of retrying) {
        try { logDiagnostic('store.sqlite', 'busy-recovered', { rows: batch.rows.length, attempts: batch.attempts + 1 }); }
        catch { /* diagnostics must not affect writes */ }
      }
    } catch (error) {
      if (!sqliteBusy(error)) throw error;
      emitInsertBusyLost({
        store: 'logs', op: 'insertBatch', waitedMs: Date.now() - startedAt,
        rows: allRows.length, categories: topCategories(allRows.map(({ row }) => row)),
      });
      const retained: LogStoreRetryBatch[] = [];
      for (const batch of batches) {
        const attempts = batch.attempts + 1;
        if (attempts >= LOG_STORE_BUSY_RETRY_MAX_ATTEMPTS) {
          emitInsertBusyLost({ store: 'logs', op: 'insertBatch', reason: 'retry-exhausted', droppedRows: batch.rows.length });
        } else {
          retained.push({ ...batch, attempts });
        }
      }
      let bufferedRows = retained.reduce((count, batch) => count + batch.rows.length, 0);
      let droppedRows = 0;
      while (bufferedRows > LOG_STORE_BUSY_RETRY_BUFFER_MAX_ROWS && retained.length > 0) {
        const oldest = retained[0]!;
        const drop = Math.min(bufferedRows - LOG_STORE_BUSY_RETRY_BUFFER_MAX_ROWS, oldest.rows.length);
        oldest.rows.splice(0, drop);
        bufferedRows -= drop;
        droppedRows += drop;
        if (oldest.rows.length === 0) retained.shift();
      }
      this.busyRetryBuffer = retained;
      if (droppedRows > 0) {
        emitInsertBusyLost({ store: 'logs', op: 'insertBatch', reason: 'retry-buffer-full', droppedRows });
      }
      throw error;
    }
  }

  /** 보존정책 집행 — age 초과 삭제 + 크기 상한(오래된 행부터). 부팅 시 1회 +
   *  주기 호출(등록 헬퍼가 스케줄). fail-soft 는 호출측. */
  enforceRetention(policy: LogStoreRetention = LOG_RETENTION_DEFAULTS): { deletedByAge: number; deletedBySize: number } {
    let deletedByAge = 0;
    let deletedBySize = 0;
    if (policy.maxAgeDays > 0) {
      const cutoff = Date.now() - policy.maxAgeDays * 86_400_000;
      const r = this.db.run('DELETE FROM logs WHERE ts_ms < ?', [cutoff]);
      deletedByAge = Number(r.changes ?? 0);
    }
    if (policy.maxDbMb > 0) {
      const pageCount = (this.db.query('PRAGMA page_count').get() as { page_count: number }).page_count;
      const freePages = (this.db.query('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count;
      const pageSize = (this.db.query('PRAGMA page_size').get() as { page_size: number }).page_size;
      // 🩸 OBS-RET-RATCHET(2026-10-09): 빈 페이지까지 세면 VACUUM 없는 파일은 안 줄어든다 → 뜰 때마다 오래된 행 ≈5% 를
      //   또 지우는 래칫이 됐다(운영 logs.db 528MB · 01:08Z 이전 행 소실). 상한은 «쓰는 페이지»로 잰다.
      const sizeMb = ((pageCount - freePages) * pageSize) / (1024 * 1024);
      if (sizeMb > policy.maxDbMb) {
        // 초과분 비율만큼 오래된 행 삭제(대략 — 정밀 계산보다 반복 수렴 선호).
        const total = (this.db.query('SELECT COUNT(*) AS c FROM logs').get() as { c: number }).c;
        const dropCount = Math.max(1, Math.floor(total * Math.min(0.5, 1 - policy.maxDbMb / sizeMb)));
        // 🩸 LOGS-RETENTION-WINDOW-1(10-10): prod write volume made this pass keep only ≈2h of rows, so evidence
        //   for incidents a few hours old read as «0 rows». Rows inside the floor are never size-deleted.
        const floorHours = policy.minRetainHours ?? LOG_RETENTION_DEFAULTS.minRetainHours ?? 0;
        if (floorHours > 0) {
          const floorCutoff = Date.now() - floorHours * 3_600_000;
          // Byte-weighted split (payload text + fixed per-row overhead) — row counts alone misjudge mixed row sizes.
          const split = this.db.query(
            `SELECT COALESCE(SUM(CASE WHEN ts_ms < ? THEN w ELSE 0 END), 0) AS outsideBytes, COALESCE(SUM(w), 0) AS allBytes
               FROM (SELECT ts_ms, 64 + LENGTH(ts) + LENGTH(category) + LENGTH(event) + COALESCE(LENGTH(data), 0) AS w FROM logs)`,
          ).get(floorCutoff) as { outsideBytes: number; allBytes: number };
          const r = this.db.run(
            'DELETE FROM logs WHERE id IN (SELECT id FROM logs WHERE ts_ms < ? ORDER BY ts_ms ASC LIMIT ?)',
            [floorCutoff, dropCount],
          );
          deletedBySize = Number(r.changes ?? 0);
          // dropCount is capped at 50% per run; judge the floor against the full overshoot (by bytes) so a cap the
          // floor can never reach is reported even when this run's capped batch was fully served from outside rows.
          const neededShare = 1 - policy.maxDbMb / sizeMb;
          const outsideShare = split.allBytes > 0 ? split.outsideBytes / split.allBytes : 0;
          if (outsideShare < neededShare) {
            logDiagnostic('mss.logging', 'retention-floor-held', {
              totalMb: Math.round(sizeMb * 10) / 10, maxTotalMb: policy.maxDbMb, floorHours,
              neededShare: Math.round(neededShare * 1000) / 1000, outsideShare: Math.round(outsideShare * 1000) / 1000,
              deletedRows: deletedBySize,
            });
          }
        } else {
          const r = this.db.run(
            'DELETE FROM logs WHERE id IN (SELECT id FROM logs ORDER BY ts_ms ASC LIMIT ?)',
            [dropCount],
          );
          deletedBySize = Number(r.changes ?? 0);
        }
      }
    }
    if (deletedByAge > 0 || deletedBySize > 0) {
      const oldest = (this.db.query('SELECT MIN(ts_ms) AS t FROM logs').get() as { t: number | null }).t;
      logDiagnostic('log-store.retention', 'deleted', { deletedByAge, deletedBySize, oldestTs: oldest === null ? null : new Date(oldest).toISOString() });
    }
    return { deletedByAge, deletedBySize };
  }

  /** Reclaim a bounded number of free pages after retention; legacy databases with auto_vacuum=NONE remain unchanged. */
  reclaimFreePages(): void {
    const mode = (this.db.query('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum;
    if (mode !== 2) return;
    const free = (this.db.query('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count;
    if (free > 0) this.db.run(`PRAGMA incremental_vacuum(${Math.min(free, 128)})`);
  }

  /**
   * ⛔⭐⭐⭐ **이 스토어에 «실제로 뜬» 카테고리와 그 수**(2026-08-19 · `OBS-T122`).
   *
   * 🚨 왜 필요한가 — 소스에는 `debug.log('<category>', …)` 자리가 ***1,055개*** 있는데,
   *   그중 «한 번도 안 뜬» 것이 몇인지 물을 표면이 ***없었다***. 그래서 `F12`(만들어졌는데 안 닿는다)를
   *   ***매번 한 카테고리씩 손으로*** 확인했다(오늘만 대여섯 번).
   * ⭐ `--explain` 은 «큐레이션된 축»(2개)만 보여 준다 — 그건 다른 질문이다.
   * ⛔ 읽기 전용이다. 그리고 «없는 것»은 여기 안 나온다 — 그것이 이 함수의 «쓸모»다(차집합을 낸다).
   */
  categoryCounts(q: Pick<LogQuery, 'sinceMs' | 'untilMs'> = {}): Array<{ category: string; count: number }> {
    const { clause, params } = this.buildWhere(q);
    return this.db
      .query(`SELECT category, COUNT(*) AS count FROM logs ${clause} GROUP BY category ORDER BY count DESC`)
      .all(...(params as never[])) as Array<{ category: string; count: number }>;
  }

  /** LF1 조회의 최소 씨앗 — 최근 N행(내림차순). 본격 필터 API 는 query(). */
  recent(limit: number = 100): LogStoreRow[] {
    return this.db
      .query('SELECT * FROM logs ORDER BY ts_ms DESC, id DESC LIMIT ?')
      .all(Math.max(1, limit)) as LogStoreRow[];
  }

  private buildWhere(q: Omit<LogQuery, 'limit'>): { clause: string; params: unknown[] } {
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.minLevel) {
      const min = LOG_LEVEL_ORDER[q.minLevel];
      const allowed = (Object.keys(LOG_LEVEL_ORDER) as LogLevel[]).filter((l) => LOG_LEVEL_ORDER[l] >= min);
      where.push(`level IN (${allowed.map(() => '?').join(',')})`);
      params.push(...allowed);
    }
    if (q.instances?.length) {
      where.push(`instance IN (${q.instances.map(() => '?').join(',')})`);
      params.push(...q.instances);
    }
    if (q.surfaces?.length) {
      where.push(`surface IN (${q.surfaces.map(() => '?').join(',')})`);
      params.push(...q.surfaces);
    }
    if (q.categories?.length) {
      where.push(`(${q.categories.map(() => "category LIKE ? ESCAPE '\\'").join(' OR ')})`);
      params.push(...q.categories.map((c) => `${escapeLike(c)}%`));
    }
    if (q.exactCategories?.length) {
      where.push(`category IN (${q.exactCategories.map(() => '?').join(',')})`);
      params.push(...q.exactCategories);
    }
    if (q.events?.length) {
      where.push(`event IN (${q.events.map(() => '?').join(',')})`);
      params.push(...q.events);
    }
    if (q.grep) {
      const terms = q.grepAlternation ? q.grep.split('|') : [q.grep];
      const matches = terms.map(() => `(event LIKE ? ESCAPE '\\' OR data LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\')`);
      where.push(`(${matches.join(' OR ')})`);
      for (const term of terms) {
        const needle = `%${escapeLike(term)}%`;
        params.push(needle, needle, needle);
      }
    }
    if (q.trace) {
      where.push("CASE WHEN json_valid(data) THEN json_extract(data, '$.callId') ELSE NULL END = ?");
      params.push(q.trace);
    }
    if (q.sessionId) { where.push('session_id = ?'); params.push(q.sessionId); }
    if (q.projectId !== undefined) {
      const sessionIds = [...new Set(q.projectSessionIds ?? [])];
      // An explicit project tag wins, even if the row's session belongs to another project.
      // Guard JSON extraction so malformed and absent payloads cannot match by accident.
      const tagged = "CASE WHEN json_valid(data) THEN json_extract(data, '$.projectId') ELSE NULL END";
      const session = "CASE WHEN json_valid(data) THEN json_extract(data, '$.sessionId') ELSE NULL END";
      const untagged = "CASE WHEN json_valid(data) THEN json_type(data, '$.projectId') IS NULL ELSE 1 END";
      where.push(`(${tagged} = ? OR (${untagged} AND (${sessionIds.length
        ? `session_id IN (${sessionIds.map(() => '?').join(',')}) OR ${session} IN (${sessionIds.map(() => '?').join(',')})`
        : '0'})))`);
      params.push(q.projectId, ...sessionIds, ...sessionIds);
    }
    if (q.sinceMs !== undefined) { where.push('ts_ms >= ?'); params.push(q.sinceMs); }
    if (q.untilMs !== undefined) { where.push('ts_ms <= ?'); params.push(q.untilMs); }
    if (q.afterId !== undefined) { where.push('id > ?'); params.push(q.afterId); }
    if (q.beforeId !== undefined) {
      // ⛔⭐ 커서는 **정렬 키와 같은 튜플**이어야 한다(2026-07-29 라이브 실측).
      //   초판은 `id < beforeId` 단독이었는데 정렬은 `ts_ms DESC, id DESC` 다. id 는 **삽입 순서**라
      //   ts(이벤트 시각) 와 어긋나므로(비동기 flush·배치 적재) 두 순서가 갈리는 지점에서
      //   **행이 조용히 유실**된다 — 같은 창 전수 70건 vs 페이징 60건(**14% 유실**).
      //   ⇒ `(ts_ms, id)` 복합 커서로 자른다. id 는 같은 밀리초의 tie-break 로만 쓴다.
      const anchor = this.db.query('SELECT ts_ms FROM logs WHERE id = ?').get(q.beforeId) as { ts_ms: number } | undefined;
      if (!anchor) {
        // ⛔ 없는 앵커로 조용히 한 쪽을 더 내주면 **부재와 미지가 같은 값**이 된다.
        throw new LogCursorNotFoundError(q.beforeId);
      }
      where.push('(ts_ms < ? OR (ts_ms = ? AND id < ?))');
      params.push(anchor.ts_ms, anchor.ts_ms, q.beforeId);
    }
    return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
  }

  /** 필터 조회 (LF1) — adb logcat 의 서버 반쪽. afterId 지정 시 증분
   *  오름차순(SSE tail 드레인용), 아니면 최근순 내림차순. */
  query(q: LogQuery = {}): LogStoreRow[] {
    const { clause, params } = this.buildWhere(q);
    const order = q.afterId !== undefined ? 'ORDER BY id ASC' : 'ORDER BY ts_ms DESC, id DESC';
    // ⛔⭐ 여기 상한은 **API 정책이 아니라 OOM 백스톱**이다(2026-07-29 재배치).
    //   초판은 1000 이었는데 그것은 HTTP 응답 보호 값이고, 스토어는 **CLI 로컬 직독**도 서빙한다.
    //   ⇒ HTTP 상한은 `log-fabric.ts` 로 옮겼고 여기는 **터무니없는 값만** 막는다.
    const limit = Math.min(Math.max(1, q.limit ?? 100), STORE_SAFETY_MAX);
    return this.db
      .query(`SELECT * FROM logs ${clause} ${order} LIMIT ?`)
      .all(...(params as never[]), limit) as LogStoreRow[];
  }

  /** 제한·페이지 커서 없이 필터 전체를 한 SQL 읽기로 반환한다. 로컬 관측 조인 전용이며 스키마나 색인을 바꾸지 않는다. */
  queryAll(q: Omit<LogQuery, 'limit' | 'afterId' | 'beforeId'> = {}): LogStoreRow[] {
    const { clause, params } = this.buildWhere(q);
    return this.db
      .query(`SELECT * FROM logs ${clause} ORDER BY ts_ms DESC, id DESC`)
      .all(...(params as never[])) as LogStoreRow[];
  }

  /** JSON payload의 정확한 runId/sessionId/correlationId 집합만 읽는 제한 조인용 API. 스키마·색인·행은 바꾸지 않는다. */
  queryByDataKeys(q: LogStoreDataKeyQuery): LogStoreRow[] {
    const runIds = [...new Set(q.runIds ?? [])];
    const sessionIds = [...new Set(q.sessionIds ?? [])];
    const correlationIds = [...new Set(q.correlationIds ?? [])];
    if (q.exactCategories.length === 0 || (runIds.length === 0 && sessionIds.length === 0 && correlationIds.length === 0)) return [];
    const keyClauses: string[] = [];
    const params: unknown[] = [...q.exactCategories];
    if (runIds.length > 0) {
      keyClauses.push(`json_extract(data, '$.runId') IN (${runIds.map(() => '?').join(',')})`);
      params.push(...runIds);
    }
    if (sessionIds.length > 0) {
      keyClauses.push(`json_extract(data, '$.sessionId') IN (${sessionIds.map(() => '?').join(',')})`);
      params.push(...sessionIds);
    }
    if (correlationIds.length > 0) {
      keyClauses.push(`json_extract(data, '$.correlationId') IN (${correlationIds.map(() => '?').join(',')})`);
      params.push(...correlationIds);
    }
    return this.db
      .query(`SELECT * FROM logs WHERE category IN (${q.exactCategories.map(() => '?').join(',')}) AND (${keyClauses.join(' OR ')}) ORDER BY ts_ms DESC, id DESC`)
      .all(...(params as never[])) as LogStoreRow[];
  }

  /** Run-chain 조인용 제한 배치 읽기: runId 행과 그 행이 가리키는 dispatch session 행만 읽는다. */
  queryRunChainRows(runIds: readonly string[]): LogStoreRunChainRows {
    const directRows = this.queryByDataKeys({
      exactCategories: ['dev-pipeline', 'self-implement', 'daemon-tools.self-implement'],
      runIds,
    });
    const sessionIds = directRows
      .filter((row) => row.category === 'dev-pipeline' && row.event === 'plan')
      .flatMap((row) => {
        try {
          const data = row.data ? JSON.parse(row.data) as Record<string, unknown> : null;
          return typeof data?.originSession === 'string' && data.originSession.length > 0 ? [data.originSession] : [];
        } catch { return []; }
      });
    const dispatchRows = this.queryByDataKeys({
      exactCategories: ['daemon-tools.self-implement'],
      sessionIds,
    });
    return { rows: [...directRows, ...dispatchRows], unreadableRunIds: [] };
  }

  /** 주어진 필터에 일치하는 전체 행 수. 조회 결과 상한과 무관한 read-only 관측용이다. */
  countMatching(q: Omit<LogQuery, 'limit'> = {}): number {
    const { clause, params } = this.buildWhere(q);
    return (this.db.query(`SELECT COUNT(*) AS count FROM logs ${clause}`).get(...(params as never[])) as { count: number }).count;
  }

  /** 시간창 안에 저장된 정확 카테고리 — read-side 분류/설명용이며 스키마·행을 바꾸지 않는다. */
  categories(q: Pick<LogQuery, 'sinceMs' | 'untilMs'> = {}): string[] {
    const where: string[] = [];
    const params: number[] = [];
    if (q.sinceMs !== undefined) { where.push('ts_ms >= ?'); params.push(q.sinceMs); }
    if (q.untilMs !== undefined) { where.push('ts_ms <= ?'); params.push(q.untilMs); }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    return this.db.query(`SELECT DISTINCT category FROM logs ${clause} ORDER BY category`).all(...params)
      .map((row) => (row as { category: string }).category);
  }

  /**
   * 필터 안에 저장된 정확 이벤트 이름 — 0건 안내용 read-side.
   * 소스를 훑지 않고 이미 찍힌 행만 모은다. 스키마·행을 바꾸지 않는다.
   * `events` 필터는 받지 않는다(그 축이 0건인 이유이므로 후보 수집에서 뺀다).
   */
  events(q: Omit<LogQuery, 'events' | 'limit' | 'afterId' | 'beforeId'> = {}): string[] {
    const { clause, params } = this.buildWhere(q);
    return this.db
      .query(`SELECT DISTINCT event FROM logs ${clause} ORDER BY event LIMIT 5000`)
      .all(...(params as never[]))
      .map((row) => (row as { event: string }).event);
  }

  /** 필터 칩 데이터 (LF4) — distinct surface + 상위 컴포넌트(카테고리 첫
   *  세그먼트) 카운트. 하드코딩 목록 금지 원칙(디버그 페인 백로그)의 데이터 해소. */
  facets(sinceMs?: number): {
    instances: Array<{ instance: string; count: number }>;
    surfaces: Array<{ surface: string; count: number }>;
    components: Array<{ component: string; count: number }>;
    levels: Array<{ level: string; count: number }>;
  } {
    const where = sinceMs !== undefined ? 'WHERE ts_ms >= ?' : '';
    const params = sinceMs !== undefined ? [sinceMs] : [];
    const instances = this.db
      .query(`SELECT instance, COUNT(*) AS count FROM logs ${where} GROUP BY instance ORDER BY count DESC`)
      .all(...(params as never[])) as Array<{ instance: string; count: number }>;
    const surfaces = this.db
      .query(`SELECT surface, COUNT(*) AS count FROM logs ${where} GROUP BY surface ORDER BY count DESC`)
      .all(...(params as never[])) as Array<{ surface: string; count: number }>;
    // 컴포넌트 = category 첫 세그먼트 — SQLite substr/instr 로 절단.
    const components = this.db
      .query(`SELECT CASE WHEN instr(category,'.')>0 THEN substr(category,1,instr(category,'.')-1) ELSE category END AS component,
              COUNT(*) AS count FROM logs ${where} GROUP BY component ORDER BY count DESC LIMIT 40`)
      .all(...(params as never[])) as Array<{ component: string; count: number }>;
    const levels = this.db
      .query(`SELECT level, COUNT(*) AS count FROM logs ${where} GROUP BY level ORDER BY count DESC`)
      .all(...(params as never[])) as Array<{ level: string; count: number }>;
    return { instances, surfaces, components, levels };
  }

  /** 분당 버킷 히스토그램 (LF4) — 총 count + error 이상 count. */
  histogram(opts: { sinceMs: number; bucketMs?: number } & Pick<LogQuery, 'surfaces' | 'minLevel'>): Array<{ bucket: number; count: number; errors: number }> {
    const bucketMs = Math.max(10_000, opts.bucketMs ?? 60_000);
    const where: string[] = ['ts_ms >= ?'];
    const params: unknown[] = [opts.sinceMs];
    if (opts.surfaces && opts.surfaces.length > 0) {
      where.push(`surface IN (${opts.surfaces.map(() => '?').join(',')})`);
      params.push(...opts.surfaces);
    }
    return this.db
      .query(`SELECT (ts_ms/${bucketMs})*${bucketMs} AS bucket,
              COUNT(*) AS count,
              SUM(CASE WHEN level IN ('error','critical') THEN 1 ELSE 0 END) AS errors
              FROM logs WHERE ${where.join(' AND ')} GROUP BY bucket ORDER BY bucket ASC`)
      .all(...(params as never[])) as Array<{ bucket: number; count: number; errors: number }>;
  }

  /** Aggregate all measured runs in the query window before applying a run-count bound. Read-only. */
  aggregateRuns(q: LogQuery, runLimit: number): Array<{ runId: string; parentRunId: string | null; firstTs: string; lastTs: string; rows: number }> {
    const { clause, params } = this.buildWhere(q);
    const valid = clause ? `${clause} AND json_valid(data)` : 'WHERE json_valid(data)';
    return this.db.query(`
      WITH measured AS (
        SELECT id, ts, ts_ms,
          COALESCE(NULLIF(json_extract(data, '$.runId'), ''), NULLIF(json_extract(data, '$.run_id'), '')) AS runId,
          NULLIF(json_extract(data, '$.parentRunId'), '') AS parentRunId
        FROM logs ${valid}
      ), ranked AS (
        SELECT runId, parentRunId, ts, ts_ms,
          ROW_NUMBER() OVER (PARTITION BY runId ORDER BY ts_ms ASC, id ASC) AS firstRow,
          ROW_NUMBER() OVER (PARTITION BY runId ORDER BY ts_ms DESC, id DESC) AS lastRow
        FROM measured WHERE typeof(runId) = 'text' AND runId <> ''
      )
      SELECT runId, MAX(parentRunId) AS parentRunId,
        MAX(CASE WHEN firstRow = 1 THEN ts END) AS firstTs,
        MAX(CASE WHEN lastRow = 1 THEN ts END) AS lastTs, COUNT(*) AS rows
      FROM ranked GROUP BY runId ORDER BY MAX(ts_ms) DESC LIMIT ?
    `).all(...(params as never[]), Math.min(Math.max(1, runLimit), STORE_SAFETY_MAX)) as Array<{
      runId: string; parentRunId: string | null; firstTs: string; lastTs: string; rows: number;
    }>;
  }

  /** Trace run lens filters before the bounded page, so old runs are not hidden by newer unrelated logs. */
  queryTraceRun(runId: string, q: LogQuery): LogStoreRow[] {
    const { clause, params } = this.buildWhere(q);
    const predicate = `CASE WHEN json_valid(data) THEN
      (json_extract(data, '$.runId') = ? OR json_extract(data, '$.run_id') = ?) ELSE 0 END`;
    const where = clause ? `${clause} AND (${predicate})` : `WHERE (${predicate})`;
    return this.db.query(`SELECT * FROM logs ${where} ORDER BY ts_ms DESC, id DESC LIMIT ?`)
      .all(...(params as never[]), runId, runId, Math.min(Math.max(1, q.limit ?? 100), STORE_SAFETY_MAX)) as LogStoreRow[];
  }

  /** Trace evidence resolves one local row ID without scanning a bounded recent page. */
  getById(id: number): LogStoreRow | null {
    return this.db.query('SELECT * FROM logs WHERE id = ?').get(id) as LogStoreRow | null;
  }

  /** 현재 최대 id — SSE 스트림의 시작 커서. 빈 스토어 = 0. */
  maxId(): number {
    const r = this.db.query('SELECT MAX(id) AS m FROM logs').get() as { m: number | null };
    return r.m ?? 0;
  }

  count(): number {
    return (this.db.query('SELECT COUNT(*) AS c FROM logs').get() as { c: number }).c;
  }

  /** Earliest retained event timestamp, regardless of insertion order. No schema or row writes. */
  horizon(): { status: 'present'; oldestTsMs: number } | { status: 'empty' } {
    const { oldestTsMs } = this.db.query('SELECT MIN(ts_ms) AS oldestTsMs FROM logs').get() as { oldestTsMs: number | null };
    return oldestTsMs === null ? { status: 'empty' } : { status: 'present', oldestTsMs };
  }

  close(): void {
    try { this.db.close(); } catch { /* noop */ }
  }
}

// ── 기본 스토어 싱글톤 ────────────────────────────────────────────────
//
// 테스트 격리: NODE_ENV=test 에서는 null — 유닛 테스트가 계측 지점을 밟아도
// 실 DB 를 오염시키지 않는다(ops-log recordOpsEventSafe 동형). 테스트는
// `new LogStore(':memory:')` 로 직접 검증.

let defaultStore: LogStore | null = null;
let defaultStoreUnavailableReported = false;

function reportDefaultStoreUnavailable(reason: 'disabled-for-test' | 'open-failed'): void {
  if (defaultStoreUnavailableReported || process.env.MSS_LOG_STORE_DIAGNOSTICS === '0') return;
  defaultStoreUnavailableReported = true;
  const detail = reason === 'disabled-for-test'
    ? 'disabled because NODE_ENV=test'
    : 'could not be opened; continuing without the log store';
  if (reason === 'disabled-for-test') {
    logDiagnostic('mss.log-store', 'default log store unavailable', { detail });
    return;
  }
  try { process.stderr.write(`[mss] default log store unavailable: ${detail}\n`); } catch { /* diagnostics must not affect callers */ }
}

export function getDefaultLogStore(): LogStore | null {
  if (process.env.NODE_ENV === 'test') {
    reportDefaultStoreUnavailable('disabled-for-test');
    return null;
  }
  if (defaultStore) return defaultStore;
  try {
    defaultStore = new LogStore();
    return defaultStore;
  } catch {
    reportDefaultStoreUnavailable('open-failed');
    return null; // 디스크 불가 등 — 파일 트레일은 살아있으므로 포기
  }
}

export function _resetDefaultLogStoreForTest(): void {
  try { defaultStore?.close(); } catch { /* noop */ }
  defaultStore = null;
  defaultStoreUnavailableReported = false;
  pendingBusyOpenLosses = [];
}

// ── StoreSink — debug.registerSink() 로 꽂히는 배치 싱크 ─────────────────

export interface StoreSinkOpts {
  /** flush 주기(ms). 기본 200 — FileSink(100ms)보다 느슨(조회면은 sub-초면 충분). */
  flushIntervalMs?: number;
  /** 건수 임계 — 초과 시 setImmediate 로 detach flush(핫 틱 비블록). 기본 64. */
  flushBatchSize?: number;
  /** 버퍼 하드캡 — flush 실패 누적 시 오래된 것부터 드롭(메모리 가드). 기본 2048. */
  bufferCap?: number;
  /** Register beforeExit / SIGINT / SIGTERM flush hooks lazily on first
   *  emit. Default true; tests/isolated fixtures can pass false. */
  installExitHandlers?: boolean;
  /** TUI-TYPING-LAG — 임계 뒤 detach drain 이 한 틱에 넣는 최대 행 수. 기본 = `Infinity`(옛 동작 ·
   *  한 틱에 전부 — CLI 는 그대로). TUI 는 `TUI_LOG_STORE_DRAIN_CHUNK_ROWS` 로 켠다: 남은 행은 «다음»
   *  틱으로 넘겨 그 사이 stdin(키)이 배달된다. */
  drainChunkSize?: number;
  /** 시계 seam — 기본 setImmediate/setTimeout(unref). ux-sim 무대가 가짜 시계를 꽂는다. */
  scheduler?: DebugBatchScheduler;
}

/** TUI-TYPING-LAG — TUI 프로세스의 StoreSink 가 한 틱에 넣는 최대 행 수(키 하나가 기다리는 상한). */
export const TUI_LOG_STORE_DRAIN_CHUNK_ROWS = 64;

/** 어느 surface 의 StoreSink 가 덩어리 drain 을 쓰나 — 키 입력을 받는 TUI 만. CLI·데몬은 옛 동작
 *  (한 틱에 전부 · SQLITE_BUSY 때 막힘이 한 번으로 끝난다)을 그대로 둔다. */
export function logStoreDrainChunkForSurface(surface: string): number | undefined {
  return surface === 'tui' ? TUI_LOG_STORE_DRAIN_CHUNK_ROWS : undefined;
}

/** StoreSink가 버린 레코드의 누적 관측값. 스토어에 쓰지 않아 자기참조하지 않는다. */
export interface StoreSinkDropCounts {
  total: number;
  flushFailure: number;
  bufferCap: number;
}

export class StoreSink implements LogSink {
  readonly name = 'store';
  private readonly queue: DebugLogBatchQueue<{ rec: LogRecord; surface: string }>;
  private timer: unknown = null;
  private hasTimer = false;
  /** 덩어리 insert 가 실패한 뒤 다음 성공까지 — 임계를 넘어도 덩어리 틱을 다시 걸지 않는다(주기 flush 만). */
  private chunkingPaused = false;
  private exitHandlersInstalled = false;
  private onBeforeExit: (() => void) | null = null;
  private onSigInt: (() => void) | null = null;
  private onSigTerm: (() => void) | null = null;
  private readonly flushIntervalMs: number;
  private readonly flushBatchSize: number;
  private readonly bufferCap: number;
  private readonly installExit: boolean;
  private readonly scheduler: DebugBatchScheduler;
  /** 덩어리 drain 한 틱의 최대 행 수(`Infinity` = 옛 동작 · 한 틱에 전부). 등록 배선을 시험이 잠그는 관측 칸. */
  readonly drainChunkSize: number;
  private readonly dropCounts: StoreSinkDropCounts = { total: 0, flushFailure: 0, bufferCap: 0 };

  constructor(
    private readonly store: LogStore,
    private readonly surface: string,
    opts: StoreSinkOpts = {},
  ) {
    this.flushIntervalMs = opts.flushIntervalMs ?? 200;
    this.flushBatchSize = opts.flushBatchSize ?? 64;
    this.bufferCap = opts.bufferCap ?? 2048;
    this.installExit = opts.installExitHandlers ?? true;
    this.scheduler = opts.scheduler ?? defaultDebugBatchScheduler;
    this.drainChunkSize = opts.drainChunkSize ?? Number.POSITIVE_INFINITY;
    this.queue = new DebugLogBatchQueue({
      batchSize: this.drainChunkSize,
      flushDelayMs: 0,
      scheduler: this.scheduler,
      drain: (batch) => this.insert(batch),
    });
  }

  emit(rec: LogRecord): void {
    // 자기참조 가드 — 로그 평면 자신의 이벤트는 스토어 재진입 금지.
    if (rec.category.startsWith('logs.')) return;
    this.queue.push({ rec, surface: this.surface });
    if (this.queue.pending > this.bufferCap) {
      this.recordDrop('bufferCap', this.queue.dropOldest(this.queue.pending - this.bufferCap));
    }
    if (this.installExit) this.installExitHandlersOnce();
    if (this.queue.pending >= this.flushBatchSize && !this.chunkingPaused) {
      // 핫 틱 비블록 — insert 는 다음 매크로태스크로, 그것도 «덩어리 하나씩»(TUI-TYPING-LAG).
      this.cancelTimer();
      this.queue.schedule();
      return;
    }
    if (!this.queue.scheduled) this.armIntervalFlush();
  }

  flush(): void {
    this.cancelTimer();
    this.queue.flushAll();
  }

  private cancelTimer(): void {
    if (!this.hasTimer) return;
    this.scheduler.cancel(this.timer);
    this.timer = null;
    this.hasTimer = false;
  }

  private insert(batch: Array<{ rec: LogRecord; surface: string }>): boolean {
    try {
      // insertBatch retries SQLITE_BUSY batches on the next write; this sink remains fail-soft on final failure.
      this.store.insertBatch(batch);
      this.chunkingPaused = false;
      return true;
    } catch {
      /* fail-soft — 파일 트레일이 진실원. 배치는 버린다(재시도 루프 금지 —
         디스크 장애 시 무한 적체 방지). */
      this.recordDrop('flushFailure', batch.length);
      // 덩어리 drain 중 실패(예: SQLITE_BUSY 는 busy_timeout 만큼 막는다)면 남은 덩어리를 틱마다 또
      // 막게 두지 않는다 — 잘게 쪼개기를 멈추고(다음 성공까지 · 새 emit 도 덩어리 틱을 다시 걸지 않는다)
      // 나머지는 다음 주기 flush 한 번으로 넘긴다.
      this.chunkingPaused = true;
      this.queue.cancelScheduled();
      this.armIntervalFlush();
      return false;
    }
  }

  private armIntervalFlush(): void {
    if (this.hasTimer) return;
    this.hasTimer = true;
    this.timer = this.scheduler.schedule(() => {
      this.timer = null;
      this.hasTimer = false;
      this.flush();
    }, this.flushIntervalMs);
  }

  /** 누적 유실 관측값의 복사본. 로그 스토어에 쓰지 않아 자기참조하지 않는다. */
  get dropped(): StoreSinkDropCounts { return { ...this.dropCounts }; }

  get pending(): number { return this.queue.pending; }

  /** Flush the buffer and drop only this sink's exit/signal listeners. */
  close(): void {
    this.flush();
    this.removeExitHandlers();
  }

  private recordDrop(reason: Exclude<keyof StoreSinkDropCounts, 'total'>, count: number): void {
    this.dropCounts.total += count;
    this.dropCounts[reason] += count;
  }

  private installExitHandlersOnce(): void {
    if (this.exitHandlersInstalled) return;
    this.exitHandlersInstalled = true;
    const onExit = (): void => { this.flush(); };
    this.onBeforeExit = onExit;
    process.once('beforeExit', onExit);
    // Remove only this sink's listener. Re-raise only when nobody else is
    // listening so the default terminate action is restored; remaining
    // handlers already run in the current dispatch (re-raising would run
    // them a second time). `removeAllListeners` would wipe them.
    // Prepend so this listener runs first in the dispatch: a `process.once`
    // listener registered earlier has not yet removed itself, so it still
    // counts as «someone else is listening» and no re-raise kills it.
    const install = (signal: 'SIGINT' | 'SIGTERM'): void => {
      const onSig = (): void => {
        onExit();
        process.removeListener(signal, onSig);
        if (signal === 'SIGINT') this.onSigInt = null;
        else this.onSigTerm = null;
        if (process.listenerCount(signal) === 0) {
          process.kill(process.pid, signal);
        }
      };
      if (signal === 'SIGINT') this.onSigInt = onSig;
      else this.onSigTerm = onSig;
      process.prependListener(signal, onSig);
    };
    install('SIGINT');
    install('SIGTERM');
  }

  private removeExitHandlers(): void {
    if (this.onBeforeExit) {
      process.removeListener('beforeExit', this.onBeforeExit);
      this.onBeforeExit = null;
    }
    if (this.onSigInt) {
      process.removeListener('SIGINT', this.onSigInt);
      this.onSigInt = null;
    }
    if (this.onSigTerm) {
      process.removeListener('SIGTERM', this.onSigTerm);
      this.onSigTerm = null;
    }
    this.exitHandlersInstalled = false;
  }
}

const RETENTION_INTERVAL_MS = 6 * 3600 * 1000;
type RetentionLockOwner = { token: string; pid: number; start: string | null };

/** PID reuse must not let a new process inherit a dead process's ownership. */
function processStart(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch { return null; }
}

function ownerDead(owner: RetentionLockOwner): boolean {
  if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) return false;
  try {
    process.kill(owner.pid, 0);
    const currentStart = processStart(owner.pid);
    if (owner.start !== null && currentStart !== null && owner.start !== currentStart) return true;
    // A zombie still answers kill(pid, 0), but can no longer run retention.
    try {
      const stat = readFileSync(`/proc/${owner.pid}/stat`, 'utf8');
      return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z ');
    } catch { return false; }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

// ── ⓑ 수호자: «설치 sha 보다 옛 판으로 logs.db 를 연 프로세스» 경보 (LOGS-RETENTION-46MIN) ──
//
// 사고(10-12 · 운영 보존 46분): 하한 이전 판을 쥔 옛 크론 프로세스들이 6시간마다
// «오래된 행 50%» 삭제를 겹쳐 돌려 보존 창을 무너뜨렸다. retention 주기마다 lsof
// 상당(/proc/<pid>/fd 스캔)으로 logs.db(-wal/-shm 포함)를 연 프로세스를 찾고, lstart
// 상당(이 파일의 processStart() = /proc/<pid>/stat starttime)으로 «현재 설치 sha 의
// 설치 시점보다 먼저 기동»한 프로세스(=옛 판 코드를 쥔 채 살아 있는 것)를 경보한다.
// 마커는 git ref/HEAD 파일의 mtime(=이 sha 가 체크아웃된 시점)이지 모듈 파일 mtime 이
// 아니다(must-fix — 그 파일이 변경되지 않은 채 새 판을 설치하면 옛 판을 놓친다). 전부 fail-soft.

export interface LogDbOpenerInfo {
  pid: number;
  /** /proc/<pid>/stat starttime(clock ticks) — lstart 상당(pid 재사용 판별용). */
  start: string | null;
  /** 기동 절대시각(ms) — /proc/stat btime + ticks/100(리눅스 CLK_TCK=100 환산). */
  startedAtMs: number | null;
  cmdline: string[] | null;
  cwd: string | null;
  /** 열린 프로세스의 checkout ref. 설치 후 다른 checkout에서 기동한 옛 판도 구별한다. */
  revisionSha?: string | null;
}

/** procfs 부팅 시각(ms). 읽기 실패 시 null(=환산 불가 → 경보하지 않는다, fail-safe). */
function procBootTimeMs(): number | null {
  try {
    for (const line of readFileSync('/proc/stat', 'utf8').split('\n')) {
      if (line.startsWith('btime ')) return Number(line.slice(6).trim()) * 1000;
    }
  } catch { /* fail-soft */ }
  return null;
}

/** lsof 상당 — logs.db(와 -wal/-shm)를 연 fd 를 든 프로세스 목록. 개별 pid 실패는 조용히 건너뛴다. */
export function scanLogDbOpeners(dbPath: string, opts: { selfPid?: number } = {}): LogDbOpenerInfo[] {
  const selfPid = opts.selfPid ?? process.pid;
  const wanted = new Set([dbPath, `${dbPath}-wal`, `${dbPath}-shm`]);
  const bootMs = procBootTimeMs();
  const openers: LogDbOpenerInfo[] = [];
  let pids: string[];
  try { pids = readdirSync('/proc').filter((name) => /^[0-9]+$/.test(name)); } catch { return openers; }
  for (const name of pids) {
    const pid = Number(name);
    if (pid === selfPid) continue;
    let holds = false;
    try {
      for (const fdName of readdirSync(`/proc/${pid}/fd`)) {
        let target: string;
        try { target = readlinkSync(`/proc/${pid}/fd/${fdName}`); } catch { continue; }
        if (wanted.has(target)) { holds = true; break; }
      }
    } catch { continue; }
    if (!holds) continue;
    const start = processStart(pid);
    const ticks = start === null ? null : Number(start);
    let cmdline: string[] | null = null;
    try { cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean); } catch { /* fail-soft */ }
    let cwd: string | null = null;
    try { cwd = readlinkSync(`/proc/${pid}/cwd`); } catch { /* fail-soft */ }
    // cwd는 새 checkout일 수 있다. 실행한 스크립트 경로가 가리키는 판을 먼저 읽는다.
    // 절대 경로뿐 아니라 cwd 상대 스크립트도 처리한다. 찾지 못할 때만 cwd로 폴백.
    const scriptSha = cmdline?.slice(1).filter((arg) => /\.(?:[cm]?[jt]s|sh)$/.test(arg))
      .map((arg) => resolveCheckoutRevisionFromCwd(dirname(resolve(cwd ?? '/', arg))))
      .find((sha) => sha !== null) ?? null;
    const revisionSha = scriptSha ?? (cwd === null ? null : resolveCheckoutRevisionFromCwd(cwd));
    openers.push({ pid, start, startedAtMs: ticks !== null && bootMs !== null ? bootMs + (ticks / 100) * 1000 : null, cmdline, cwd, revisionSha });
  }
  return openers;
}

export interface InstalledRevisionMarker {
  /** 이 체크아웃의 HEAD sha. 실패 시 null. */
  sha: string | null;
  /** 현재 sha 가 이 체크아웃에 설치된 시점(ms) — git ref/HEAD 파일의 mtime. 실패 시 null. */
  installedAtMs: number | null;
  /** 마커로 읽은 파일 경로 — 경보 payload 에 싣는 용도. */
  marker: string | null;
}

/** /proc/<pid>/cwd에서 위로 올라가 첫 Git checkout의 현재 ref를 읽는다. */
function resolveCheckoutRevisionFromCwd(cwd: string): string | null {
  let current = cwd;
  while (true) {
    if (existsSync(join(current, '.git'))) return resolveInstalledRevisionMarker(current).sha;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** 설치 판 마커 — HEAD sha 와 «그 sha 가 설치된 시점»을 함께 돌린다(worktree 의 .git 파일·
 * commondir 도 해석). must-fix(리뷰): 옛 판 판정 기준은 모듈 파일 mtime 이 아니라 «설치
 * 시점»이다 — 같은 파일이 변경되지 않은 채 새 판을 설치하면 모듈 mtime 은 옛 채로 있어
 * 옛 판 오프너를 놓친다. 설치 시점의 파일시스템 근거: 브랜치 체크아웃은 ref 파일 mtime
 * (=pull·merge·reset·commit 로 ref 가 움직인 시점), detached 전환은 HEAD 파일 mtime —
 * 둘 중 늦은 쪽. 전부 실패 시 null(fail-safe — 경보하지 않는다). */
export function resolveInstalledRevisionMarker(root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')): InstalledRevisionMarker {
  const none: InstalledRevisionMarker = { sha: null, installedAtMs: null, marker: null };
  try {
    const dotGit = join(root, '.git');
    let gitDir: string;
    if (statSync(dotGit).isDirectory()) gitDir = dotGit;
    else {
      const firstLine = readFileSync(dotGit, 'utf8').trim();
      if (!firstLine.startsWith('gitdir:')) return none;
      gitDir = resolve(root, firstLine.slice(7).trim());
    }
    const headPath = join(gitDir, 'HEAD');
    let head: string;
    try { head = readFileSync(headPath, 'utf8').trim(); } catch { return none; }
    if (!head.startsWith('ref: ')) {
      // detached — HEAD 파일이 sha 를 직접 쥔다: 그 mtime = 체크아웃(=설치) 시점.
      if (!/^[0-9a-f]{40}$/.test(head)) return none;
      try { return { sha: head, installedAtMs: statSync(headPath).mtimeMs, marker: headPath }; } catch { return none; }
    }
    const ref = head.slice(5).trim();
    const commonDir = existsSync(join(gitDir, 'commondir'))
      ? resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())
      : gitDir;
    const looseRef = [join(gitDir, ref), join(commonDir, ref)].find(existsSync);
    const markerPath = looseRef ?? join(commonDir, 'packed-refs');
    const sha = looseRef
      ? readFileSync(looseRef, 'utf8').trim()
      : readFileSync(markerPath, 'utf8').split('\n')
          .find((line) => line.endsWith(` ${ref}`) && /^[0-9a-f]{40} /.test(line))?.slice(0, 40) ?? '';
    if (!/^[0-9a-f]{40}$/.test(sha)) return none;
    // packed-refs mtime은 재패킹만 해도 움직이므로 설치 시각으로 쓰면 오경보가 난다.
    // packed ref의 체크아웃 시각은 HEAD mtime만 사용한다. loose ref는 ref 갱신과
    // 체크아웃 중 늦은 시각을 사용한다.
    let installedAtMs: number | null = null;
    try { installedAtMs = looseRef
      ? Math.max(statSync(markerPath).mtimeMs, statSync(headPath).mtimeMs)
      : statSync(headPath).mtimeMs; } catch { /* fail-soft */ }
    return { sha, installedAtMs, marker: markerPath };
  } catch { return none; }
}

/** 설치 sha — 이 체크아웃의 HEAD. 실패 시 null. */
export function resolveInstalledSha(): string | null {
  return resolveInstalledRevisionMarker().sha;
}

export interface StaleOpenerCheck {
  selfPid: number;
  /** 현재 설치 sha 가 설치된 시점(ms) — 이보다 먼저 기동한 오프너는 옛 판이다(must-fix: 모듈 mtime 아님). */
  installedAtMs: number | null;
  /** 경보 문자열에 싣는 현재 설치 sha. */
  installedSha?: string | null;
  revisionRelation?: 'older' | 'newer' | 'different' | 'same';
}

/** 설치 checkout의 Git 객체 그래프에서 선후를 확인한다. 알 수 없으면 다른 판으로 남긴다. */
function revisionRelation(openerSha: string | null | undefined, installedSha: string | null, root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')): StaleOpenerCheck['revisionRelation'] {
  if (!openerSha || !installedSha) return 'different';
  if (openerSha === installedSha) return 'same';
  const ancestor = (from: string, to: string): boolean =>
    spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', from, to], { timeout: 2_000, stdio: 'ignore' }).status === 0;
  if (ancestor(openerSha, installedSha)) return 'older';
  if (ancestor(installedSha, openerSha)) return 'newer';
  return 'different';
}

/** 순수 — 오프너 하나가 «옛 판»인가? 이유 문자열, 정상이면 null. 측정 결측은 정상 취급(fail-safe). */
export function staleOpenerReason(opener: LogDbOpenerInfo, check: StaleOpenerCheck): string | null {
  if (opener.pid === check.selfPid) return null;
  if (check.revisionRelation === 'newer' || check.revisionRelation === 'different') return null;
  if (check.revisionRelation === 'older') {
    return `checkout revision ${opener.revisionSha} precedes installed revision ${check.installedSha}`;
  }
  if (check.installedAtMs === null || opener.startedAtMs === null) return null;
  if (opener.startedAtMs >= check.installedAtMs) return null;
  return `started ${new Date(opener.startedAtMs).toISOString()} before installed revision ${check.installedSha ?? 'unknown'} (installed at ${new Date(check.installedAtMs).toISOString()})`;
}

export interface StaleOpenerAlert {
  pid: number;
  start: string | null;
  startedAt: string | null;
  reason: string;
}

/** 수호자 본체 — 옛 판 오프너를 찾아 `log-store.retention`/`stale-opener-alert` 경보 관측을
 *  남긴다. caller: runStampedRetention(보존 주기마다 1회 · registerLogStoreSink 가 스케줄).
 *  전 경로 fail-soft — 수호자가 retention 을 절대 깨지 않는다. */
export function alertStaleLogDbOpeners(
  dbPath: string,
  deps: { openers?: () => LogDbOpenerInfo[]; installedAtMs?: number | null; installedRoot?: string } = {},
): StaleOpenerAlert[] {
  const alerts: StaleOpenerAlert[] = [];
  try {
    // must-fix: 옛 판 판정 마커는 모듈 파일 mtime 이 아니라 «설치 sha 의 설치 시점»이다.
    const marker = resolveInstalledRevisionMarker(deps.installedRoot);
    const installedAtMs = deps.installedAtMs ?? marker.installedAtMs;
    const openers = (deps.openers ?? (() => scanLogDbOpeners(dbPath)))();
    for (const opener of openers) {
      const relation = opener.revisionSha && marker.sha
        ? revisionRelation(opener.revisionSha, marker.sha, deps.installedRoot) : undefined;
      if (relation === 'different') {
        logDiagnostic('log-store.retention', 'different-opener-alert', {
          pid: opener.pid, db: dbPath, openerSha: opener.revisionSha, installedSha: marker.sha,
          reason: 'checkout revision ancestry unavailable or divergent',
        }, { level: 'warn' });
        continue;
      }
      const reason = staleOpenerReason(opener, { selfPid: process.pid, installedAtMs, installedSha: marker.sha, revisionRelation: relation });
      if (!reason) continue;
      const startedAt = opener.startedAtMs === null ? null : new Date(opener.startedAtMs).toISOString();
      alerts.push({ pid: opener.pid, start: opener.start, startedAt, reason });
        logDiagnostic('log-store.retention', 'stale-opener-alert', {
        pid: opener.pid, start: opener.start, startedAt, reason,
        db: dbPath, installedSha: marker.sha, openerSha: opener.revisionSha ?? null, installedAtMs,
        marker: marker.marker, via: 'procfs-fd+stat',
      }, { level: 'warn' });
    }
  } catch { /* fail-soft — 수호자가 retention 을 깨지지 않게 한다 */ }
  return alerts;
}

/** Only the guard row can authorize removal. A pre-publication temp file belongs to its row's token. */
function removeRetentionLockDirectory(lockPath: string, token: string, interrupted: boolean): void {
  if (!existsSync(lockPath)) return;
  const marker = join(lockPath, 'owner');
  const temporaryName = `owner.${token}.tmp`;
  if (readdirSync(lockPath).some((name) => name !== 'owner' && name !== temporaryName)) {
    throw new Error('retention lock has unknown entries');
  }
  if (existsSync(marker)) {
    const published = readFileSync(marker, 'utf8');
    if (published !== token && !(interrupted && token.startsWith(published))) {
      throw new Error('retention lock owner changed');
    }
    rmSync(marker);
  }
  rmSync(join(lockPath, temporaryName), { force: true });
  rmdirSync(lockPath);
}

/** The SQLite guard serializes stale-lock recovery and ownership changes, including process death mid-acquisition. */
function acquireRetentionLock(lockPath: string): (() => void) | null {
  const guard = new Database(`${lockPath}.db`);
  const token = randomUUID();
  let handedOff = false;
  try {
    guard.run('PRAGMA busy_timeout = 100');
    guard.run('CREATE TABLE IF NOT EXISTS owner (slot INTEGER PRIMARY KEY CHECK(slot = 1), token TEXT NOT NULL, pid INTEGER NOT NULL, start TEXT)');
    let acquired = false;
    guard.run('BEGIN IMMEDIATE');
    try {
      const previous = guard.query('SELECT token, pid, start FROM owner WHERE slot = 1').get() as RetentionLockOwner | null;
      if (previous && !ownerDead(previous)) return null;
      if (existsSync(lockPath)) {
        // A pre-guard lock has no provable owner: never remove it.
        if (!previous) return null;
        try { removeRetentionLockDirectory(lockPath, previous.token, true); }
        catch { return null; }
      }
      guard.run('INSERT OR REPLACE INTO owner (slot, token, pid, start) VALUES (1, ?, ?, ?)', [token, process.pid, processStart(process.pid)]);
      guard.run('COMMIT');
      acquired = true;
    } finally {
      if (!acquired) guard.run('ROLLBACK');
    }
    // The ownership row is committed before mkdir: a crash in this gap is recoverable too.
    try {
      mkdirSync(lockPath);
      const temporary = join(lockPath, `owner.${token}.tmp`);
      writeFileSync(temporary, token, { flag: 'wx' });
      renameSync(temporary, join(lockPath, 'owner'));
    } catch (error) {
      guard.run('BEGIN IMMEDIATE');
      try {
        // Keep the ownership row if cleanup fails: the next process can then
        // prove who left the directory behind and recover it after this PID dies.
        removeRetentionLockDirectory(lockPath, token, true);
        guard.run('DELETE FROM owner WHERE slot = 1 AND token = ?', [token]);
        guard.run('COMMIT');
      } catch { guard.run('ROLLBACK'); }
      throw error;
    }
    handedOff = true;
    return () => {
      try {
        guard.run('BEGIN IMMEDIATE');
        try {
          const current = guard.query('SELECT token FROM owner WHERE slot = 1').get() as { token: string } | null;
          if (current?.token === token) {
            removeRetentionLockDirectory(lockPath, token, false);
            guard.run('DELETE FROM owner WHERE slot = 1 AND token = ?', [token]);
          }
          guard.run('COMMIT');
        } catch (error) { guard.run('ROLLBACK'); throw error; }
      } finally { guard.close(); }
    };
  } finally { if (!handedOff) guard.close(); }
}

/** A shared stamp prevents short-lived non-owner processes from repeatedly pruning the same DB. */
function runStampedRetention(store: LogStore, retention: LogStoreRetention, owner: boolean): void {
  const stampPath = `${store.path}.retention.stamp`;
  const lockPath = `${store.path}.retention.lock`;
  const isFresh = (): boolean => {
    try {
      const age = Date.now() - Number(readFileSync(stampPath, 'utf8'));
      return age >= 0 && age < RETENTION_INTERVAL_MS;
    } catch { return false; }
  };
  if (!owner && isFresh()) return;
  const release = acquireRetentionLock(lockPath);
  if (!release) return;
  try {
    if (!owner && isFresh()) return;
    // ⓑ 수호자 — 설치 판보다 먼저 기동한(=옛 판) logs.db 오프너 경보(lsof⊕lstart 상당,
    // fail-soft). 보존 주기(6h · owner=nexus)마다 함께 돈다.
    alertStaleLogDbOpeners(store.path);
    store.enforceRetention(retentionHere(retention));
    try { store.reclaimFreePages(); }
    catch (error) { logDiagnostic('log-store.retention', 'reclaim-failed', { reason: error instanceof Error ? error.message : String(error) }); }
    const temporary = `${stampPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, String(Date.now()));
      renameSync(temporary, stampPath);
    } finally { rmSync(temporary, { force: true }); }
  } finally { release(); }
}

/** 부팅 1줄 등록 헬퍼 — 데몬/TUI/러너가 자기 surface 를 선언하고 스토어
 *  싱크를 단다. retention 은 호출측이 config 에서 읽어 전달(user-config
 *  순환 의존 회피). 반환 = unregister(테스트용) 또는 null(store 불가).
 *  nexus owns the periodic job unless the caller explicitly opts in. */
export function registerLogStoreSink(
  registerSink: (sink: LogSink) => () => void,
  surface: string,
  retention: LogStoreRetention = LOG_RETENTION_DEFAULTS,
  opts: { retentionOwner?: boolean; drainChunkSize?: number } = {},
): (() => void) | null {
  const store = getDefaultLogStore();
  if (!store) return null;
  // 덩어리 크기 기본값은 surface 로 여기서 정한다 — 어느 등록 경로(standalone·nexus·직접 호출)든 TUI 면 덩어리 drain.
  const drainChunkSize = opts.drainChunkSize ?? logStoreDrainChunkForSurface(surface);
  const sink = new StoreSink(store, surface, {
    installExitHandlers: true,
    ...(drainChunkSize !== undefined ? { drainChunkSize } : {}),
  });
  const off = registerSink(sink);
  try { observeNestAtBoot(); } catch { /* fail-soft — 관측 실패가 싱크 등록을 막지 않는다. */ }
  const owner = opts.retentionOwner ?? surface === 'nexus';
  const runRetention = (): void => {
    try { runStampedRetention(store, retention, owner); }
    catch (error) { logDiagnostic('log-store.retention', 'failed', { reason: error instanceof Error ? error.message : String(error) }); }
  };
  const startup = setImmediate(runRetention);
  const h = owner ? setInterval(runRetention, RETENTION_INTERVAL_MS) : null;
  (h as unknown as { unref?: () => void } | null)?.unref?.();
  return () => {
    clearImmediate(startup);
    if (h) clearInterval(h);
    sink.close();
    off();
  };
}
