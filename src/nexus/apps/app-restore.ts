// ── app-restore — 이전 앱 버전으로 복원 (APP-RESTORE-VERSION) ──
//
// `app-versions.ts` 의 producer 계약을 그대로 따른다:
//   1. `versions.get(appId, targetVersionId, environment)` 로 대상 체크포인트를 조회하고 없으면 fail-closed.
//   2. 역사를 덮어쓰지 않고 **새 버전 ID** 와 새 lifecycle event(`action: 'restored'`)·시뮬레이션 영수증을 생성한다.
//   3. `versions.checkpoint(appId, { eventId, trigger: 'restore', summary, thumbnailObjectKey })` 로 복원 체크포인트를 기록한다.
//   4. `requestId` 로 멱등성을 보장하며, 동일 `requestId` 에 다른 인자가 들어오면 `request-conflict` 로 거부한다.

import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ObjectStore } from '../../storage/object-store.js';
import { diffVersionFiles, type VersionFileChange } from '../../app-card/version-note.js';
import { appSourceSnapshotFileDigests } from './app-source-snapshot.js';
import type { AppLifecycleStore } from './app-db.js';
import {
  createAppLifecycleEvent,
  type AppLifecycleEnvironment,
  type AppLifecycleEvent,
} from './app-lifecycle-ledger.js';
import type { AppSimulationStore } from './app-simulation-db.js';
import type { AppVersionCheckpoint, AppVersionStore } from './app-versions.js';

export type AppRestoreErrorCode =
  | 'invalid-request'
  | 'target-not-found'
  | 'source-unavailable'
  | 'request-conflict'
  | 'materialize-failed';

export class AppRestoreError extends Error {
  readonly code: AppRestoreErrorCode;

  constructor(code: AppRestoreErrorCode, message: string) {
    super(message);
    this.name = 'AppRestoreError';
    this.code = code;
  }
}

export interface AppRestoreRequest {
  readonly requestId: string;
  readonly appId: string;
  readonly targetVersionId: string;
  readonly environment: AppLifecycleEnvironment;
  readonly actor?: 'user' | 'system';
  readonly summary?: string;
  readonly newVersionId?: string;
}

export interface AppRestoreResult {
  readonly requestId: string;
  readonly restoredFromVersionId: string;
  readonly restoredFromFingerprint: string;
  readonly checkpoint: AppVersionCheckpoint;
  readonly event: AppLifecycleEvent;
  readonly replayed: boolean;
}

export interface AppRestoreServiceOptions {
  /** 멱등성 원장 SQLite 경로. 생략하면 인메모리 DB 를 사용한다. */
  readonly databasePath?: string;
  readonly lifecycle: Pick<AppLifecycleStore, 'appendEvent' | 'events'>;
  readonly simulations: Pick<AppSimulationStore, 'record' | 'snapshot'>;
  readonly versions: Pick<AppVersionStore, 'get' | 'checkpoint' | 'list'>;
  readonly thumbnails: Pick<ObjectStore, 'head' | 'get' | 'put'>;
  /** 대상 체크포인트의 소스/아티팩트를 새 버전으로 복원하는 호출자 훅. 실패 시 fail-closed. */
  readonly materialize?: (target: AppVersionCheckpoint, nextVersionId: string) => void | Promise<void>;
  /** Actual diff from the current version to the restored contents. Omit when unavailable. */
  readonly fileChanges?: (target: AppVersionCheckpoint) => readonly VersionFileChange[] | Promise<readonly VersionFileChange[]>;
  /** Verified source snapshots for computing the diff automatically. */
  readonly sourceSnapshots?: Pick<ObjectStore, 'get'>;
  readonly now?: () => Date;
  readonly id?: () => string;
}

export interface AppRestoreService {
  restore(request: AppRestoreRequest): Promise<AppRestoreResult>;
  close(): void;
}

const VALID_VERSION_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;

export interface AppDatabaseCopyResult {
  readonly path: string;
  readonly rowsVerified: number;
}

export interface AppDatabaseRestoreResult extends AppDatabaseCopyResult {
  readonly preservedPath: string;
  readonly restoredPath: string;
}

