// MEMBER-FILE-SECURE-OPEN (0.4.17 · P1):
// Dedicated member file origin (`files--<handle>.elanous.app`), authenticated proxy streaming,
// atomic quota reservation (member 1 GiB · single file 100 MiB · monthly transfer 10 GiB),
// safe Content-Disposition (`inline` for pdf/image/text; `attachment` for all others incl. SVG/HTML),
// `X-Content-Type-Options: nosniff`, and HTTP `Range` (206 / 416) support.

import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createObjectStore, type ObjectStoreDeps, type StorageConfig } from '../../storage/object-store.js';
import type { MemberStore } from './member-store.js';

export interface MemberFileQuotaPolicy {
  readonly memberStorageBytes: number;
  readonly singleFileBytes: number;
  readonly monthlyTransferBytes: number;
}

const DEFAULT_POLICY_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../graphs/policies/member-file-quota.yaml',
);

function parseYamlInt(yaml: string, key: string): number {
  const match = new RegExp(`^${key}:\\s*(\\d+)\\s*$`, 'm').exec(yaml);
  if (!match) throw new Error(`missing numeric quota policy field: ${key}`);
  const value = Number.parseInt(match[1]!, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`invalid numeric quota policy field: ${key}`);
  }
  return value;
}

export function loadMemberFileQuotaPolicy(policyPath = DEFAULT_POLICY_PATH): MemberFileQuotaPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  return {
    memberStorageBytes: parseYamlInt(raw, 'member_storage_bytes'),
    singleFileBytes: parseYamlInt(raw, 'single_file_bytes'),
    monthlyTransferBytes: parseYamlInt(raw, 'monthly_transfer_bytes'),
  };
}

export type ParsedMemberFileOrigin =
  | { readonly ok: true; readonly handle: string; readonly host: string; readonly origin: string }
  | { readonly ok: false; readonly reason: string };

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse and validate the dedicated member file origin (`files--<handle>.<baseDomain>`).
 * Rejects apex domain, app origins, reserved prefixes, and malformed handles (fail-closed).
 */
export function parseMemberFileOriginHost(
  hostHeader: string | null | undefined,
  baseDomain = 'elanous.app',
): ParsedMemberFileOrigin {
  if (!hostHeader || typeof hostHeader !== 'string') {
    return { ok: false, reason: 'missing-host' };
  }
  const normalized = hostHeader.trim().toLowerCase().replace(/:\d+$/, '');
  if (!normalized || normalized.includes('/') || normalized.includes(' ')) {
    return { ok: false, reason: 'malformed-host' };
  }
  const pattern = new RegExp(`^files--([a-z][a-z0-9_]{2,29})\\.${escapeRegExp(baseDomain.toLowerCase())}$`);
  const match = pattern.exec(normalized);
  if (!match) {
    return { ok: false, reason: 'not-member-file-origin' };
  }
  const handle = match[1]!;
  if (['em_', 'emk_', 'emt_'].some((prefix) => handle.startsWith(prefix))) {
    return { ok: false, reason: 'reserved-handle-prefix' };
  }
  return {
    ok: true,
    handle,
    host: normalized,
    origin: `https://${normalized}`,
  };
}

export function memberFileOriginForHandle(handle: string, baseDomain = 'elanous.app'): string {
  const parsed = parseMemberFileOriginHost(`files--${handle}.${baseDomain}`, baseDomain);
  if (!parsed.ok) throw new Error(`invalid member file handle for origin: ${parsed.reason}`);
  return parsed.origin;
}

const SAFE_INLINE_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'text/plain',
]);

export function sanitizeHeaderFilename(rawPath: string): string {
  const leaf = rawPath.split('/').pop() ?? 'file';
  const cleaned = leaf.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : 'file';
}

export function contentDispositionForMime(contentType: string | undefined, filePath: string): {
  readonly disposition: 'inline' | 'attachment';
  readonly headerValue: string;
} {
  const normalizedMime = (contentType ?? 'application/octet-stream').split(';', 1)[0]!.trim().toLowerCase();
  const disposition: 'inline' | 'attachment' = SAFE_INLINE_MIME_TYPES.has(normalizedMime) ? 'inline' : 'attachment';
  const filename = sanitizeHeaderFilename(filePath);
  return {
    disposition,
    headerValue: `${disposition}; filename="${filename}"`,
  };
}

