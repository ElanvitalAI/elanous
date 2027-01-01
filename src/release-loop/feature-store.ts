import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { Database } from 'bun:sqlite';
import { effectiveInstanceRoot, prodInstanceRoot, releaseLedgerRoot, resolveInstance, sameInstanceRoot } from '../instance/resolve.js';
import { assertNotTestWritingOps } from '../instance/test-write-guard.js';
import { CliUserError } from '../cli/cli-user-error.js';
import { debug } from '../debug/log.js';
import { getUserConfig } from '../user-config/reader.js';
import type { readHqLease } from '../hq/hq.js';
// CLI-LAZY-IMPORT — src/hq/hq.ts carries the HQ promotion web (promote → graph runner → …, ~1,700 modules). Every checklist
// read (`release checklist status` · `work next` · `work who`) loads this store, but only the fenced write path reads the
// lease — require it there, so a board read never pays for the HQ move machinery.
const hqLease = () => require('../hq/hq.js') as typeof import('../hq/hq.js');
import { isOpFaceSeat } from '../seat/director-seat.js';
import { devVersion, mergeRolloverEvidence, withoutDispatchSkipLine, type Checklist, type ChecklistHistory, type ChecklistItem } from './checklist.js';

export function validateVersion(version: string): void {
  if (!/^(?:\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?|archive-[a-z0-9][a-z0-9._-]*)$/.test(version)) throw new CliUserError(`체크리스트 판이 아니다: ${version}`);
}