function databaseRows(database: Database): number {
  const tables = database.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
  return tables.reduce((total, table) => {
    const identifier = '"' + table.name.replaceAll('"', '""') + '"';
    const row = database.query('SELECT COUNT(*) AS count FROM ' + identifier).get() as { count?: number } | null;
    return total + Number(row?.count ?? 0);
  }, 0);
}

function readVerifiedDatabase(path: string): { bytes: Uint8Array; rowsVerified: number } {
  if (!existsSync(path)) throw new Error(`database copy is missing: ${path}`);
  const database = new Database(path);
  try {
    const check = database.query('PRAGMA quick_check').get() as { quick_check?: string } | null;
    if (check?.quick_check !== 'ok') throw new Error(`database copy failed quick_check: ${path}`);
    const checkpoint = database.query('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy?: number } | null;
    if (checkpoint && Number(checkpoint.busy) !== 0) throw new Error(`database copy WAL is busy: ${path}`);
    return { bytes: database.serialize(), rowsVerified: databaseRows(database) };
  } finally {
    database.close();
  }
}

function writeVerifiedDatabase(path: string, bytes: Uint8Array, expectedRows: number): void {
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  const database = new Database(path);
  try {
    database.exec('PRAGMA journal_mode = WAL');
    const check = database.query('PRAGMA quick_check').get() as { quick_check?: string } | null;
    if (check?.quick_check !== 'ok' || databaseRows(database) !== expectedRows) throw new Error(`database copy verification failed: ${path}`);
  } finally {
    database.close();
  }
  rmSync(path + '-wal', { force: true });
  rmSync(path + '-shm', { force: true });
}

export function createAppDatabaseCopy(databasePath: string, destinationPath: string): AppDatabaseCopyResult {
  if (databasePath === destinationPath) throw new Error('database copy destination must differ from source');
  if (existsSync(destinationPath)) throw new Error(`database copy already exists: ${destinationPath}`);
  const source = readVerifiedDatabase(databasePath);
  mkdirSync(dirname(destinationPath), { recursive: true, mode: 0o700 });
  const temporaryRoot = mkdtempSync(join(dirname(destinationPath), '.app-copy-'));
  const temporaryPath = join(temporaryRoot, 'copy.sqlite');
  try {
    writeVerifiedDatabase(temporaryPath, source.bytes, source.rowsVerified);
    renameSync(temporaryPath, destinationPath);
    return { path: destinationPath, rowsVerified: source.rowsVerified };
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

export function restoreSelectedAppDatabase(databasePath: string, selectedCopyPath: string, preservedCopyPath: string): AppDatabaseRestoreResult {
  if (new Set([databasePath, selectedCopyPath, preservedCopyPath]).size !== 3) throw new Error('database restore paths must be distinct');
  if (existsSync(preservedCopyPath)) throw new Error(`preserved database copy already exists: ${preservedCopyPath}`);
  const selected = readVerifiedDatabase(selectedCopyPath);
  const current = readVerifiedDatabase(databasePath);
  mkdirSync(dirname(preservedCopyPath), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const preservedRoot = mkdtempSync(join(dirname(preservedCopyPath), '.app-preserve-'));
  const restoredRoot = mkdtempSync(join(dirname(databasePath), '.app-restore-'));
  const preservedTemporary = join(preservedRoot, 'preserved.sqlite');
  const restoredTemporary = join(restoredRoot, 'restored.sqlite');
  try {
    writeVerifiedDatabase(preservedTemporary, current.bytes, current.rowsVerified);
    renameSync(preservedTemporary, preservedCopyPath);
    try {
      writeVerifiedDatabase(restoredTemporary, selected.bytes, selected.rowsVerified);
      rmSync(databasePath + '-wal', { force: true });
      rmSync(databasePath + '-shm', { force: true });
      renameSync(restoredTemporary, databasePath);
    } catch (error) {
      throw new Error(`database restore failed; current data remains at ${databasePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { path: databasePath, restoredPath: databasePath, preservedPath: preservedCopyPath, rowsVerified: selected.rowsVerified };
  } finally {
    rmSync(preservedRoot, { recursive: true, force: true });
    rmSync(restoredRoot, { recursive: true, force: true });
  }
}

function buildRestoreVersionId(targetVersionId: string, token: string): string {
  const safeBase = targetVersionId.replace(/[^A-Za-z0-9._+-]/g, '-').slice(0, 48);
  const safeToken = token.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'r1';
  return `restore-${safeBase}-${safeToken}`;
}

function normalizeSummary(targetVersionId: string, summary?: string): string {
  const raw = (summary ?? `Restored to ${targetVersionId}`).trim();
  if (!raw || raw.length > 240 || /[\r\n\x00-\x1f\x7f]/.test(raw)) {
    throw new AppRestoreError('invalid-request', 'invalid restore summary');
  }
  return raw;
}

function copyThumbnail(
  thumbnails: Pick<ObjectStore, 'head' | 'get' | 'put'>,
  sourceKey: string,
  destinationKey: string,
): void {
  const head = thumbnails.head(sourceKey);
  if (!head.exists || !head.bytes) {
    throw new AppRestoreError('source-unavailable', 'target version thumbnail is unavailable');
  }
  const dir = mkdtempSync(join(tmpdir(), 'app-restore-thumb-'));
  try {
    const tmpFile = join(dir, 'thumb.png');
    thumbnails.get(sourceKey, tmpFile);
    const bytes = readFileSync(tmpFile);
    if (bytes.length === 0) {
      throw new AppRestoreError('source-unavailable', 'target version thumbnail is empty');
    }
    thumbnails.put(destinationKey, bytes, { contentType: 'image/png' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 불변 체크포인트 원장 위에서 이전 버전 복원을 수행하는 서비스.
 * - 이력을 덮어쓰지 않고 항상 새 버전 + `'restored'` 이벤트 + `'restore'` 체크포인트를 남긴다.
 * - `requestId` 단위로 멱등성을 유지하며 재시도 시 동일 결과를 돌려준다.
 */
export function createAppRestoreService(options: AppRestoreServiceOptions): AppRestoreService {
  const dbPath = options.databasePath ?? ':memory:';
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  }
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    if (dbPath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS app_restore_requests (
      request_id TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      result_json TEXT NOT NULL
    )`);
  } catch (error) {
    db.close();
    throw error;
  }

  const now = options.now ?? (() => new Date());
  const nextId = options.id ?? (() => randomUUID());

  return {
    async restore(request: AppRestoreRequest): Promise<AppRestoreResult> {
      const requestId = request.requestId?.trim();
      const appId = request.appId?.trim();
      const targetVersionId = request.targetVersionId?.trim();
      if (!requestId || !appId || !targetVersionId) {
        throw new AppRestoreError('invalid-request', 'requestId, appId, and targetVersionId are required');
      }
      if (request.environment !== 'simulation' && request.environment !== 'live') {
        throw new AppRestoreError('invalid-request', 'environment must be simulation or live');
      }
      const actor = request.actor ?? 'user';
      const summary = normalizeSummary(targetVersionId, request.summary);
      const requestedNewVersionId = request.newVersionId?.trim();
      if (requestedNewVersionId !== undefined && (!VALID_VERSION_ID.test(requestedNewVersionId) || requestedNewVersionId === targetVersionId)) {
        throw new AppRestoreError('invalid-request', 'newVersionId must be a valid distinct version id');
      }

      const canonicalRequest = JSON.stringify({
        appId,
        targetVersionId,
        environment: request.environment,
        actor,
        summary,
        newVersionId: requestedNewVersionId ?? null,
      });
      const requestHash = createHash('sha256').update(canonicalRequest).digest('hex');

      const prior = db
        .query('SELECT request_hash, result_json FROM app_restore_requests WHERE request_id = ?')
        .get(requestId) as { request_hash: string; result_json: string } | null;
      if (prior) {
        if (prior.request_hash !== requestHash) {
          throw new AppRestoreError('request-conflict', `restore request ${requestId} already bound to different parameters`);
        }
        const saved = JSON.parse(prior.result_json) as Omit<AppRestoreResult, 'replayed'>;
        return { ...saved, replayed: true };
      }

      const target = options.versions.get(appId, targetVersionId, request.environment);
      if (!target) {
        throw new AppRestoreError(
          'target-not-found',
          `version ${targetVersionId} not found in ${request.environment} for app ${appId}`,
        );
      }

      const chronological = [...options.versions.list(appId, request.environment)].reverse();
      const targetIndex = chronological.findIndex(version => version.versionId === target.versionId);
      let fileChanges = options.fileChanges ? await options.fileChanges(target) : undefined;
      if (!fileChanges && options.sourceSnapshots) {
        const current = chronological.at(-1);
        if (!current) throw new AppRestoreError('source-unavailable', 'current source snapshot unavailable');
        try {
          const read = (version: AppVersionCheckpoint) => appSourceSnapshotFileDigests({ appSlug: appId, deploymentId: version.versionId, fingerprint: version.fingerprint, objectStore: options.sourceSnapshots! });
          fileChanges = diffVersionFiles(read(current), read(target));
        } catch {
          throw new AppRestoreError('source-unavailable', 'source snapshot unavailable for restore diff');
        }
      }
      const noteInput = fileChanges && targetIndex >= 0
        ? { sentence: `${targetIndex + 1}번째 판과 같은 내용`, files: fileChanges }
        : undefined;

      const token = nextId();
      const newVersionId = requestedNewVersionId ?? buildRestoreVersionId(target.versionId, token);
      if (newVersionId === target.versionId || !VALID_VERSION_ID.test(newVersionId)) {
        throw new AppRestoreError('invalid-request', 'generated restore version id is invalid');
      }

      if (request.environment === 'live' && !options.materialize) {
        throw new AppRestoreError('materialize-failed', 'live restore requires a materializer');
      }
      if (options.materialize) {
        try {
          await options.materialize(target, newVersionId);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new AppRestoreError('materialize-failed', `restore materialization failed: ${detail}`);
        }
      }

      const suffix = token.replace(/[^A-Za-z0-9]/g, '').slice(0, 16) || '1';
      const eventId = `restore-event-${suffix}`;
      const runId = `restore-run-${suffix}`;
      const receiptId = `restore-receipt-${suffix}`;
      const thumbnailObjectKey = `apps/${appId}/versions/${newVersionId}/${target.fingerprint}/${receiptId}.png`;

      copyThumbnail(options.thumbnails, target.thumbnailObjectKey, thumbnailObjectKey);

      const event = createAppLifecycleEvent(
        {
          appId,
          action: 'restored',
          environment: request.environment,
          actor,
          outcome: 'succeeded',
          appVersion: newVersionId,
          appFingerprint: target.fingerprint,
          receiptId,
          runId,
        },
        { now, id: () => eventId },
      );

      options.lifecycle.appendEvent(event);
      options.simulations.record({
        runId,
        events: [
          {
            kind: 'app.sim.step',
            appId,
            runId,
            ts: now().getTime(),
            data: {
              step: 'restore',
              message: summary,
              receiptId,
              restoredFromVersionId: target.versionId,
            },
          },
        ],
        receipts: [
          {
            id: receiptId,
            appId,
            runId,
            appFingerprint: target.fingerprint,
            outcome: 'passed',
            summary,
          },
        ],
      });

      const checkpoint = options.versions.checkpoint(appId, {
        eventId: event.id,
        trigger: 'restore',
        summary,
        thumbnailObjectKey,
        ...(noteInput ? { noteInput } : {}),
      });

      const resultPayload: Omit<AppRestoreResult, 'replayed'> = {
        requestId,
        restoredFromVersionId: target.versionId,
        restoredFromFingerprint: target.fingerprint,
        checkpoint,
        event,
      };
      db.query('INSERT INTO app_restore_requests(request_id, request_hash, result_json) VALUES (?, ?, ?)').run(
        requestId,
        requestHash,
        JSON.stringify(resultPayload),
      );

      return { ...resultPayload, replayed: false };
    },
    close() {
      db.close();
    },
  };
}