export type ByteRangeParseResult =
  | { readonly kind: 'full'; readonly start: number; readonly end: number; readonly length: number }
  | { readonly kind: 'partial'; readonly start: number; readonly end: number; readonly length: number }
  | { readonly kind: 'unsatisfiable' };

export function parseSingleByteRange(rangeHeader: string | null | undefined, totalBytes: number): ByteRangeParseResult {
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) {
    return { kind: 'unsatisfiable' };
  }
  if (!rangeHeader || !rangeHeader.trim()) {
    if (totalBytes === 0) return { kind: 'full', start: 0, end: -1, length: 0 };
    return { kind: 'full', start: 0, end: totalBytes - 1, length: totalBytes };
  }
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return { kind: 'unsatisfiable' };
  const spec = trimmed.slice('bytes='.length).trim();
  if (!spec || spec.includes(',')) return { kind: 'unsatisfiable' };
  const dash = spec.indexOf('-');
  if (dash < 0) return { kind: 'unsatisfiable' };
  const startRaw = spec.slice(0, dash).trim();
  const endRaw = spec.slice(dash + 1).trim();
  if (totalBytes === 0) return { kind: 'unsatisfiable' };

  if (startRaw === '') {
    if (!/^\d+$/.test(endRaw)) return { kind: 'unsatisfiable' };
    const suffix = Number.parseInt(endRaw, 10);
    if (suffix <= 0) return { kind: 'unsatisfiable' };
    const start = Math.max(0, totalBytes - suffix);
    const end = totalBytes - 1;
    return { kind: 'partial', start, end, length: end - start + 1 };
  }

  if (!/^\d+$/.test(startRaw)) return { kind: 'unsatisfiable' };
  const start = Number.parseInt(startRaw, 10);
  if (start >= totalBytes) return { kind: 'unsatisfiable' };

  if (endRaw === '') {
    const end = totalBytes - 1;
    return { kind: 'partial', start, end, length: end - start + 1 };
  }
  if (!/^\d+$/.test(endRaw)) return { kind: 'unsatisfiable' };
  const requestedEnd = Number.parseInt(endRaw, 10);
  if (requestedEnd < start) return { kind: 'unsatisfiable' };
  const end = Math.min(requestedEnd, totalBytes - 1);
  return { kind: 'partial', start, end, length: end - start + 1 };
}

export type QuotaReserveOutcome =
  | { readonly ok: true; readonly reservationId: string }
  | { readonly ok: false; readonly reason: 'invalid-bytes' | 'file-too-large' | 'member-storage-quota-exceeded' | 'monthly-transfer-quota-exceeded' };

export interface MemberFileQuotaLedger {
  readonly policy: MemberFileQuotaPolicy;
  reserveUpload(memberId: string, bytes: number, nowMs?: number): QuotaReserveOutcome;
  commitUpload(reservationId: string): boolean;
  reserveDownload(memberId: string, bytes: number, monthKey: string, nowMs?: number): QuotaReserveOutcome;
  commitDownload(reservationId: string): boolean;
  releaseReservation(reservationId: string): boolean;
  usageForMember(memberId: string, monthKey: string): {
    readonly storedBytes: number;
    readonly reservedUploadBytes: number;
    readonly monthlyTransferredBytes: number;
    readonly reservedDownloadBytes: number;
  };
  close(): void;
}