function jsonPath(version: string): string { validateVersion(version); return join(releaseLedgerRoot(), 'release', version, 'checklist.json'); }
function compareLegacyVersion(a: string, b: string): number {
  const [aCore, aPre] = a.split('-');
  const [bCore, bPre] = b.split('-');
  const aa = aCore!.split('.').map(Number), bb = bCore!.split('.').map(Number);
  const coreDiff = (aa[0]! - bb[0]!) || (aa[1]! - bb[1]!) || (aa[2]! - bb[2]!);
  if (coreDiff !== 0) return coreDiff;
  if (!aPre && !bPre) return 0;
  if (!aPre) return 1;
  if (!bPre) return -1;
  const [aTag, aNum] = aPre.split('.'), [bTag, bNum] = bPre.split('.');
  return aTag! < bTag! ? -1 : aTag! > bTag! ? 1 : Number(aNum) - Number(bNum);
}
function legacyVersions(): string[] {
  const root = join(releaseLedgerRoot(), 'release');
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((version) => /^\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?$/.test(version) && existsSync(jsonPath(version))).sort(compareLegacyVersion);
}
export function releasedVersion(ledgerRoot = releaseLedgerRoot()): string {
  const root = join(ledgerRoot, 'release');
  if (!existsSync(root)) return '';
  return readdirSync(root).filter((version) => /^\d+\.\d+\.\d+$/.test(version) && existsSync(join(root, version, 'release.json')))
    .filter((version) => {
      try { const record = JSON.parse(readFileSync(join(root, version, 'release.json'), 'utf8')) as { version?: string; publishedAt?: string }; return record.version === version && typeof record.publishedAt === 'string'; }
      catch { return false; }
    }).sort((a, b) => {
      const aa = a.split('.').map(Number), bb = b.split('.').map(Number);
      return (bb[0]! - aa[0]!) || (bb[1]! - aa[1]!) || (bb[2]! - aa[2]!);
    })[0] ?? '';
}
const walWait = new Int32Array(new SharedArrayBuffer(4));
const SCHEMA_COLUMNS: Record<string, readonly string[]> = {
  features: ['maker'],
  machine_refusals: ['times'],
  imported_versions: ['json_hash', 'imported_at'],
  events: ['reason', 'generation'],
  assignments: ['priority', 'predecessors', 'deadline_version', 'ceo_minutes', 'ceo_date', 'accelerator', 'refs', 'dispatch_kind', 'known_issue', 'body', 'done_criterion', 'source', 'done_proof', 'goal_contract', 'data_pointer', 'reserve'],
  release_schedules: ['freeze_from', 'freeze_until', 'publish_at', 'rehearsal_at'],
};
// RELEASE-CHECKLIST-BULK-MOVE: snapshot() read `events WHERE version = ? ORDER BY seq` over ~59k rows with no index and
// items() ran one evidence lookup per cell — both full scans. These follow the actual query columns.
const SCHEMA_INDEXES: Record<string, string> = {
  events_version_seq: 'CREATE INDEX IF NOT EXISTS events_version_seq ON events(version, seq)',
  events_feature_seq: 'CREATE INDEX IF NOT EXISTS events_feature_seq ON events(feature_id, seq)',
  evidence_feature_version: 'CREATE INDEX IF NOT EXISTS evidence_feature_version ON evidence(feature_id, version)',
  // BOARD-READ-BY-VERSION: a board is read by its version. Without this each read went through every cell of every version (12-24: 114 boards, 25,524 cells, 4,470 ms; 175 ms with it).
  assignments_version: 'CREATE INDEX IF NOT EXISTS assignments_version ON assignments(version)',
};
function schemaCurrent(db: Database): boolean {
  const indexes = new Set((db.query("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map((row) => row.name));
  const hasRenames = Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feature_renames'").get());
  return hasRenames && Object.keys(SCHEMA_INDEXES).every((name) => indexes.has(name)) && Object.entries(SCHEMA_COLUMNS).every(([table, names]) => {
    const columns = new Set((db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name));
    return names.every((name) => columns.has(name));
  });
}
/** LEDGER-OF-ANOTHER-HOUSE: the ledger is one per machine, so a run with its own state folder (ELANOUS_STATE_DIR) still resolves the operating one.
 *  On 12-24 a measurement «on a copy» built an index in the operating ledger that way. Such a run may read it; it never writes to it. */
function anotherHouse(root: string): boolean {
  const own = effectiveInstanceRoot();
  return sameInstanceRoot(root, prodInstanceRoot()) && !sameInstanceRoot(own, root) && resolveInstance({ stampedStateDir: own }).kind === 'test';
}
const readOnlyLedgers = new WeakSet<Database>();
function refuseAnotherHouse(path: string): never {
  throw new CliUserError(`운영 칸 원장에 쓰지 않는다: ${path} · 이 실행의 상태 폴더는 ${effectiveInstanceRoot()} 다. 그 폴더의 원장에 쓰려면 --config-dir ${effectiveInstanceRoot()} 로 실행한다`);
}
function open(root = releaseLedgerRoot(), memory = false): Database {
  const path = memory ? ':memory:' : join(root, 'release', 'features.sqlite');
  if (!memory && anotherHouse(root)) {
    if (!existsSync(path)) refuseAnotherHouse(path); // opening would create it
    const db = new Database(path, { readonly: true, strict: true }); // as it is: no index, column or mode is changed
    db.exec('PRAGMA busy_timeout = 10000');
    readOnlyLedgers.add(db);
    return db;
  }
  if (!memory) {
    assertNotTestWritingOps(path, 'open the checklist ledger');
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path, { create: true, strict: true });
  try {
    if (!memory) chmodSync(path, 0o600);
    db.exec('PRAGMA busy_timeout = 10000');
    if (!memory && (db.query('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode !== 'wal') {
      // First open may race another process initializing the same database; journal_mode needs an exclusive lock.
      for (let attempt = 0; ; attempt++) {
        try { db.exec('PRAGMA journal_mode = WAL'); break; }
        catch (error) {
          if (!(error instanceof Error) || !/database is locked/.test(error.message) || attempt >= 500) throw error;
          Atomics.wait(walWait, 0, 0, 20);
        }
      }
    }
    db.exec('PRAGMA foreign_keys = ON');
    // Two processes opening a fresh ledger both saw a missing column and both ran ALTER TABLE ("duplicate column name").
    // BEGIN IMMEDIATE serializes the schema check and the migration, so the second writer re-reads the migrated schema.
    // An up-to-date ledger skips the write lock so readers don't queue behind each other.
    if (!schemaCurrent(db)) db.transaction(() => {
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'imported_versions'").get()) db.exec(`CREATE TABLE IF NOT EXISTS features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS assignments (feature_id TEXT NOT NULL REFERENCES features(id), version TEXT NOT NULL, status TEXT NOT NULL, disposition TEXT, evidence TEXT, title_override TEXT, owner TEXT, kind TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY(feature_id, version));
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, by TEXT NOT NULL, feature_id TEXT NOT NULL, version TEXT NOT NULL, field TEXT NOT NULL, "from" TEXT, "to" TEXT, released TEXT NOT NULL, dev TEXT NOT NULL, reason TEXT);
      CREATE TABLE IF NOT EXISTS evidence (feature_id TEXT NOT NULL, version TEXT NOT NULL, ref TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS imported_versions (version TEXT PRIMARY KEY, json_hash TEXT, imported_at TEXT);`);
      const columns = db.query('PRAGMA table_info(imported_versions)').all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === 'json_hash')) db.exec('ALTER TABLE imported_versions ADD COLUMN json_hash TEXT');
      if (!columns.some((column) => column.name === 'imported_at')) db.exec('ALTER TABLE imported_versions ADD COLUMN imported_at TEXT');
      const eventColumns = db.query('PRAGMA table_info(events)').all() as Array<{ name: string }>;
      if (!eventColumns.some((column) => column.name === 'reason')) db.exec('ALTER TABLE events ADD COLUMN reason TEXT');
      if (!eventColumns.some((column) => column.name === 'generation')) db.exec('ALTER TABLE events ADD COLUMN generation INTEGER');
      const featureColumns = db.query('PRAGMA table_info(features)').all() as Array<{ name: string }>;
      if (!featureColumns.some((column) => column.name === 'maker')) db.exec('ALTER TABLE features ADD COLUMN maker TEXT');
      db.exec('CREATE TABLE IF NOT EXISTS release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, land_by TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)');
      db.exec('CREATE TABLE IF NOT EXISTS machine_refusals (maker TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL, title TEXT NOT NULL, why TEXT NOT NULL, times INTEGER NOT NULL, first_at TEXT NOT NULL, last_at TEXT NOT NULL, PRIMARY KEY (maker, id))');
      db.exec('CREATE TABLE IF NOT EXISTS feature_renames (old_id TEXT PRIMARY KEY, new_id TEXT NOT NULL, renamed_at TEXT NOT NULL, renamed_by TEXT NOT NULL)');
      const assignmentColumns = db.query('PRAGMA table_info(assignments)').all() as Array<{ name: string }>;
      for (const [name, sql] of [['priority', 'TEXT'], ['predecessors', 'TEXT'], ['deadline_version', 'TEXT'], ['ceo_minutes', 'INTEGER'], ['ceo_date', 'TEXT'], ['accelerator', 'INTEGER'], ['refs', 'TEXT'], ['dispatch_kind', 'TEXT'], ['known_issue', 'TEXT'], ['body', 'TEXT'], ['done_criterion', 'TEXT'], ['source', 'TEXT'], ['done_proof', 'TEXT'], ['goal_contract', 'TEXT'], ['data_pointer', 'TEXT'], ['reserve', 'INTEGER']] as const) {
        if (!assignmentColumns.some((column) => column.name === name)) db.exec(`ALTER TABLE assignments ADD COLUMN ${name} ${sql}`);
      }
      const scheduleColumns = db.query('PRAGMA table_info(release_schedules)').all() as Array<{ name: string }>;
      for (const name of ['freeze_from', 'freeze_until', 'publish_at', 'rehearsal_at']) if (!scheduleColumns.some((column) => column.name === name)) db.exec(`ALTER TABLE release_schedules ADD COLUMN ${name} TEXT`);
      for (const sql of Object.values(SCHEMA_INDEXES)) db.exec(sql);
    }).immediate();
    return db;
  } catch (error) { db.close(); throw error; }
}

export interface ScheduleRow { version: string; cutAt: string; landBy: string | null; freezeFrom?: string | null; freezeUntil?: string | null; publishAt?: string | null; rehearsalAt?: string | null; updatedAt: string; updatedBy: string }
type StoredSchedule = { version: string; cut_at: string; land_by: string | null; freeze_from: string | null; freeze_until: string | null; publish_at?: string | null; rehearsal_at?: string | null; updated_at: string; updated_by: string };
function scheduleRow(row: StoredSchedule): ScheduleRow {
  return { version: row.version, cutAt: row.cut_at, landBy: row.land_by, ...(row.freeze_from ? { freezeFrom: row.freeze_from } : {}), ...(row.freeze_until ? { freezeUntil: row.freeze_until } : {}), ...(row.publish_at ? { publishAt: row.publish_at } : {}), ...(row.rehearsal_at ? { rehearsalAt: row.rehearsal_at } : {}), updatedAt: row.updated_at, updatedBy: row.updated_by };
}

export function readSchedule(version: string, root?: string): ScheduleRow | null {
  validateVersion(version);
  if (!existsSync(join(root ?? releaseLedgerRoot(), 'release', 'features.sqlite'))) return null;
  const db = open(root);
  try {
    const row = db.query('SELECT * FROM release_schedules WHERE version = ?').get(version) as StoredSchedule | null;
    return row ? scheduleRow(row) : null;
  } finally { db.close(); }
}

export function readSchedules(root?: string): ScheduleRow[] {
  const db = open(root);
  try { return (db.query('SELECT * FROM release_schedules ORDER BY version').all() as StoredSchedule[]).map(scheduleRow); }
  finally { db.close(); }
}

/** Versions with checklist assignments, including SQLite-only releases without a schedule or legacy JSON. */
export function assignedVersions(root = releaseLedgerRoot()): string[] {
  if (!existsSync(join(root, 'release', 'features.sqlite'))) return [];
  const db = open(root);
  try { return (db.query('SELECT DISTINCT version FROM assignments ORDER BY version').all() as Array<{ version: string }>).map(({ version }) => version); }
  finally { db.close(); }
}

/** Who made the cells that first appeared in a span of time, and what became of them (the newest board of each cell counts). A cell of before this was
 *  recorded, or one whose writer gave no name, stands under «not named». `refused`: the cells the door turned away in that time (one that is offered again and
 *  again counts once). */
export interface MakerCount { readonly maker: string; readonly made: number; readonly green: number; readonly done: number; readonly open: number; readonly refused: number }
export function makerCounts(fromIso: string, toIso: string, root = releaseLedgerRoot()): MakerCount[] {
  if (!existsSync(join(root, 'release', 'features.sqlite'))) return [];
  const db = open(root);
  try {
    const rows = db.query(`SELECT maker, COUNT(*) AS made, SUM(status = 'green') AS green, SUM(status = 'done') AS done, SUM(status IN ('yellow', 'red')) AS open FROM (
      SELECT COALESCE(f.maker, 'not named') AS maker, (SELECT a.status FROM assignments a WHERE a.feature_id = f.id ORDER BY a.updated_at DESC, a.rowid DESC LIMIT 1) AS status
      FROM features f WHERE f.created_at >= ? AND f.created_at < ?) GROUP BY maker ORDER BY made DESC, maker`).all(fromIso, toIso) as Omit<MakerCount, 'refused'>[];
    const refused = new Map((db.query('SELECT maker, COUNT(*) AS n FROM machine_refusals WHERE last_at >= ? AND last_at < ? GROUP BY maker').all(fromIso, toIso) as { maker: string; n: number }[]).map(r => [r.maker, r.n]));
    return [...rows, ...[...refused.keys()].filter(maker => !rows.some(r => r.maker === maker)).map(maker => ({ maker, made: 0, green: 0, done: 0, open: 0 }))]
      .map(r => ({ ...r, refused: refused.get(r.maker) ?? 0 }));
  } finally { db.close(); }
}

export interface MachineRefusal { readonly maker: string; readonly id: string; readonly version: string; readonly title: string; readonly why: string; readonly times: number; readonly first_at: string; readonly last_at: string }
export function machineRefused(row: { maker: string; id: string; version: string; title: string; why: string; at: string }, root = releaseLedgerRoot()): void {
  const db = open(root);
  try {
    db.query(`INSERT INTO machine_refusals (maker, id, version, title, why, times, first_at, last_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(maker, id) DO UPDATE SET times = times + 1, last_at = excluded.last_at, why = excluded.why, title = excluded.title, version = excluded.version`)
      .run(row.maker, row.id, row.version, row.title.slice(0, 400), row.why.slice(0, 1200), row.at, row.at); // not-policy: length of a stored text
  } finally { db.close(); }
}
export function machineRefusals(fromIso: string, root = releaseLedgerRoot()): MachineRefusal[] {
  if (!existsSync(join(root, 'release', 'features.sqlite'))) return [];
  const db = open(root);
  try { return db.query('SELECT * FROM machine_refusals WHERE last_at >= ? ORDER BY last_at DESC, id').all(fromIso) as MachineRefusal[]; } finally { db.close(); }
}

/** WORK-PULL-CROSS-VERSION-PREDECESSOR: feature_id -> status across all versions in SQLite (green/done wins if completed on any version). */
export function crossVersionStatusMap(root = releaseLedgerRoot(), opts: { readonly throwOnMissing?: boolean } = {}): Map<string, string> {
  const out = new Map<string, string>();
  const path = join(root, 'release', 'features.sqlite');
  if (!opts.throwOnMissing && !existsSync(path)) return out;
  const db = new Database(path, { readonly: true });
  try {
    // Another process that opens or closes the board holds it for a moment. Without a wait that moment is «database is locked» (12-22, 12-23: a whole placement was lost).
    db.exec('PRAGMA busy_timeout = 3000');
    const rows = db.query('SELECT feature_id, status FROM assignments').all() as Array<{ feature_id: string; status: string }>;
    for (const row of rows) {
      const prev = out.get(row.feature_id);
      if (prev === 'green' || prev === 'done') continue;
      out.set(row.feature_id, row.status);
    }
  } finally { db.close(); }
  return out;
}

export function writeSchedule(version: string, patch: { cutAt?: string; landBy?: string; freezeFrom?: string; freezeUntil?: string; publishAt?: string; rehearsalAt?: string }, by: string, root?: string,
  approveIfScheduled?: () => void): ScheduleRow {
  validateVersion(version);
  const db = open(root);
  try {
    return transaction(db, () => {
      const previous = db.query('SELECT * FROM release_schedules WHERE version = ?').get(version) as StoredSchedule | null;
      // The flip owns only an absent row. BEGIN IMMEDIATE serializes the check with manual edits.
      if (approveIfScheduled && previous) {
        approveIfScheduled();
        return scheduleRow(previous);
      }
      const cutAt = patch.cutAt ?? previous?.cut_at;
      if (!cutAt) throw new CliUserError('새 판에는 --cut-at 이 필요하다');
      const landBy = patch.landBy ?? previous?.land_by ?? null;
      const freezeFrom = patch.freezeFrom ?? previous?.freeze_from ?? null;
      const freezeUntil = patch.freezeUntil ?? previous?.freeze_until ?? null;
      const publishAt = patch.publishAt ?? previous?.publish_at ?? null;
      const rehearsalAt = patch.rehearsalAt ?? previous?.rehearsal_at ?? null;
      if (rehearsalAt && Date.parse(rehearsalAt) >= Date.parse(cutAt)) throw new CliUserError('리허설 시각은 컷보다 앞서야 한다');
      if (publishAt && Date.parse(publishAt) <= Date.parse(cutAt)) throw new CliUserError('발행 시각은 컷보다 뒤여야 한다');
      if (Boolean(freezeFrom) !== Boolean(freezeUntil) || (freezeFrom && freezeUntil && Date.parse(freezeFrom) >= Date.parse(freezeUntil))) throw new CliUserError('동결 시작·끝은 함께 주고 시작이 끝보다 앞서야 한다');
      if (previous && previous.cut_at === cutAt && previous.land_by === landBy && previous.freeze_from === freezeFrom && previous.freeze_until === freezeUntil && (previous.publish_at ?? null) === publishAt && (previous.rehearsal_at ?? null) === rehearsalAt) return scheduleRow(previous);
      const at = new Date().toISOString();
      db.query(`INSERT INTO release_schedules (version, cut_at, land_by, freeze_from, freeze_until, publish_at, rehearsal_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(version) DO UPDATE SET cut_at=excluded.cut_at, land_by=excluded.land_by, freeze_from=excluded.freeze_from, freeze_until=excluded.freeze_until, publish_at=excluded.publish_at, rehearsal_at=excluded.rehearsal_at, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
        .run(version, cutAt, landBy, freezeFrom, freezeUntil, publishAt, rehearsalAt, at, by);
      for (const [field, from, to] of [
        ['cut_at', previous?.cut_at ?? null, cutAt], ['land_by', previous?.land_by ?? null, landBy],
        ['freeze_from', previous?.freeze_from ?? null, freezeFrom], ['freeze_until', previous?.freeze_until ?? null, freezeUntil],
        ['publish_at', previous?.publish_at ?? null, publishAt], ['rehearsal_at', previous?.rehearsal_at ?? null, rehearsalAt],
      ] as const) {
        if (from !== to) record(db, version, { at, by, id: '@version', field, from, to, released: releasedVersion(root), dev: devVersion() });
      }
      // A failed config rename aborts both the insert and its history.
      approveIfScheduled?.();
      return { version, cutAt, landBy, ...(publishAt ? { publishAt } : {}), ...(rehearsalAt ? { rehearsalAt } : {}), updatedAt: at, updatedBy: by };
    });
  } finally { db.close(); }
}

function transaction<T>(db: Database, work: () => T): T {
  if (readOnlyLedgers.has(db)) refuseAnotherHouse(db.filename);
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
/** Read-only counterpart: one deferred transaction so a snapshot never mixes rows from before and after a concurrent write. */
function readTransaction<T>(db: Database, work: () => T): T {
  db.exec('BEGIN DEFERRED');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

type EventRow = { seq: number; at: string; by: string; feature_id: string; version: string; field: string; from: string; to: string; released: string; dev: string; reason: string | null; generation: number | null };
function decode(value: string | null): unknown { return value === null ? null : JSON.parse(value); }
function historyRow(row: EventRow): ChecklistHistory {
  return { at: row.at, by: row.by, id: row.feature_id, field: row.field, from: decode(row.from), to: decode(row.to), released: row.released, dev: row.dev,
    ...(row.reason !== null ? { reason: row.reason } : {}), ...(row.generation !== null ? { generation: row.generation } : {}) };
}
function record(db: Database, version: string, entry: ChecklistHistory): void {
  db.query('INSERT INTO events (at, by, feature_id, version, field, "from", "to", released, dev, reason, generation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(entry.at, entry.by, entry.id, version, entry.field, JSON.stringify(entry.from ?? null), JSON.stringify(entry.to ?? null), entry.released, entry.dev, entry.reason ?? null, entry.generation ?? null);
}
function evidenceRefs(db: Database, version: string, id: string): string[] {
  return (db.query('SELECT ref FROM evidence WHERE feature_id = ? AND version = ? ORDER BY rowid').all(id, version) as Array<{ ref: string }>).map((row) => row.ref);
}
/** PRINCIPLES-LINT done_proof column (JSON { universe, command }) — a malformed value reads as absent. */
function doneProofOf(raw: string | number | null | undefined): ChecklistItem['doneProof'] | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const v = JSON.parse(raw) as { universe?: unknown; command?: unknown };
    return typeof v.universe === 'string' && typeof v.command === 'string' ? { universe: v.universe, command: v.command } : undefined;
  } catch { return undefined; }
}
/** CELL-DATA-POINTER data_pointer column (JSON { paths?, commands?, note? }) — malformed values read as absent. */
function dataPointerOf(raw: string | number | null | undefined): ChecklistItem['dataPointer'] | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const v = JSON.parse(raw) as { paths?: unknown; commands?: unknown; note?: unknown };
    if (!v || typeof v !== 'object') return undefined;
    const paths = Array.isArray(v.paths) ? v.paths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : undefined;
    const commands = Array.isArray(v.commands) ? v.commands.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : undefined;
    const note = typeof v.note === 'string' && v.note.trim().length > 0 ? v.note : undefined;
    if (!(paths && paths.length > 0) && !(commands && commands.length > 0)) return undefined;
    return {
      ...(paths && paths.length > 0 ? { paths } : {}),
      ...(commands && commands.length > 0 ? { commands } : {}),
      ...(note ? { note } : {}),
    };
  } catch { return undefined; }
}
function items(db: Database, version: string): ChecklistItem[] {
  const rows = db.query(`SELECT f.id, COALESCE(a.title_override, f.title) AS title, a.owner, a.kind, a.dispatch_kind, a.priority, a.predecessors, a.deadline_version, a.ceo_minutes, a.ceo_date, a.accelerator, a.reserve, a.refs, a.status, a.disposition, a.evidence, a.known_issue, a.body, a.done_criterion, a.done_proof, a.goal_contract, a.data_pointer, a.source, a.updated_at, a.updated_by, f.maker
    FROM assignments a JOIN features f ON f.id = a.feature_id WHERE a.version = ? ORDER BY a.rowid`).all(version) as Array<Record<string, string | number | null>>;
  return rows.map((r) => {
    const evidence = [r.evidence, ...evidenceRefs(db, version, r.id as string)].filter((value) => value !== null).join('\n');
    const dataPointer = dataPointerOf(r.data_pointer);
    return { id: r.id as string, title: r.title as string, status: r.status as ChecklistItem['status'],
      ...(r.owner !== null ? { owner: r.owner as string } : {}), ...(r.kind !== null ? { kind: r.kind as ChecklistItem['kind'] } : {}),
      ...(r.dispatch_kind !== null ? { dispatchKind: r.dispatch_kind as ChecklistItem['dispatchKind'] } : {}),
      ...(r.priority !== null ? { priority: r.priority as ChecklistItem['priority'] } : {}), ...(r.predecessors !== null ? { predecessors: JSON.parse(r.predecessors as string) as string[] } : {}),
      ...(r.deadline_version !== null ? { deadlineVersion: r.deadline_version as string } : {}),
      ...(r.ceo_minutes !== null ? { ceoMinutes: r.ceo_minutes as number } : {}), ...(r.ceo_date !== null ? { ceoDate: r.ceo_date as string } : {}),
      ...(r.accelerator === 1 ? { accelerator: true as const } : {}),
      ...(r.reserve === 1 ? { reserve: true as const } : {}),
      ...(r.refs !== null && r.refs !== undefined ? { refs: JSON.parse(r.refs as string) as string[] } : {}),
      ...(r.evidence !== null || evidence ? { evidence } : {}), ...(r.known_issue !== null ? { knownIssue: r.known_issue as string } : {}),
      ...(r.body !== null ? { body: r.body as string } : {}), ...(r.done_criterion !== null ? { doneCriterion: r.done_criterion as string } : {}), ...(doneProofOf(r.done_proof) ? { doneProof: doneProofOf(r.done_proof)! } : {}), ...(r.goal_contract != null ? { contract: JSON.parse(r.goal_contract as string) as ChecklistItem['contract'] } : {}), ...(dataPointer ? { dataPointer } : {}), ...(r.source !== null ? { source: r.source as string } : {}),
      ...(r.disposition !== null ? { disposition: r.disposition as ChecklistItem['disposition'] } : {}),
      ...(r.maker != null ? { maker: r.maker as string } : {}), updatedAt: r.updated_at as string, updatedBy: r.updated_by as string };
  });
}
// Keep the append-only history cursor and the current assignments in the same SQLite snapshot.
export type BoardCursor = { version: string; seq: number; history: ChecklistHistory[] };
export function tailBoard(version: string, prev?: BoardCursor) {
  validateVersion(version);
  importJson(version);
  const db = open();
  try {
    return readTransaction(db, () => {
      const last = prev?.version === version ? prev : undefined;
      const rows = db.query('SELECT * FROM events WHERE version = ? AND seq > ? ORDER BY seq').all(version, last?.seq ?? 0) as EventRow[];
      const history = (last?.history ?? []).concat(rows.map(historyRow));
      const cursor = { version, seq: rows.at(-1)?.seq ?? last?.seq ?? 0, history };
      const data = { version, released: releasedVersion(), dev: devVersion(), items: items(db, version), history };
      return { data, cursor, rowsRead: rows.length };
    });
  } finally { db.close(); }
}

function snapshot(db: Database, version: string, released: string, dev: string): Checklist {
  const rows = db.query('SELECT * FROM events WHERE version = ? ORDER BY seq').all(version) as EventRow[];
  return { version, released, dev, items: items(db, version), history: rows.map(historyRow) };
}
function putItem(db: Database, version: string, item: ChecklistItem): void {
  const feature = db.query('SELECT title FROM features WHERE id = ?').get(item.id) as { title: string } | null;
  if (!feature && db.query('SELECT 1 FROM feature_renames WHERE old_id = ?').get(item.id)) throw new CliUserError(`Cell id was already renamed: ${item.id}`);
  if (!feature) db.query('INSERT INTO features (id, title, owner, kind, created_at, maker) VALUES (?, ?, ?, ?, ?, ?)').run(item.id, item.title, item.owner ?? null, item.kind ?? null, item.updatedAt, item.maker ?? null);
  // features.owner/kind follow the latest assignment so details() and the checklist never disagree after a set.
  else if (item.owner !== undefined || item.kind !== undefined) db.query('UPDATE features SET owner = COALESCE(?, owner), kind = COALESCE(?, kind) WHERE id = ?').run(item.owner ?? null, item.kind ?? null, item.id);
  db.query(`INSERT INTO assignments (feature_id, version, status, disposition, evidence, title_override, owner, kind, dispatch_kind, priority, predecessors, deadline_version, ceo_minutes, ceo_date, accelerator, reserve, refs, known_issue, body, done_criterion, done_proof, goal_contract, data_pointer, source, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(feature_id, version) DO UPDATE SET status=excluded.status, disposition=excluded.disposition, evidence=excluded.evidence, owner=excluded.owner, kind=excluded.kind, dispatch_kind=excluded.dispatch_kind, priority=excluded.priority, predecessors=excluded.predecessors, deadline_version=excluded.deadline_version, ceo_minutes=excluded.ceo_minutes, ceo_date=excluded.ceo_date, accelerator=excluded.accelerator, reserve=excluded.reserve, refs=excluded.refs, known_issue=excluded.known_issue, body=excluded.body, done_criterion=excluded.done_criterion, done_proof=excluded.done_proof, goal_contract=excluded.goal_contract, data_pointer=excluded.data_pointer, source=excluded.source, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
    .run(item.id, version, item.status, item.disposition ?? null, item.evidence ?? null, feature && feature.title !== item.title ? item.title : null, item.owner ?? null, item.kind ?? null, item.dispatchKind ?? null, item.priority ?? null, item.predecessors ? JSON.stringify(item.predecessors) : null, item.deadlineVersion ?? null, item.ceoMinutes ?? null, item.ceoDate ?? null, item.accelerator === true ? 1 : null, item.reserve === true ? 1 : null, item.refs?.length ? JSON.stringify(item.refs) : null, item.knownIssue ?? null, item.body ?? null, item.doneCriterion ?? null, item.doneProof ? JSON.stringify(item.doneProof) : null, item.contract ? JSON.stringify(item.contract) : null, item.dataPointer ? JSON.stringify(item.dataPointer) : null, item.source ?? null, item.updatedAt, item.updatedBy);
}
function jsonHash(contents: string | Buffer): string { return createHash('sha256').update(contents).digest('hex'); }

/**
 * When did the ledger take this item away from `version`? A `move` out of it, a `remove` at it, or (carry-forward
 * without a move event) the item now living in another version. null = never left — a JSON-only item is new.
 * OP 10-02: without this, an old build's checklist.json re-added items the ledger had moved or removed (duplicates).
 */
function ledgerLeftAt(db: Database, id: string, version: string): string | null {
  const event = db.query(`SELECT MAX(at) AS at FROM events WHERE feature_id = ? AND
    ((field = 'move' AND "from" = ?) OR (field = 'remove' AND version = ?))`).get(id, JSON.stringify(version), version) as { at: string | null };
  const elsewhere = db.query('SELECT MAX(updated_at) AS at FROM assignments WHERE feature_id = ? AND version <> ?').get(id, version) as { at: string | null };
  const times = [event.at, elsewhere.at].filter((t): t is string => typeof t === 'string');
  return times.length ? times.sort().at(-1)! : null;
}

function importOnDb(db: Database, version: string, preview = false): boolean {
  const previous = db.query('SELECT json_hash FROM imported_versions WHERE version = ?').get(version) as { json_hash: string | null } | null;
  const path = jsonPath(version);
  if (!existsSync(path)) {
    if (!previous) db.query('INSERT INTO imported_versions (version) VALUES (?)').run(version);
    return false;
  }
  const contents = readFileSync(path);
  const hash = jsonHash(contents);
  if (previous && previous.json_hash === hash) return false;
  const data = JSON.parse(contents.toString('utf8')) as Checklist;
  if (data.version !== version) throw new CliUserError(`체크리스트 판 불일치: ${path}`);
  if (!Array.isArray(data.items) || !Array.isArray(data.history)) throw new CliUserError(`잘못된 체크리스트: ${path}`);
  const duplicate = new Set<string>();
  for (const item of data.items) {
    if (!item.id?.trim() || !item.title?.trim() || duplicate.has(item.id) || !['green', 'yellow', 'red', 'done'].includes(item.status)) throw new CliUserError(`잘못된 체크리스트 칸: ${version} ${item.id}`);
    duplicate.add(item.id);
  }
  if (!previous) {
    for (const item of data.items) {
      if (db.query('SELECT 1 FROM feature_renames WHERE old_id = ?').get(item.id)) continue;
      const existing = db.query('SELECT title FROM features WHERE id = ?').get(item.id) as { title: string } | null;
      // Keep a legacy per-version title until an explicit retitle unifies the feature identity.
      if (!existing) putItem(db, version, item);
      else {
        db.query('INSERT OR IGNORE INTO assignments (feature_id, version, status, disposition, evidence, title_override, owner, kind, dispatch_kind, priority, predecessors, deadline_version, ceo_minutes, ceo_date, accelerator, reserve, refs, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(item.id, version, item.status, item.disposition ?? null, item.evidence ?? null, item.title === existing.title ? null : item.title, item.owner ?? null, item.kind ?? null, item.dispatchKind ?? null, item.priority ?? null, item.predecessors ? JSON.stringify(item.predecessors) : null, item.deadlineVersion ?? null, item.ceoMinutes ?? null, item.ceoDate ?? null, item.accelerator === true ? 1 : null, item.reserve === true ? 1 : null, item.refs?.length ? JSON.stringify(item.refs) : null, item.updatedAt, item.updatedBy);
      }
    }
    for (const entry of data.history) record(db, version, entry);
    db.query('INSERT INTO imported_versions (version, json_hash, imported_at) VALUES (?, ?, ?)').run(version, hash, new Date().toISOString());
    return true;
  }

  const ledger = new Map(items(db, version).map((item) => [item.id, item]));
  const changed: string[] = [];
  let added = 0;
  const ledgerWonIds: string[] = [];
  const leftIds: string[] = [];
  for (const item of data.items) {
    const current = ledger.get(item.id);
    if (!current) {
      // A renamed identity cannot be recreated by a stale snapshot.
      if (db.query('SELECT 1 FROM feature_renames WHERE old_id = ?').get(item.id)) { leftIds.push(item.id); continue; }
      // Moved or removed in the ledger: only a JSON edit made after that may bring it back.
      const leftAt = ledgerLeftAt(db, item.id, version);
      if (leftAt && !(Date.parse(item.updatedAt) > Date.parse(leftAt))) { leftIds.push(item.id); continue; }
      const feature = db.query('SELECT title FROM features WHERE id = ?').get(item.id) as { title: string } | null;
      putItem(db, version, item);
      if (feature && feature.title !== item.title) db.query('UPDATE assignments SET title_override = ? WHERE feature_id = ? AND version = ?').run(item.title, item.id, version);
      added++;
      changed.push(item.id);
      record(db, version, { at: new Date().toISOString(), by: item.updatedBy, id: item.id, field: 'reimport', from: null, to: item, released: data.released, dev: data.dev });
      continue;
    }
    const fields = ['title', 'status', 'evidence', 'knownIssue', 'owner', 'disposition', 'kind', 'dispatchKind', 'priority', 'predecessors', 'deadlineVersion', 'ceoMinutes', 'ceoDate', 'accelerator', 'reserve', 'refs', 'body', 'doneCriterion', 'source'] as const;
    const baseEvidence = (db.query('SELECT evidence FROM assignments WHERE feature_id = ? AND version = ?').get(item.id, version) as { evidence: string | null }).evidence ?? undefined;
    const preserveRefs = item.evidence === baseEvidence || item.evidence === current.evidence;
    const differs = fields.some((field) => field === 'evidence'
      ? (!preserveRefs && current.evidence !== item.evidence)
      : JSON.stringify(current[field]) !== JSON.stringify(item[field]));
    if (!differs) continue;
    if (!(Date.parse(item.updatedAt) > Date.parse(current.updatedAt))) {
      ledgerWonIds.push(item.id);
      continue;
    }
    const incoming: ChecklistItem = { ...current, status: item.status, updatedAt: item.updatedAt, updatedBy: item.updatedBy };
    for (const field of fields) {
      if (field === 'status') continue;
      if (field === 'evidence' && preserveRefs) continue;
      if (item[field] === undefined) delete (incoming as unknown as Record<string, unknown>)[field];
      else (incoming as unknown as Record<string, unknown>)[field] = item[field];
    }
    if (!preserveRefs) db.query('DELETE FROM evidence WHERE feature_id = ? AND version = ?').run(item.id, version);
    const persisted = preserveRefs ? { ...incoming, evidence: baseEvidence } : incoming;
    putItem(db, version, persisted);
    if (incoming.title !== current.title) {
      db.query('UPDATE assignments SET title_override = ? WHERE feature_id = ? AND version = ?')
        .run(incoming.title === (db.query('SELECT title FROM features WHERE id = ?').get(item.id) as { title: string }).title ? null : incoming.title, item.id, version);
    }
    changed.push(item.id);
    record(db, version, { at: new Date().toISOString(), by: item.updatedBy, id: item.id, field: 'reimport', from: current, to: incoming, released: data.released, dev: data.dev });
  }
  db.query('UPDATE imported_versions SET json_hash = ?, imported_at = ? WHERE version = ?').run(hash, new Date().toISOString(), version);
  if (preview) return false;
  const ledgerWon = ledgerWonIds.length;
  debug.log('release.features', 'reimported', { version, changed: changed.length - added, added, ledgerWon, notReadded: leftIds.length });
  // Two separate lines: what was taken from the old build's JSON, and where the JSON differs but the ledger is newer
  // (a conflict a person should know about even though nothing changed in the ledger).
  if (changed.length) console.error(`⚠ checklist ${version}: 옛 판이 checklist.json 에 쓴 ${changed.length}칸을 다시 들였다(${changed.slice(0, 5).join(', ')})`);
  if (leftIds.length) console.error(`⚠ checklist ${version}: 원장에서 옮기거나 지운 칸 ${leftIds.length}은 옛 판 checklist.json 에 남아 있어도 다시 넣지 않았다(${leftIds.slice(0, 5).join(', ')})`);
  if (ledgerWon) console.error(`⚠ checklist ${version}: 옛 판 checklist.json 과 원장이 다르다 — 원장이 더 새로워 원장 값 유지 ${ledgerWon}칸(${ledgerWonIds.slice(0, 5).join(', ')})`);
  return false;
}
export function importJson(version: string): boolean {
  validateVersion(version);
  if (!existsSync(jsonPath(version)) || anotherHouse(releaseLedgerRoot())) return false; // a read by another house brings no legacy JSON in
  const db = open();
  try {
    const imported = transaction(db, () => importOnDb(db, version));
    if (imported) debug.log('release.features', 'imported', { version });
    return imported;
  } finally { db.close(); }
}
function importLegacyAll(): void {
  if (anotherHouse(releaseLedgerRoot())) return;
  const db = open();
  try {
    const imported = transaction(db, () => legacyVersions().filter((version) => importOnDb(db, version)));
    for (const version of imported) debug.log('release.features', 'imported', { version });
  } finally { db.close(); }
}

/** `root` reads another ledger (no legacy JSON import there); omitted = the default ledger as before. */
export function list(version: string, released?: string, dev = devVersion(), root?: string): Checklist {
  validateVersion(version);
  if (root === undefined) importJson(version);
  released ??= releasedVersion(root);
  const db = open(root);
  try { return readTransaction(db, () => snapshot(db, version, released, dev)); } finally { db.close(); }
}

/** The checklist API supplies its existing validation, field ordering and legacy history shape. */
export interface ChecklistCollision { version: string; owner?: string; title: string }

export function mutate(version: string, released: string, dev: string, apply: (data: Checklist, otherItems: (id: string) => ChecklistCollision[], readVersion: (version: string) => Checklist) => boolean, verifyWrite?: (stored: Checklist) => void): Checklist {
  validateVersion(version);
  // COORD-HA ①(RFC-loop-agent-map §A8b): a write carries the generation this process saw; a stale one is refused only
  // under hq.boardFencing 'enforce' (default shadow = write and log). The lease is read ONCE, before the write transaction —
  // with an ssh arbiter a lease read inside the transaction would hold the ledger write lock across the network.
  // Only 'enforce' (opt-in) re-reads once inside the transaction just before writing, so a lease taken over meanwhile
  // still rolls the write back; shadow never touches the lease under the lock.
  const hq = getUserConfig().hq;
  const writerGeneration = hq ? hqLease().readSeenGeneration(hqLease().hqSeenGenerationPath(hq)) : null;
  let recordedGeneration: number | null = null;
  let firstMeasured = false;
  if (hq) {
    let lease: ReturnType<typeof readHqLease>['record'] | undefined;
    try { lease = hqLease().readHqLease({ config: hq }).record; }
    catch (error) { debug.log('hq.fence', 'board-lease-unmeasured', { writer: writerGeneration, version, reason: String(error).slice(0, 200) }); }
    // A missing lease (null) and a broken one (parseLease throws → caught above with its reason) are both «unmeasured».
    if (lease === null) debug.log('hq.fence', 'board-lease-unmeasured', { writer: writerGeneration, version, reason: 'no-lease' });
    if (lease) {
      firstMeasured = true;
      recordedGeneration = writerGeneration;
      if (writerGeneration !== null && writerGeneration < lease.generation) {
        debug.log('hq.fence', 'board-stale-write', { writer: writerGeneration, lease: lease.generation, version });
        if (hq.boardFencing === 'enforce') throw new CliUserError(`낡은 세대 ${writerGeneration} < ${lease.generation} — 쓰기 거부`);
      }
    }
  }
  const db = open();
  try {
    let imported = false;
    const result = transaction(db, () => {
      imported = importOnDb(db, version);
      const data = snapshot(db, version, released, dev);
      const before = new Map(data.items.map((item) => [item.id, JSON.stringify(item)]));
      const count = data.history.length;
      if (apply(data, (id) => {
        for (const other of legacyVersions()) if (other !== version) importOnDb(db, other);
        return db.query(`SELECT a.version, a.owner, COALESCE(a.title_override, f.title) AS title
          FROM assignments a JOIN features f ON f.id = a.feature_id
          WHERE a.feature_id = ? AND a.version <> ? ORDER BY a.version`).all(id, version)
          .map((row) => {
            const item = row as { version: string; owner: string | null; title: string };
            return { version: item.version, ...(item.owner !== null ? { owner: item.owner } : {}), title: item.title };
          });
      }, (otherVersion) => {
        validateVersion(otherVersion);
        importOnDb(db, otherVersion);
        return snapshot(db, otherVersion, released, dev);
      })) {
        if (hq?.boardFencing === 'enforce') {
          let late: ReturnType<typeof readHqLease>['record'] = null;
          let lateReason = 'no-lease';
          try { late = hqLease().readHqLease({ config: hq }).record; }
          catch (error) { late = null; lateReason = String(error).slice(0, 200); }
          if (!late) {
            // Unmeasured right before the write: the write still goes through, but carries no generation it cannot vouch for.
            // (Logged only when the first read had measured — an unmeasured first read was already logged once.)
            if (firstMeasured) debug.log('hq.fence', 'board-lease-unmeasured', { writer: writerGeneration, version, reason: lateReason, phase: 'before-write' });
            recordedGeneration = null;
          }
          if (late && writerGeneration !== null && writerGeneration < late.generation) {
            debug.log('hq.fence', 'board-stale-write', { writer: writerGeneration, lease: late.generation, version });
            throw new CliUserError(`낡은 세대 ${writerGeneration} < ${late.generation} — 쓰기 거부`);
          }
        }
        for (const item of data.items) if (before.get(item.id) !== JSON.stringify(item)) {
          const previous = before.get(item.id);
          const evidenceChanged = previous && (JSON.parse(previous) as ChecklistItem).evidence !== item.evidence;
          if (evidenceChanged) db.query('DELETE FROM evidence WHERE feature_id = ? AND version = ?').run(item.id, version);
          const persisted = previous && !evidenceChanged
            ? { ...item, evidence: (db.query('SELECT evidence FROM assignments WHERE feature_id = ? AND version = ?').get(item.id, version) as { evidence: string | null }).evidence ?? undefined }
            : item;
          putItem(db, version, persisted);
        }
        for (const id of before.keys()) if (!data.items.some((item) => item.id === id)) {
          db.query('DELETE FROM evidence WHERE feature_id = ? AND version = ?').run(id, version);
          db.query('DELETE FROM assignments WHERE feature_id = ? AND version = ?').run(id, version);
        }
        for (const entry of data.history.slice(count)) {
          if (recordedGeneration !== null) entry.generation = recordedGeneration;
          record(db, version, entry);
        }
        // A failed read-back must roll back the assignment and its events together.
        verifyWrite?.(snapshot(db, version, released, dev));
      }
      return data;
    });
    if (imported) debug.log('release.features', 'imported', { version });
    return result;
  } finally { db.close(); }
}

export function add(version: string, item: ChecklistItem, released = releasedVersion(), dev = devVersion()): Checklist {
  if (!item.id.trim()) throw new CliUserError('칸 id 가 비었다');
  if (!item.title.trim()) throw new CliUserError('칸 제목이 비었다');
  return mutate(version, released, dev, (data) => {
    if (data.items.some((i) => i.id === item.id)) throw new CliUserError(`이미 있는 칸: ${item.id}`, 'set <id> 로 고친다');
    data.items.push(item);
    data.history.push({ at: item.updatedAt, by: item.updatedBy, id: item.id, field: 'add', from: null, to: item, released, dev });
    return true;
  });
}
export function set(version: string, id: string, patch: Partial<ChecklistItem>, by: string, released = releasedVersion(), dev = devVersion()): Checklist {
  return mutate(version, released, dev, (data) => {
    const item = data.items.find((i) => i.id === id);
    if (!item) throw new CliUserError(`없는 칸: ${id}`, 'list 로 칸 목록을 본다');
    const fields = (['evidence', 'knownIssue', 'owner', 'status', 'disposition', 'kind'] as const).filter((field) => patch[field] !== undefined && patch[field] !== item[field]);
    if (!fields.length) return false;
    const at = new Date().toISOString();
    for (const field of fields) {
      const from = item[field]; const to = patch[field]!;
      (item as unknown as Record<string, unknown>)[field] = to;
      item.updatedAt = at; item.updatedBy = by;
      data.history.push({ at, by, id, field, from: from ?? null, to, released, dev });
    }
    return true;
  });
}
export function remove(version: string, id: string, by: string, released = releasedVersion(), dev = devVersion()): Checklist {
  return mutate(version, released, dev, (data) => {
    const index = data.items.findIndex((i) => i.id === id);
    if (index < 0) throw new CliUserError(`없는 칸: ${id}`, 'list 로 칸 목록을 본다');
    const [item] = data.items.splice(index, 1);
    data.history.push({ at: new Date().toISOString(), by, id, field: 'remove', from: item, to: null, released, dev });
    return true;
  });
}
/**
 * RELEASE-CHECKLIST-BULK-MOVE: move every id in ONE write transaction — all of them or none.
 * Every id is checked first (present in `from`, absent from `to`, given once); any problem throws before the first UPDATE.
 * No snapshot is built here: the caller reads the board only when it prints JSON.
 */
export function moveMany(ids: readonly string[], from: string, to: string, by: string, released = releasedVersion(), dev = devVersion(), reason?: string, options: { clearDisposition?: boolean } = {}): string[] {
  return moveOnLedger(ids, from, to, by, released, dev, reason, options, false).moved;
}
export function move(id: string, from: string, to: string, by: string, released = releasedVersion(), dev = devVersion(), reason?: string, options: { clearDisposition?: boolean } = {}): Checklist {
  return moveOnLedger([id], from, to, by, released, dev, reason, options, true).snapshot!;
}

export interface RolloverMoveResult {
  readonly from: string;
  readonly to: string;
  readonly moved: readonly string[];
  readonly skippedAlreadyInTarget: readonly string[];
  readonly remainingEligibleInSource: number;
  readonly preserved: readonly { readonly id: string; readonly evidence: string | null; readonly writer: string | null }[];
}

/**
 * RELEASE-ROLLOVER-AT-CUT: atomically move all rollover-eligible yellow cells (excluding signed known-issue verdicts)
 * from `from` into `to` inside ONE SQLite write transaction (`BEGIN IMMEDIATE`). Preserves cell IDs, evidence refs,
 * and effective writer boundaries while leaving 0 eligible yellow cells behind in `from`. Competing or retried runs
 * observe 0 remaining eligible cells and produce 0 duplicates.
 */
export function rolloverMoveYellow(from: string, to: string, by: string, reason = `cut-rollover:${from}->${to}`, released = releasedVersion(), dev = devVersion()): RolloverMoveResult {
  validateVersion(from); validateVersion(to);
  if (from === to) throw new CliUserError('같은 판으로 이월할 수 없다');
  const db = open();
  try {
    let importedFrom = false; let importedTo = false;
    const result = transaction(db, () => {
      importedFrom = importOnDb(db, from); importedTo = importOnDb(db, to);
      const sourceItems = items(db, from);
      const targetItems = items(db, to);
      const targetById = new Map(targetItems.map((row) => [row.id, row] as const));
      const eligible = sourceItems.filter((item) => item.status === 'yellow' && item.disposition !== 'known-issue');
      if (!eligible.length) {
        return { from, to, moved: [], skippedAlreadyInTarget: [], remainingEligibleInSource: 0, preserved: [] };
      }
      const toMove = eligible.filter(item => !targetById.has(item.id));
      const skippedAlreadyInTarget: string[] = [];
      const at = new Date().toISOString();
      const updateAssignment = db.query('UPDATE assignments SET version = ?, updated_at = ?, updated_by = ? WHERE feature_id = ? AND version = ?');
      const updateEvidence = db.query('UPDATE evidence SET version = ? WHERE feature_id = ? AND version = ?');
      const deleteDuplicateSource = db.query('DELETE FROM assignments WHERE feature_id = ? AND version = ?');
      const lastWriterBoundary = db.query("SELECT * FROM events WHERE version = ? AND feature_id = ? AND field IN ('writer', 'claim', 'status') ORDER BY seq DESC LIMIT 1");
      const preserved: Array<{ readonly id: string; readonly evidence: string | null; readonly writer: string | null }> = [];
      for (const item of toMove) {
        const boundary = lastWriterBoundary.get(from, item.id) as EventRow | null;
        const writer = boundary?.field === 'writer' ? historyRow(boundary) : null;
        updateAssignment.run(to, at, by, item.id, from);
        updateEvidence.run(to, item.id, from);
        record(db, to, { at, by, id: item.id, field: 'move', from, to, released, dev, reason });
        record(db, to, { at: writer?.at ?? at, by: writer?.by ?? by, id: item.id, field: 'writer', from: null, to: writer?.to ?? null, released, dev, reason: `carry writer from ${from}` });
        preserved.push({ id: item.id, evidence: item.evidence ?? null, writer: item.writer?.seat ?? null });
      }
      for (const source of eligible) {
        const { id } = source;
        const target = targetById.get(id);
        if (!target) continue;
        const { extra, merged } = mergeRolloverEvidence(target, source);
        // Preserve the target's appended evidence and the original authors of carried refs.
        const rows = db.query('SELECT ref, at, by FROM evidence WHERE feature_id = ? AND version = ?')
          .all(id, from) as Array<{ ref: string; at: string; by: string }>;
        const provenance = new Map(rows.map(row => [row.ref, row]));
        for (const line of extra) {
          const author = provenance.get(line);
          db.query('INSERT INTO evidence (feature_id, version, ref, at, by) VALUES (?, ?, ?, ?, ?)')
            .run(id, to, line, author?.at ?? source.updatedAt, author?.by ?? source.updatedBy);
        }
        db.query('DELETE FROM evidence WHERE feature_id = ? AND version = ?').run(id, from);
        db.query('UPDATE assignments SET refs = ?, priority = ?, updated_at = ?, updated_by = ? WHERE feature_id = ? AND version = ?')
          .run(JSON.stringify(merged.refs) ?? null, merged.priority ?? null, at, by, id, to);
        record(db, to, { at, by, id, field: 'rollover.merge', released, dev, reason,
          from: { version: from, evidence: source.evidence, refs: source.refs, priority: source.priority }, to: merged });
        skippedAlreadyInTarget.push(id);
        deleteDuplicateSource.run(id, from);
        record(db, from, { at, by, id, field: 'remove', from: { id, version: from }, to: null, released, dev, reason: `${reason}:dedup-already-in-${to}` });
      }
      const remaining = items(db, from).filter((item) => item.status === 'yellow' && item.disposition !== 'known-issue').length;
      return { from, to, moved: toMove.map((item) => item.id), skippedAlreadyInTarget, remainingEligibleInSource: remaining, preserved };
    });
    if (importedFrom) debug.log('release.features', 'imported', { version: from });
    if (importedTo) debug.log('release.features', 'imported', { version: to });
    if (result.moved.length || result.skippedAlreadyInTarget.length) {
      debug.log('release.features', 'cut-rollover-moved', { from, to, moved: result.moved, skipped: result.skippedAlreadyInTarget, remaining: result.remainingEligibleInSource, by });
    }
    return result;
  } finally { db.close(); }
}
function moveOnLedger(ids: readonly string[], from: string, to: string, by: string, released: string, dev: string, reason: string | undefined, options: { clearDisposition?: boolean }, withSnapshot: boolean): { moved: string[]; snapshot?: Checklist } {
  validateVersion(from); validateVersion(to);
  if (from === to) throw new CliUserError('같은 판으로 옮길 수 없다');
  if (!ids.length) throw new CliUserError('옮길 칸 id 가 없다');
  const repeated = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  if (repeated.length) throw new CliUserError(`같은 칸을 두 번 주었다: ${repeated.join(', ')} — 아무 칸도 옮기지 않았다`);
  const db = open();
  try {
    let importedFrom = false; let importedTo = false;
    const result = transaction(db, () => {
      importedFrom = importOnDb(db, from); importedTo = importOnDb(db, to);
      const assignment = db.query<{ goal_contract: string | null }, [string, string]>(
        'SELECT a.goal_contract FROM assignments a JOIN features f ON f.id = a.feature_id WHERE a.feature_id = ? AND a.version = ?');
      const contracts = new Map<string, string>();
      const missing: string[] = [];
      for (const id of ids) {
        const row = assignment.get(id, from);
        if (!row) missing.push(id);
        else if (row.goal_contract != null) contracts.set(id, row.goal_contract);
      }
      if (missing.length) throw new CliUserError(`없는 칸: ${missing.join(', ')}${ids.length > 1 ? ' — 아무 칸도 옮기지 않았다' : ''}`, 'list 로 칸 목록을 본다');
      const target = db.query(`SELECT a.owner, COALESCE(a.title_override, f.title) AS title FROM assignments a JOIN features f ON f.id = a.feature_id
        WHERE a.feature_id = ? AND a.version = ?`);
      const collisions = ids.flatMap((id) => {
        const row = target.get(id, to) as { owner: string | null; title: string } | null;
        return row ? [`${JSON.stringify(id).slice(1, -1)} — ${to} · 담당 ${JSON.stringify(row.owner ?? '-').slice(1, -1)} · ${row.title.replace(/\s+/g, ' ').slice(0, 40)}`] : [];
      });
      if (collisions.length) throw new CliUserError(`이미 있는 칸: ${collisions.join(' / ')}${ids.length > 1 ? ' — 아무 칸도 옮기지 않았다' : ''}`);
      const at = new Date().toISOString();
      const updateAssignment = db.query('UPDATE assignments SET version = ?, updated_at = ?, updated_by = ? WHERE feature_id = ? AND version = ?');
      const clearDisposition = db.query('UPDATE assignments SET disposition = NULL WHERE feature_id = ? AND version = ?');
      const updateEvidence = db.query('UPDATE evidence SET version = ? WHERE feature_id = ? AND version = ?');
      // A writer is version-scoped history. Carry the last effective event, including a null reset,
      // rather than reviving stale target history or renewing the original writer's lease timestamp.
      const lastWriterBoundary = db.query("SELECT * FROM events WHERE version = ? AND feature_id = ? AND field IN ('writer', 'claim', 'status') ORDER BY seq DESC LIMIT 1");
      for (const id of ids) {
        const boundary = lastWriterBoundary.get(from, id) as EventRow | null;
        const writer = boundary?.field === 'writer' ? historyRow(boundary) : null;
        updateAssignment.run(to, at, by, id, from);
        if (options.clearDisposition) clearDisposition.run(id, to);
        updateEvidence.run(to, id, from);
        record(db, to, { at, by, id, field: 'move', from, to, released, dev, ...(reason !== undefined ? { reason } : {}) });
        record(db, to, { at: writer?.at ?? at, by: writer?.by ?? by, id, field: 'writer', from: null, to: writer?.to ?? null, released, dev, reason: `carry writer from ${from}` });
      }
      // A move never rewrites a contract. Verify the stored bytes before committing the batch.
      for (const [id, contract] of contracts) {
        if (assignment.get(id, to)?.goal_contract !== contract)
          throw new CliUserError(`goal_contract 불일치: ${id} (${from} → ${to}) — 아무 칸도 옮기지 않았다`);
      }
      return { moved: [...ids], ...(withSnapshot ? { snapshot: snapshot(db, to, released, dev) } : {}) };
    });
    if (importedFrom) debug.log('release.features', 'imported', { version: from });
    if (importedTo) debug.log('release.features', 'imported', { version: to });
    if (ids.length === 1) debug.log('release.features', 'moved', { id: ids[0], from, to, by });
    else debug.log('release.features', 'moved', { ids: [...ids], count: ids.length, from, to, by });
    return result;
  } catch (error) {
    debug.log('release.features', 'move-failed', {
      from,
      to,
      count: ids.length,
      by,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally { db.close(); }
}
export function retitle(id: string, title: string, by: string, released = releasedVersion(), dev = devVersion(), validate?: (item: ChecklistItem, version: string) => void): void {
  if (!title.trim()) throw new CliUserError('칸 제목이 비었다');
  importLegacyAll();
  const db = open();
  try {
    const changed = transaction(db, () => {
      const old = db.query('SELECT title FROM features WHERE id = ?').get(id) as { title: string } | null;
      if (!old) throw new CliUserError(`없는 칸: ${id}`);
      const versions = db.query('SELECT version, COALESCE(title_override, ?) AS title FROM assignments WHERE feature_id = ? ORDER BY version')
        .all(old.title, id) as Array<{ version: string; title: string }>;
      if (!versions.length) throw new CliUserError(`없는 칸: ${id}`);
      const changed = versions.filter((row) => row.title !== title);
      if (!changed.length && old.title === title) return false;
      // Retitle changes every assignment for this id. Validate every affected
      // version under the same transaction before the first title write.
      for (const { version } of changed) {
        const item = snapshot(db, version, released, dev).items.find((entry) => entry.id === id);
        if (item) validate?.(item, version);
      }
      const at = new Date().toISOString();
      db.query('UPDATE features SET title = ? WHERE id = ?').run(title, id);
      db.query('UPDATE assignments SET title_override = NULL WHERE feature_id = ?').run(id);
      for (const { version, title: previousTitle } of changed) {
        const raw = db.query('SELECT evidence FROM assignments WHERE feature_id = ? AND version = ?').get(id, version) as { evidence: string | null };
        const last = db.query('SELECT "to" AS value FROM events WHERE feature_id = ? AND version = ? AND field = ? ORDER BY seq DESC LIMIT 1')
          .get(id, version, 'dispatch-skip') as { value: string | null } | null;
        const managedLine = last?.value ? JSON.parse(last.value) as string | null : null;
        const priorEvidence = raw.evidence ?? '';
        const nextEvidence = withoutDispatchSkipLine(priorEvidence, managedLine);
        if (nextEvidence !== priorEvidence) {
          db.query('UPDATE assignments SET evidence = ? WHERE feature_id = ? AND version = ?').run(nextEvidence || null, id, version);
          record(db, version, { at, by, id, field: 'evidence', from: priorEvidence, to: nextEvidence, released, dev });
          record(db, version, { at, by, id, field: 'dispatch-skip', from: managedLine, to: null, released, dev });
        }
        db.query('UPDATE assignments SET updated_at = ?, updated_by = ? WHERE feature_id = ? AND version = ?').run(at, by, id, version);
        record(db, version, { at, by, id, field: 'title', from: previousTitle, to: title, released, dev });
      }
      return true;
    });
    if (changed) debug.log('release.features', 'retitled', { id, title, by });
  } finally { db.close(); }
}

export interface FeatureRenameRecord {
  oldId: string;
  newId: string;
  renamedAt: string;
  renamedBy: string;
}

export interface RenameFeatureResult {
  from: string;
  to: string;
  versions: string[];
  updatedPredecessors: number;
  renamedAt: string;
  renamedBy: string;
}

/** Read the rename target for an old cell id if it was previously renamed; null otherwise or when unreadable. */
export function renamedTo(id: string, root = releaseLedgerRoot()): FeatureRenameRecord | null {
  const path = join(root, 'release', 'features.sqlite');
  if (!existsSync(path)) return null;
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true, strict: true });
    db.exec('PRAGMA busy_timeout = 250');
    const row = db.query('SELECT old_id, new_id, renamed_at, renamed_by FROM feature_renames WHERE old_id = ?').get(id) as
      { old_id: string; new_id: string; renamed_at: string; renamed_by: string } | null;
    return row ? { oldId: row.old_id, newId: row.new_id, renamedAt: row.renamed_at, renamedBy: row.renamed_by } : null;
  } catch {
    return null;
  } finally { db?.close(); }
}

/** Historical IDs with an explicit ledger alias to this current identity. */
export function previousCellIds(id: string, root = releaseLedgerRoot()): string[] {
  const path = join(root, 'release', 'features.sqlite');
  if (!existsSync(path)) return [];
  const db = new Database(path, { readonly: true, strict: true });
  try {
    db.exec('PRAGMA busy_timeout = 250');
    return (db.query('SELECT r.old_id FROM feature_renames r WHERE r.new_id = ? AND NOT EXISTS (SELECT 1 FROM features f WHERE f.id = r.old_id) ORDER BY r.renamed_at, r.old_id').all(id) as Array<{ old_id: string }>).map(row => row.old_id);
  } finally { db.close(); }
}

/** Atomically rename a cell id across features, assignments, events, evidence, and predecessor references. */
export function rename(oldId: string, newId: string, by: string, released = releasedVersion(), dev = devVersion()): RenameFeatureResult {
  const fromId = oldId.trim();
  const toId = newId.trim();
  if (!fromId || !toId) throw new CliUserError('Cell id cannot be empty');
  if (fromId === toId) throw new CliUserError(`Old and new cell id are the same: ${fromId}`);
  importLegacyAll();
  const db = open();
  try {
    const result = transaction(db, () => {
      const oldFeature = db.query('SELECT id, title, owner, kind, created_at, maker FROM features WHERE id = ?').get(fromId) as
        { id: string; title: string; owner: string | null; kind: string | null; created_at: string; maker: string | null } | null;
      if (!oldFeature) {
        const prior = db.query('SELECT new_id FROM feature_renames WHERE old_id = ?').get(fromId) as { new_id: string } | null;
        if (prior) throw new CliUserError(`Cell ${fromId} was already renamed → ${prior.new_id}`);
        throw new CliUserError(`Cell not found: ${fromId}`);
      }
      const collisionFeature = db.query('SELECT id FROM features WHERE id = ?').get(toId);
      const collisionAssignment = db.query('SELECT version FROM assignments WHERE feature_id = ? LIMIT 1').get(toId) as { version: string } | null;
      if (collisionFeature || collisionAssignment || db.query('SELECT 1 FROM feature_renames WHERE old_id = ?').get(toId)) {
        throw new CliUserError(`Target cell id already exists${collisionAssignment ? ` on ${collisionAssignment.version}` : ''}: ${toId}`);
      }
      const at = new Date().toISOString();
      const versions = (db.query('SELECT version FROM assignments WHERE feature_id = ? ORDER BY version').all(fromId) as Array<{ version: string }>).map((row) => row.version);
      db.query('INSERT INTO features (id, title, owner, kind, created_at, maker) VALUES (?, ?, ?, ?, ?, ?)').run(toId, oldFeature.title, oldFeature.owner, oldFeature.kind, oldFeature.created_at, oldFeature.maker);
      db.query('UPDATE assignments SET feature_id = ?, updated_at = ?, updated_by = ? WHERE feature_id = ?').run(toId, at, by, fromId);
      db.query('UPDATE events SET feature_id = ? WHERE feature_id = ?').run(toId, fromId);
      db.query('UPDATE evidence SET feature_id = ? WHERE feature_id = ?').run(toId, fromId);
      db.query('DELETE FROM features WHERE id = ?').run(fromId);

      const predRows = db.query('SELECT feature_id, version, predecessors FROM assignments WHERE predecessors IS NOT NULL').all() as Array<{ feature_id: string; version: string; predecessors: string }>;
      let updatedPredecessors = 0;
      for (const row of predRows) {
        let parsed: unknown;
        try { parsed = JSON.parse(row.predecessors); } catch { continue; }
        if (!Array.isArray(parsed) || !parsed.includes(fromId)) continue;
        const nextPreds = [...new Set(parsed.map((p) => (p === fromId ? toId : p)))];
        db.query('UPDATE assignments SET predecessors = ?, updated_at = ?, updated_by = ? WHERE feature_id = ? AND version = ?')
          .run(JSON.stringify(nextPreds), at, by, row.feature_id, row.version);
        record(db, row.version, { at, by, id: row.feature_id, field: 'predecessors', from: parsed, to: nextPreds, released, dev, reason: `rename:${fromId}->${toId}` });
        updatedPredecessors++;
      }

      for (const version of versions) {
        record(db, version, { at, by, id: toId, field: 'rename', from: fromId, to: toId, released, dev });
      }
      db.query('DELETE FROM feature_renames WHERE old_id = ?').run(toId);
      db.query('UPDATE feature_renames SET new_id = ? WHERE new_id = ?').run(toId, fromId);
      db.query('INSERT OR REPLACE INTO feature_renames (old_id, new_id, renamed_at, renamed_by) VALUES (?, ?, ?, ?)').run(fromId, toId, at, by);
      return { from: fromId, to: toId, versions, updatedPredecessors, renamedAt: at, renamedBy: by };
    });
    debug.log('release.features', 'renamed', { from: result.from, to: result.to, versions: result.versions, updatedPredecessors: result.updatedPredecessors, by });
    return result;
  } finally { db.close(); }
}
export function evidenceAdd(id: string, version: string, ref: string, by: string, released = releasedVersion(), dev = devVersion()): void {
  validateVersion(version);
  if (!ref.trim()) throw new CliUserError('근거 ref 가 비었다');
  const db = open();
  try {
    const imported = transaction(db, () => {
      const loaded = importOnDb(db, version);
      if (!db.query('SELECT 1 FROM assignments WHERE feature_id = ? AND version = ?').get(id, version)) throw new CliUserError(`없는 칸: ${id}`);
      const at = new Date().toISOString();
      db.query('INSERT INTO evidence (feature_id, version, ref, at, by) VALUES (?, ?, ?, ?, ?)').run(id, version, ref, at, by);
      record(db, version, { at, by, id, field: 'evidence.add', from: null, to: ref, released, dev });
      return loaded;
    });
    if (imported) debug.log('release.features', 'imported', { version });
  } finally { db.close(); }
}
/** DIR-ROUTE-PIN-COORD — which of `ids` are cells registered in the ledger (any release). Read-only and quick (a routing
 *  turn asks it); null when the ledger cannot be read, so a caller keeps its old behaviour instead of guessing. */
export function registeredCellIds(ids: readonly string[], root: string = releaseLedgerRoot()): Set<string> | null {
  const want = [...new Set(ids)];
  if (!want.length) return new Set();
  const path = join(root, 'release', 'features.sqlite');
  if (!existsSync(path)) return null;
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true, strict: true });
    db.exec('PRAGMA busy_timeout = 250');
    const out = new Set<string>();
    for (let i = 0; i < want.length; i += 400) {
      const chunk = want.slice(i, i + 400);
      const rows = db.query(`SELECT id FROM features WHERE id IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as Array<{ id: string }>;
      for (const row of rows) out.add(row.id);
    }
    return out;
  } catch (error) {
    debug.log('release.checklist', 'registered-ids-read-failed', { message: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return null;
  } finally { db?.close(); }
}

/** Kind and owner of the cells among `ids` that any board holds, in the order asked. An unreadable ledger knows none. */
export function cellOwners(ids: readonly string[], root: string = releaseLedgerRoot()): { id: string; kind: string; owner: string | null }[] {
  const path = join(root, 'release', 'features.sqlite');
  if (!ids.length || !existsSync(path)) return [];
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true, strict: true });
    db.exec('PRAGMA busy_timeout = 250');
    const ask = db.query('SELECT id, kind, owner FROM features WHERE id = ?');
    return ids.flatMap(id => { const r = ask.get(id) as { id: string; kind: string | null; owner: string | null } | null; return r ? [{ ...r, kind: r.kind ?? 'code' }] : []; });
  } catch (error) {
    debug.log('release.checklist', 'cell-owners-read-failed', { message: String(error) }, { level: 'warn' });
    return [];
  } finally { db?.close(); }
}

/** When each of these cells was first written down, on any board. A ledger that cannot be read knows none. */
export function cellsMadeAt(ids: readonly string[], root: string = releaseLedgerRoot()): Map<string, string> {
  const path = join(root, 'release', 'features.sqlite');
  if (!ids.length || !existsSync(path)) return new Map();
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true, strict: true });
    db.exec('PRAGMA busy_timeout = 250');
    const ask = db.query('SELECT created_at FROM features WHERE id = ?');
    return new Map(ids.flatMap(id => { const r = ask.get(id) as { created_at: string | null } | null; return r?.created_at ? [[id, r.created_at] as const] : []; }));
  } catch (error) {
    debug.log('release.checklist', 'cells-made-at-read-failed', { message: String(error) }, { level: 'warn' });
    return new Map();
  } finally { db?.close(); }
}

/** What these cells ask for on their newest board: the text, the done-when and the core claims. A cell whose words cannot be read is left out. */
export function cellAsks(ids: readonly string[], root: string = releaseLedgerRoot()): Map<string, { body: string; claims: string[] }> {
  const path = join(root, 'release', 'features.sqlite'), out = new Map<string, { body: string; claims: string[] }>();
  if (!ids.length || !existsSync(path)) return out;
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true, strict: true });
    db.exec('PRAGMA busy_timeout = 250');
    const ask = db.query('SELECT body, done_criterion AS done, goal_contract AS contract FROM assignments WHERE feature_id = ? ORDER BY updated_at DESC LIMIT 1');
    for (const id of ids) {
      const row = ask.get(id) as { body: string | null; done: string | null; contract: string | null } | null;
      if (!row) continue;
      const core = row.contract ? (JSON.parse(row.contract) as { core?: { claim?: unknown }[] }).core ?? [] : [];
      out.set(id, { body: row.body ?? '', claims: [...(row.done ? [row.done] : []), ...core.map(c => String(c?.claim ?? ''))] });
    }
  } catch (error) {
    debug.log('release.checklist', 'cell-asks-read-failed', { message: String(error) }, { level: 'warn' });
  } finally { db?.close(); }
  return out;
}

