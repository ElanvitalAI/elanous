// NEXUS · worker registry sqlite schema — DRAFT, 정식 구현 아님 (OP #95243)
//
// nexus 원장 패턴: bun:sqlite Database + WAL. 마이그레이션은 user_version
// 증가 방식(스키마 버전 상수 하나씩). 인가·감사·비밀 가림은 저장소 뒤
// api.ts 한곳에서 담당(OP 10:1x — 비밀은 원장에 평문으로 넣지 않는다).

import { Database } from 'bun:sqlite';

export const WORKER_REGISTRY_SCHEMA_VERSION = 8;

export function workerRegistryDbPath(stateRoot: string): string {
  return `${stateRoot}/nexus/worker-registry.db`;
}

export interface WorkerRegistrySchemaDeps {
  dbPath: string;
  now?: () => Date;
}

/** 표:
 *  - workers        : 작업자 원장(desired/actual 상태, kind, 능력 선언, 호스트, 부모/무리, 소유권, 정체성 사슬,
 *                     TC #95745 위계 role·siblings/children + traits cost_ms·latency_ms·risk)
 *  - worker_hosts   : 호스트(machine) 행 계약 — elsEndpoint(tailnet/loopback) · elsVersionSha(자기보고·보존 —
 *                     artifact 증명 아님, TC-H-CC-4 판정 준용) · heartbeat TTL ·
 *                     r2: 인증 host principal + generation 결속 · 폐기(revokedAt)
 *  - worker_watch   : watch 사건 원장(SSE/WS 이중화 — 재접속 시 seq로 replay)
 * 마이그레이션: PRAGMA user_version (v1 → v2: workers 위계·특성 열 추가,
 *               v2 → v3: worker_hosts principal/generation/revoked_at 결속 열 추가). */