export function monthKeyFromMs(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function openMemberFileQuotaLedger(
  dbPath: string,
  policy: MemberFileQuotaPolicy = loadMemberFileQuotaPolicy(),
): MemberFileQuotaLedger {
  const db = new Database(dbPath, { create: true });
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS member_file_storage_usage (
      member_id TEXT PRIMARY KEY,
      stored_bytes INTEGER NOT NULL DEFAULT 0 CHECK(stored_bytes >= 0)
    );
    CREATE TABLE IF NOT EXISTS member_file_monthly_transfer (
      member_id TEXT NOT NULL,
      month_key TEXT NOT NULL,
      transferred_bytes INTEGER NOT NULL DEFAULT 0 CHECK(transferred_bytes >= 0),
      PRIMARY KEY (member_id, month_key)
    );
    CREATE TABLE IF NOT EXISTS member_file_quota_reservations (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('upload', 'download')),
      month_key TEXT,
      bytes INTEGER NOT NULL CHECK(bytes >= 0),
      status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved', 'committed', 'released')),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS member_file_quota_res_member
      ON member_file_quota_reservations(member_id, kind, status, month_key);
  `);

  function usageForMember(memberId: string, monthKey: string) {
    const stored = (db.query('SELECT stored_bytes FROM member_file_storage_usage WHERE member_id = ?')
      .get(memberId) as { stored_bytes: number } | null)?.stored_bytes ?? 0;
    const resUpload = (db.query(`SELECT COALESCE(SUM(bytes), 0) AS n FROM member_file_quota_reservations
      WHERE member_id = ? AND kind = 'upload' AND status = 'reserved'`)
      .get(memberId) as { n: number }).n;
    const monthly = (db.query('SELECT transferred_bytes FROM member_file_monthly_transfer WHERE member_id = ? AND month_key = ?')
      .get(memberId, monthKey) as { transferred_bytes: number } | null)?.transferred_bytes ?? 0;
    const resDownload = (db.query(`SELECT COALESCE(SUM(bytes), 0) AS n FROM member_file_quota_reservations
      WHERE member_id = ? AND kind = 'download' AND status = 'reserved' AND month_key = ?`)
      .get(memberId, monthKey) as { n: number }).n;
    return {
      storedBytes: stored,
      reservedUploadBytes: resUpload,
      monthlyTransferredBytes: monthly,
      reservedDownloadBytes: resDownload,
    };
  }

  return {
    policy,
    reserveUpload(memberId, bytes, nowMs = Date.now()) {
      if (!memberId.trim() || !Number.isSafeInteger(bytes) || bytes < 0) {
        return { ok: false, reason: 'invalid-bytes' };
      }
      if (bytes > policy.singleFileBytes) {
        return { ok: false, reason: 'file-too-large' };
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const stored = (db.query('SELECT stored_bytes FROM member_file_storage_usage WHERE member_id = ?')
          .get(memberId) as { stored_bytes: number } | null)?.stored_bytes ?? 0;
        const reserved = (db.query(`SELECT COALESCE(SUM(bytes), 0) AS n FROM member_file_quota_reservations
          WHERE member_id = ? AND kind = 'upload' AND status = 'reserved'`)
          .get(memberId) as { n: number }).n;
        if (stored + reserved + bytes > policy.memberStorageBytes) {
          db.exec('COMMIT');
          return { ok: false, reason: 'member-storage-quota-exceeded' };
        }
        const id = randomUUID();
        db.query(`INSERT INTO member_file_quota_reservations (id, member_id, kind, month_key, bytes, status, created_at)
          VALUES (?, ?, 'upload', NULL, ?, 'reserved', ?)`).run(id, memberId, bytes, nowMs);
        db.exec('COMMIT');
        return { ok: true, reservationId: id };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    commitUpload(reservationId) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db.query(`SELECT member_id, bytes FROM member_file_quota_reservations
          WHERE id = ? AND kind = 'upload' AND status = 'reserved'`).get(reservationId) as { member_id: string; bytes: number } | null;
        if (!row) { db.exec('COMMIT'); return false; }
        db.query(`UPDATE member_file_quota_reservations SET status = 'committed' WHERE id = ?`).run(reservationId);
        db.query(`INSERT INTO member_file_storage_usage (member_id, stored_bytes) VALUES (?, ?)
          ON CONFLICT(member_id) DO UPDATE SET stored_bytes = stored_bytes + excluded.stored_bytes`)
          .run(row.member_id, row.bytes);
        db.exec('COMMIT');
        return true;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    reserveDownload(memberId, bytes, monthKey, nowMs = Date.now()) {
      if (!memberId.trim() || !Number.isSafeInteger(bytes) || bytes < 0) {
        return { ok: false, reason: 'invalid-bytes' };
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const monthly = (db.query('SELECT transferred_bytes FROM member_file_monthly_transfer WHERE member_id = ? AND month_key = ?')
          .get(memberId, monthKey) as { transferred_bytes: number } | null)?.transferred_bytes ?? 0;
        const reserved = (db.query(`SELECT COALESCE(SUM(bytes), 0) AS n FROM member_file_quota_reservations
          WHERE member_id = ? AND kind = 'download' AND status = 'reserved' AND month_key = ?`)
          .get(memberId, monthKey) as { n: number }).n;
        if (monthly + reserved + bytes > policy.monthlyTransferBytes) {
          db.exec('COMMIT');
          return { ok: false, reason: 'monthly-transfer-quota-exceeded' };
        }
        const id = randomUUID();
        db.query(`INSERT INTO member_file_quota_reservations (id, member_id, kind, month_key, bytes, status, created_at)
          VALUES (?, ?, 'download', ?, ?, 'reserved', ?)`).run(id, memberId, monthKey, bytes, nowMs);
        db.exec('COMMIT');
        return { ok: true, reservationId: id };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    commitDownload(reservationId) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db.query(`SELECT member_id, month_key, bytes FROM member_file_quota_reservations
          WHERE id = ? AND kind = 'download' AND status = 'reserved'`).get(reservationId) as { member_id: string; month_key: string; bytes: number } | null;
        if (!row) { db.exec('COMMIT'); return false; }
        db.query(`UPDATE member_file_quota_reservations SET status = 'committed' WHERE id = ?`).run(reservationId);
        db.query(`INSERT INTO member_file_monthly_transfer (member_id, month_key, transferred_bytes) VALUES (?, ?, ?)
          ON CONFLICT(member_id, month_key) DO UPDATE SET transferred_bytes = transferred_bytes + excluded.transferred_bytes`)
          .run(row.member_id, row.month_key, row.bytes);
        db.exec('COMMIT');
        return true;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    releaseReservation(reservationId) {
      const changed = Number(
        db.query(`UPDATE member_file_quota_reservations SET status = 'released' WHERE id = ? AND status = 'reserved'`)
          .run(reservationId).changes,
      );
      return changed > 0;
    },
    usageForMember,
    close() { db.close(); },
  };
}

function validateSafeRelativePath(raw: string): string | null {
  if (!raw || raw.startsWith('/') || raw.includes('\\') || raw.includes('\0') || raw.startsWith('members/')) return null;
  let decoded = raw;
  if (raw.includes('%')) {
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (decoded.includes('%') || decoded.includes('\\') || decoded.includes('\0')) return null;
    if ((raw.match(/\//g) ?? []).length !== (decoded.match(/\//g) ?? []).length) return null;
  }
  const parts = decoded.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p))) return null;
  return parts.join('/');
}

export interface MemberFileSecureOpenRequest {
  readonly host: string;
  readonly visibility: 'private' | 'public';
  readonly relPath: string;
  readonly contentType?: string;
  readonly rangeHeader?: string | null;
  readonly authenticatedMemberId?: string | null;
  readonly isolatedTestBucket?: string;
  readonly baseDomain?: string;
  readonly nowMs?: number;
}

export interface MemberFileSecureOpenResponse {
  readonly status: 200 | 206 | 400 | 401 | 403 | 404 | 416 | 429;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  readonly receipt?: {
    readonly origin: string;
    readonly handle: string;
    readonly bucket: string;
    readonly isolated: boolean;
    readonly objectKey: string;
    readonly bytesServed: number;
    readonly disposition: 'inline' | 'attachment';
  };
}

/**
 * Authenticated proxy streaming handler for `files--<handle>.elanous.app`.
 * Enforces dedicated file origin, owner authentication for private files, isolated test bucket,
 * monthly transfer quota reservation, `nosniff`, safe `inline`/`attachment`, and `Range` streaming.
 */
export function handleMemberFileSecureOpen(
  req: MemberFileSecureOpenRequest,
  deps: {
    readonly memberStore: MemberStore;
    readonly storageConfig: StorageConfig;
    readonly quotaLedger: MemberFileQuotaLedger;
    readonly storeDeps?: ObjectStoreDeps;
  },
): MemberFileSecureOpenResponse {
  const baseHeaders: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Referrer-Policy': 'no-referrer',
  };
  const empty = new Uint8Array(0);
  const parsedOrigin = parseMemberFileOriginHost(req.host, req.baseDomain);
  if (!parsedOrigin.ok) {
    return { status: 403, headers: baseHeaders, body: empty };
  }

  const safeRel = validateSafeRelativePath(req.relPath);
  if (!safeRel) {
    return { status: 400, headers: baseHeaders, body: empty };
  }

  const ownerMemberId = deps.memberStore.memberForHandle(parsedOrigin.handle);
  if (!ownerMemberId || !deps.memberStore.activeForAuth(ownerMemberId)) {
    return { status: 404, headers: baseHeaders, body: empty };
  }

  if (req.visibility === 'private') {
    const caller = req.authenticatedMemberId?.trim() ?? '';
    if (!caller) return { status: 401, headers: baseHeaders, body: empty };
    if (!deps.memberStore.activeForAuth(caller) || caller !== ownerMemberId) {
      return { status: 403, headers: baseHeaders, body: empty };
    }
  }

  const prodBucket = req.visibility === 'public' ? deps.storageConfig.publicBucket : deps.storageConfig.bucket;
  const isolated = Boolean(req.isolatedTestBucket);
  if (isolated && prodBucket && req.isolatedTestBucket === prodBucket) {
    return { status: 403, headers: baseHeaders, body: empty };
  }
  const bucket = req.isolatedTestBucket || prodBucket || req.visibility;
  const scopedConfig: StorageConfig = {
    ...deps.storageConfig,
    ...(req.visibility === 'public' ? { publicBucket: bucket } : { bucket }),
  };
  const store = createObjectStore(scopedConfig, deps.storeDeps);
  const objectKey = `members/${parsedOrigin.handle}/${req.visibility}/${safeRel}`;
  const head = store.head(objectKey);
  if (!head.exists) {
    return { status: 404, headers: baseHeaders, body: empty };
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'mfso-stream-'));
  let reservationId: string | null = null;
  try {
    const dest = join(tempDir, 'payload.bin');
    store.get(objectKey, dest);
    const fullBytes = new Uint8Array(readFileSync(dest));
    const totalBytes = fullBytes.byteLength;
    const range = parseSingleByteRange(req.rangeHeader, totalBytes);
    if (range.kind === 'unsatisfiable') {
      return {
        status: 416,
        headers: {
          ...baseHeaders,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes */${totalBytes}`,
        },
        body: empty,
      };
    }

    const nowMs = req.nowMs ?? Date.now();
    const reserve = deps.quotaLedger.reserveDownload(ownerMemberId, range.length, monthKeyFromMs(nowMs), nowMs);
    if (!reserve.ok) {
      return { status: 429, headers: baseHeaders, body: empty };
    }
    reservationId = reserve.reservationId;

    const slice = range.length === 0 ? empty : fullBytes.subarray(range.start, range.end + 1);
    const body = new Uint8Array(slice);
    deps.quotaLedger.commitDownload(reservationId);
    reservationId = null;

    const mime = (req.contentType ?? 'application/octet-stream').trim() || 'application/octet-stream';
    const { disposition, headerValue } = contentDispositionForMime(mime, safeRel);
    const headers: Record<string, string> = {
      ...baseHeaders,
      'Content-Type': mime,
      'Content-Disposition': headerValue,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(body.byteLength),
      'Cache-Control': req.visibility === 'private' ? 'private, no-store' : 'public, max-age=300',
      ...(range.kind === 'partial' ? { 'Content-Range': `bytes ${range.start}-${range.end}/${totalBytes}` } : {}),
    };

    return {
      status: range.kind === 'partial' ? 206 : 200,
      headers,
      body,
      receipt: {
        origin: parsedOrigin.origin,
        handle: parsedOrigin.handle,
        bucket,
        isolated,
        objectKey,
        bytesServed: body.byteLength,
        disposition,
      },
    };
  } finally {
    if (reservationId) deps.quotaLedger.releaseReservation(reservationId);
    rmSync(tempDir, { recursive: true, force: true });
  }
}