/** Versions of the requested cells, in the same newest-first order as history(). */
export function historyVersions(ids: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!ids.length) return out;
  const root = releaseLedgerRoot(), path = join(root, 'release', 'features.sqlite');
  // Never migrate or import into the shared ledger during a placement read. Replay pending imports on a private snapshot.
  let db = existsSync(path) ? new Database(path, { readonly: true, strict: true }) : open(root, true);
  try {
    const versions = anotherHouse(root) ? [] : legacyVersions();
    const hashes = versions.length ? new Map((db.query('SELECT version, json_hash FROM imported_versions').all() as Array<{ version: string; json_hash: string | null }>).map(row => [row.version, row.json_hash])) : new Map<string, string | null>();
    if (versions.some(version => hashes.get(version) !== jsonHash(readFileSync(jsonPath(version))))) {
      const copy = Database.deserialize(db.serialize(), { strict: true });
      db.close();
      db = copy;
      db.exec('PRAGMA foreign_keys = ON');
      for (const version of versions) importOnDb(db, version, true);
    }
    const rows = db.query('SELECT feature_id, version FROM events WHERE feature_id IN (SELECT value FROM json_each(?)) ORDER BY at DESC, seq DESC')
      .all(JSON.stringify([...new Set(ids)])) as Array<{ feature_id: string; version: string }>;
    for (const row of rows) {
      const versions = out.get(row.feature_id) ?? [];
      if (!versions.includes(row.version)) versions.push(row.version);
      out.set(row.feature_id, versions);
    }
    return out;
  } finally { db.close(); }
}