export function migrateWorkerRegistry(db: Database): void {
  // Fleet processes may open the registry while another writer is migrating it.
  // Install the bounded wait before any pragma or schema write can take a lock.
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`PRAGMA user_version = ${WORKER_REGISTRY_SCHEMA_VERSION};`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS workers (
      id               TEXT PRIMARY KEY,
      kind             TEXT NOT NULL CHECK (kind IN ('shell','script','inline-agent','pane-agent','cli','browser','elan')),
      goal             TEXT,
      command          TEXT,
      host             TEXT,
      parent           TEXT,
      fanout           TEXT,
      owner            TEXT,
      budget           TEXT,
      isolation        TEXT,
      generation       INTEGER NOT NULL DEFAULT 1,
      role             TEXT CHECK (role IS NULL OR role IN ('king','op','coord','peer','child')),
      siblings_json    TEXT,
      children_json    TEXT,
      cost_ms          INTEGER,
      latency_ms      INTEGER,
      risk             TEXT,
      capabilities_json TEXT,
      desired_state     TEXT CHECK (desired_state IS NULL OR desired_state IN ('working','idle','needs-approval','done','failed','stalled')),
      actual_state      TEXT NOT NULL DEFAULT 'working' CHECK (actual_state IN ('working','idle','needs-approval','done','failed','stalled')),
      pane_id           TEXT,
      event_id          TEXT,
      created_at       TEXT NOT NULL,
      updated_at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS workers_host_idx ON workers(host);
    CREATE INDEX IF NOT EXISTS workers_parent_idx ON workers(parent);
    CREATE INDEX IF NOT EXISTS workers_fanout_idx ON workers(fanout);
    CREATE INDEX IF NOT EXISTS workers_actual_state_idx ON workers(actual_state);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_hosts (
      name             TEXT PRIMARY KEY,
      els_endpoint     TEXT,
      els_version_sha  TEXT,
      alive_at         TEXT,
      heartbeat_ttl_ms INTEGER,
      principal         TEXT,
      generation       INTEGER NOT NULL DEFAULT 1,
      revoked_at       TEXT,
      created_at       TEXT NOT NULL,
      updated_at       TEXT NOT NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_watch (
      seq       INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id TEXT NOT NULL,
      type      TEXT NOT NULL,
      from_state TEXT,
      to_state  TEXT,
      pane_id   TEXT,
      event_id  TEXT,
      detail    TEXT,
      at        TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS worker_watch_worker_idx ON worker_watch(worker_id);
    CREATE INDEX IF NOT EXISTS worker_watch_at_idx ON worker_watch(at);
  `);
  // Archived watch rows remain queryable and replayable after compaction.
  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_watch_archive (
      seq INTEGER PRIMARY KEY, worker_id TEXT NOT NULL, type TEXT NOT NULL,
      from_state TEXT, to_state TEXT, pane_id TEXT, event_id TEXT, detail TEXT, at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS worker_watch_archive_worker_idx ON worker_watch_archive(worker_id);
    CREATE VIEW IF NOT EXISTS worker_watch_history AS
      SELECT seq, worker_id, type, from_state, to_state, pane_id, event_id, detail, at FROM worker_watch
      UNION ALL SELECT seq, worker_id, type, from_state, to_state, pane_id, event_id, detail, at FROM worker_watch_archive;
    CREATE TABLE IF NOT EXISTS worker_watch_active_ranges (worker_id TEXT PRIMARY KEY, start_seq INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS worker_watch_finished_ranges (
      worker_id TEXT NOT NULL, start_seq INTEGER NOT NULL, end_seq INTEGER NOT NULL,
      PRIMARY KEY (worker_id, start_seq)
    );
  `);
  // WORKER-WATCH-RETENTION: preserves per-worker 'registered' counts across watch pruning so generation remains monotonic.
  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_registration_counts (
      worker_id TEXT PRIMARY KEY,
      count     INTEGER NOT NULL DEFAULT 0
    );
  `);
  // DAMAGED-WORKER-LIST-STARTS-ANEW — written when a damaged list was emptied (mend.ts): for a while «not in the list» does not mean «ended».
  db.exec('CREATE TABLE IF NOT EXISTS worker_list_anew (at TEXT NOT NULL);');
  // STALL-DOOR-CROSS-PROCESS-2 — a remote stop is a ledger row the owning process acks.
  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_stop_requests (
      worker_id TEXT PRIMARY KEY,
      who       TEXT NOT NULL,
      reason    TEXT NOT NULL,
      state     TEXT NOT NULL CHECK (state IN ('pending','stopped')),
      created_at TEXT NOT NULL,
      acked_at  TEXT
    );
  `);
  // v1 → v2: 이미 만들어진 workers 표에 위계·특성 열을 보충(새 표는 위 CREATE 에 포함).
  // v2 → v3: worker_hosts 표에 r2 결속 열(principal/generation/revoked_at)을 보충.
  const addMissing = (table: string, additions: Array<[string, string]>): void => {
    const existing = new Set((db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    if (existing.size === 0) return; // 표 없음 — 위 CREATE 가 최신 열로 만든다
    for (const [name, decl] of additions) {
      if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${decl};`);
    }
  };
  addMissing('worker_watch', [['detail', 'TEXT']]);
  addMissing('workers', [
    ['generation', 'INTEGER NOT NULL DEFAULT 1'],
    ['role', "TEXT CHECK (role IS NULL OR role IN ('king','op','coord','peer','child'))"],
    ['siblings_json', 'TEXT'],
    ['children_json', 'TEXT'],
    ['cost_ms', 'INTEGER'],
    ['latency_ms', 'INTEGER'],
    ['risk', 'TEXT'],
  ]);
  addMissing('worker_hosts', [
    ['principal', 'TEXT'],
    ['generation', 'INTEGER NOT NULL DEFAULT 1'],
    ['revoked_at', 'TEXT'],
  ]);
  // v3 → v4: BROWSER-WORKER-KIND — allow kind='browser' · v4 → v5: LOOP-AGENT-V5 — allow kind='elan' (an Elan's own row) — the same
  // rebuild: an existing workers table whose CHECK lacks the newest kind is copied into one that has it.
  const workersMeta = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workers'").get() as { sql?: string } | undefined;
  if (workersMeta?.sql && !workersMeta.sql.includes("'elan'")) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE workers_v4 (
          id               TEXT PRIMARY KEY,
          kind             TEXT NOT NULL CHECK (kind IN ('shell','script','inline-agent','pane-agent','cli','browser','elan')),
          goal             TEXT,
          command          TEXT,
          host             TEXT,
          parent           TEXT,
          fanout           TEXT,
          owner            TEXT,
          budget           TEXT,
          isolation        TEXT,
          generation       INTEGER NOT NULL DEFAULT 1,
          role             TEXT CHECK (role IS NULL OR role IN ('king','op','coord','peer','child')),
          siblings_json    TEXT,
          children_json    TEXT,
          cost_ms          INTEGER,
          latency_ms      INTEGER,
          risk             TEXT,
          capabilities_json TEXT,
          desired_state     TEXT CHECK (desired_state IS NULL OR desired_state IN ('working','idle','needs-approval','done','failed','stalled')),
          actual_state      TEXT NOT NULL DEFAULT 'working' CHECK (actual_state IN ('working','idle','needs-approval','done','failed','stalled')),
          pane_id           TEXT,
          event_id          TEXT,
          created_at       TEXT NOT NULL,
          updated_at       TEXT NOT NULL
        );
        INSERT INTO workers_v4 (
          id, kind, goal, command, host, parent, fanout, owner, budget, isolation,
          generation, role, siblings_json, children_json, cost_ms, latency_ms, risk,
          capabilities_json, desired_state, actual_state, pane_id, event_id, created_at, updated_at
        )
        SELECT
          id, kind, goal, command, host, parent, fanout, owner, budget, isolation,
          generation, role, siblings_json, children_json, cost_ms, latency_ms, risk,
          capabilities_json, desired_state, actual_state, pane_id, event_id, created_at, updated_at
        FROM workers;
        DROP TABLE workers;
        ALTER TABLE workers_v4 RENAME TO workers;
        CREATE INDEX IF NOT EXISTS workers_host_idx ON workers(host);
        CREATE INDEX IF NOT EXISTS workers_parent_idx ON workers(parent);
        CREATE INDEX IF NOT EXISTS workers_fanout_idx ON workers(fanout);
        CREATE INDEX IF NOT EXISTS workers_actual_state_idx ON workers(actual_state);
      `);
    })();
  }
  db.exec(`PRAGMA user_version = ${WORKER_REGISTRY_SCHEMA_VERSION};`);
}