export function history(id: string): Array<ChecklistHistory & { version: string; seq: number }> {
  importLegacyAll();
  const db = open();
  try { return (db.query('SELECT * FROM events WHERE feature_id = ? ORDER BY at, seq').all(id) as EventRow[]).map((row) => ({ ...historyRow(row), version: row.version, seq: row.seq })); }
  finally { db.close(); }
}

/** JUDGE-GREEN-PR-BINDING-LEGACY: per cell, every evidence write (field evidence = the whole text · evidence.add = one line)
 *  and the seats that held it (claim/add/owner targets · writer events) — every release, in time order. One read. */
export function trails(ids: readonly string[], root?: string): Map<string, { writes: Array<{ at: string; by: string; text: string }>; claimants: string[]; writers: string[]; previousIds?: string[] }> {
  const out = new Map<string, { writes: Array<{ at: string; by: string; text: string }>; claimants: string[]; writers: string[]; previousIds?: string[] }>();
  const want = [...new Set(ids)];
  if (!want.length) return out;
  const db = open(root);
  try {
    for (let i = 0; i < want.length; i += 400) {
      const chunk = want.slice(i, i + 400);
      const aliases = db.query(`SELECT r.old_id, r.new_id FROM feature_renames r WHERE r.new_id IN (${chunk.map(() => '?').join(',')}) AND NOT EXISTS (SELECT 1 FROM features f WHERE f.id = r.old_id)`).all(...chunk) as Array<{ old_id: string; new_id: string }>;
      for (const alias of aliases) {
        const trail = out.get(alias.new_id) ?? { writes: [], claimants: [], writers: [] };
        (trail.previousIds ??= []).push(alias.old_id);
        out.set(alias.new_id, trail);
      }
      const rows = db.query(`SELECT * FROM events WHERE feature_id IN (${chunk.map(() => '?').join(',')}) AND field IN ('evidence', 'evidence.add', 'claim', 'add', 'owner', 'writer') ORDER BY at, seq`).all(...chunk) as EventRow[];
      for (const row of rows) {
        const t = out.get(row.feature_id) ?? { writes: [], claimants: [], writers: [] };
        out.set(row.feature_id, t);
        const to = decode(row.to) as unknown;
        const seat = (v: unknown): string | null => typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as { owner?: unknown }).owner === 'string' ? (v as { owner: string }).owner : null;
        if (row.field === 'evidence' || row.field === 'evidence.add') { if (typeof to === 'string' && to) t.writes.push({ at: row.at, by: row.by, text: to }); continue; }
        if (row.field === 'writer') { const w = to && typeof to === 'object' ? (to as { seat?: unknown }).seat : null; if (typeof w === 'string' && !t.writers.includes(w)) t.writers.push(w); continue; }
        const s = seat(to)?.split('/')[0]?.trim();
        if (s && !t.claimants.includes(s)) t.claimants.push(s);
      }
    }
  } finally { db.close(); }
  return out;
}

/** The words a seat that acts as OP begins its own reading of a cell with (`eln butler read`). Any other line it writes is no reading. */
export const OP_READING_MARK = '[op-reading] ';

export interface JudgeHistoryMark {
  takenBack?: { readonly at: string; readonly by: string; readonly from: string; readonly to: string; readonly reason?: string };
  opReading?: { readonly at: string; readonly by: string; readonly text: string };
}

/** Batch-read across all versions: latest green/done -> non-green take-back and latest OP evidence reading per cell. */
export function judgeHistoryMarks(ids: readonly string[], root?: string): Map<string, JudgeHistoryMark> {
  const out = new Map<string, JudgeHistoryMark>();
  const want = [...new Set(ids)];
  if (!want.length) return out;
  importLegacyAll();
  const db = open(root);
  try {
    for (let i = 0; i < want.length; i += 400) {
      const chunk = want.slice(i, i + 400);
      const rows = db.query(`SELECT * FROM events WHERE feature_id IN (${chunk.map(() => '?').join(',')}) AND field IN ('status', 'evidence', 'evidence.add') ORDER BY at, seq`).all(...chunk) as EventRow[];
      for (const row of rows) {
        const entry = out.get(row.feature_id) ?? {};
        out.set(row.feature_id, entry);
        if (row.field === 'status') {
          const from = decode(row.from);
          const to = decode(row.to);
          const by = (row.by ?? '').trim();
          if ((from === 'green' || from === 'done') && to !== 'green' && to !== 'done' && by && by.toUpperCase() !== 'JUDGE-BUTLER') {
            entry.takenBack = { at: row.at, by, from: String(from), to: String(to), ...(row.reason ? { reason: row.reason } : {}) };
          }
          continue;
        }
        if ((row.field === 'evidence' || row.field === 'evidence.add') && isOpFaceSeat(row.by)) {
          const from = decode(row.from);
          const to = decode(row.to);
          const raw = row.field === 'evidence.add'
            ? (typeof to === 'string' ? to.trim() : '')
            : (typeof to === 'string' ? (typeof from === 'string' && to.startsWith(from) ? to.slice(from.length).trim() : to.trim()) : '');
          if (raw.startsWith(OP_READING_MARK)) {
            entry.opReading = { at: row.at, by: row.by.trim().toUpperCase(), text: raw };
          }
        }
      }
    }
  } finally { db.close(); }
  return out;
}

export function details(id: string): { id: string; title: string; owner: string | null; kind: string | null; createdAt: string; evidence: Array<{ version: string; ref: string; at: string; by: string }> } | null {
  importLegacyAll();
  const db = open();
  try {
    const row = db.query('SELECT id, title, owner, kind, created_at FROM features WHERE id = ?').get(id) as { id: string; title: string; owner: string | null; kind: string | null; created_at: string } | null;
    if (!row) return null;
    const evidence = db.query('SELECT version, ref, at, by FROM evidence WHERE feature_id = ? ORDER BY at, rowid').all(id) as Array<{ version: string; ref: string; at: string; by: string }>;
    return { id: row.id, title: row.title, owner: row.owner, kind: row.kind, createdAt: row.created_at, evidence };
  } finally { db.close(); }
}

export function exportJson(version: string, released = releasedVersion(), dev = devVersion()): Checklist {
  const data = list(version, released, dev);
  const path = jsonPath(version);
  assertNotTestWritingOps(path, 'export the checklist ledger');
  if (anotherHouse(releaseLedgerRoot())) refuseAnotherHouse(path);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const contents = `${JSON.stringify(data, null, 2)}\n`;
  try {
    writeFileSync(temp, contents, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } finally { if (existsSync(temp)) rmSync(temp); }
  const db = open();
  try { transaction(db, () => {
    // Track only our bytes: a legacy replacement after rename must remain detectable.
    const hash = jsonHash(contents);
    db.query(`INSERT INTO imported_versions (version, json_hash, imported_at) VALUES (?, ?, ?)
      ON CONFLICT(version) DO UPDATE SET json_hash = excluded.json_hash, imported_at = excluded.imported_at`)
      .run(version, hash, new Date().toISOString());
  }); }
  finally { db.close(); }
  return data;
}
