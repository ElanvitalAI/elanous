// ENT-BUCKET (0.4.12 P0 · accelerator · ENTERPRISE-SPACE.md):
// Enterprise shared bucket HTTP API, SQLite object store, atomic quota enforcement,
// strict cross-org tenant isolation (403), R1 read-only grace / R3 offboarding preservation,
// and an append-only metering ledger (`org_bucket_meter_ledger`).

import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Database } from 'bun:sqlite';
import { nexusRootDir } from '../paths.js';
import type { MemberStore } from './member-store.js';
import { effectiveOrgStatus } from './enterprise-trial-clock.js';
import { migrateOrgLedger, type OrgStatus } from './org-ledger.js';

const SESSION_COOKIE = '__Host-elanous_member_session';
const ORG_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;

export type OrgMembershipRole = 'member' | 'org-admin';
export type OrgMembershipStatus = 'active' | 'grace' | 'revoked';

export interface OrgMembershipRecord {
  readonly orgId: string;
  readonly memberId: string;
  readonly role: OrgMembershipRole;
  readonly status: OrgMembershipStatus;
}

export interface OrgBucketQuota {
  readonly maxBytes: number;
  readonly maxFiles: number;
  readonly maxFileBytes: number;
}

export interface OrgBucketFileSummary {
  readonly orgId: string;
  readonly key: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly uploadedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type BucketMeterOp = 'put' | 'get' | 'delete';

export interface OrgBucketMeterEntry {
  readonly id: string;
  readonly orgId: string;
  readonly memberId: string;
  readonly op: BucketMeterOp;
  readonly key: string;
  readonly bytesDelta: number;
  readonly egressBytes: number;
  readonly storageBytesAfter: number;
  readonly sha256: string;
  readonly recordedAt: string;
}

export interface EnterpriseBucketMembershipPort {
  membershipForMember(memberId: string, orgId: string): OrgMembershipRecord | null;
  quotaForOrg?(orgId: string): OrgBucketQuota | null;
}

export interface EnterpriseBucketApiOptions {
  readonly dbPath: string;
  readonly memberStore: Pick<MemberStore, 'memberForSession'>;
  readonly authenticateMember?: (request: Request) => { id: string } | null;
  readonly membershipPort?: EnterpriseBucketMembershipPort;
  readonly now?: () => Date;
}

function json(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders },
  });
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readSessionToken(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (auth && auth.startsWith('Bearer ')) {
    const bearer = auth.slice(7).trim();
    if (bearer.length > 0) return bearer;
  }
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name === SESSION_COOKIE) {
      const value = part.slice(eq + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

/** Validates and normalizes an object key inside an enterprise bucket (rejects traversal/control chars). */
export function isEnterpriseBucketPath(path: string): boolean {
  return parseBucketRoute(path) !== null;
}

export function validateBucketKey(rawKey: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawKey);
  } catch {
    return null;
  }
  const keyLengthCap = 256; // Source: 내부 문서 `CONDUCTOR` (ENT-BUCKET key length hygiene bound)
  if (!decoded || decoded.length > keyLengthCap) return null;
  if (decoded.startsWith('/') || decoded.endsWith('/')) return null;
  if (decoded.includes('\\') || decoded.includes('\0')) return null;
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null; // Source: RFC 3986 ASCII control-char exclusion
  }
  const segments = decoded.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return null;
  }
  return segments.join('/');
}

interface ParsedRoute {
  readonly orgId: string;
  readonly kind: 'list' | 'file' | 'meter';
  readonly rawKey?: string;
}

function parseBucketRoute(pathname: string): ParsedRoute | null {
  const m = pathname.match(/^\/v1\/orgs\/([^/]+)\/bucket(?:\/(files|meter)(?:\/(.+))?)?$/);
  if (!m) return null;
  const orgId = m[1]!;
  const section = m[2];
  const rest = m[3];
  if (!ORG_ID_RE.test(orgId)) return null;
  if (section === 'meter' && !rest) return { orgId, kind: 'meter' };
  if (section === 'files' && !rest) return { orgId, kind: 'list' };
  if (section === 'files' && rest) return { orgId, kind: 'file', rawKey: rest };
  return null;
}

export function createEnterpriseBucketApi(options: EnterpriseBucketApiOptions) {
  mkdirSync(dirname(options.dbPath), { recursive: true });
  const db = new Database(options.dbPath, { create: true });
  try { chmodSync(options.dbPath, 0o600); } catch { /* ignore on filesystems without POSIX chmod */ }
  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA foreign_keys = ON');
  db.run('PRAGMA busy_timeout = 5000');
  // Memberships and quotas live in the shared member ledger (ENT-LEDGER-UNIFY-8).
  migrateOrgLedger(db);
  db.run(`
    CREATE TABLE IF NOT EXISTS org_bucket_objects (
      org_id TEXT NOT NULL,
      object_key TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      payload BLOB NOT NULL,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (org_id, object_key)
    );
    CREATE TABLE IF NOT EXISTS org_bucket_meter_ledger (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      op TEXT NOT NULL,
      object_key TEXT NOT NULL,
      bytes_delta INTEGER NOT NULL,
      egress_bytes INTEGER NOT NULL,
      storage_bytes_after INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_org_bucket_meter_org_time
      ON org_bucket_meter_ledger (org_id, recorded_at, id);
  `);

  const nowIso = (): string => (options.now ? options.now() : new Date()).toISOString();

  function setOrgMembership(record: OrgMembershipRecord): void {
    const at = nowIso();
    db.query(`
      INSERT INTO org_memberships (org_id, member_id, role, joined_at, left_at, bucket_grace)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(org_id, member_id) DO UPDATE SET
        role = excluded.role,
        left_at = excluded.left_at,
        bucket_grace = excluded.bucket_grace
    `).run(record.orgId, record.memberId, record.role, at, record.status === 'revoked' ? at : null, Number(record.status === 'grace'));
  }

  function setOrgQuota(orgId: string, quota: OrgBucketQuota): void {
    if (!ORG_ID_RE.test(orgId)) throw new Error(`invalid orgId: ${orgId}`);
    if (
      !Number.isSafeInteger(quota.maxBytes) || quota.maxBytes < 0 ||
      !Number.isSafeInteger(quota.maxFiles) || quota.maxFiles < 0 ||
      !Number.isSafeInteger(quota.maxFileBytes) || quota.maxFileBytes < 0
    ) {
      throw new Error('invalid quota bounds');
    }
    db.query(`
      INSERT INTO org_bucket_quotas (org_id, max_bytes, max_files, max_file_bytes, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(org_id) DO UPDATE SET
        max_bytes = excluded.max_bytes,
        max_files = excluded.max_files,
        max_file_bytes = excluded.max_file_bytes,
        updated_at = excluded.updated_at
    `).run(orgId, quota.maxBytes, quota.maxFiles, quota.maxFileBytes, nowIso());
  }

  function resolveMembership(memberId: string, orgId: string, now: string): OrgMembershipRecord | null {
    if (options.membershipPort) return options.membershipPort.membershipForMember(memberId, orgId);
    // The shared ledger is the authority. The route may name the org by id or slug, and an
    // expired enterprise trial reads as grace (ENT-LEDGER-UNIFY-4).
    const row = db.query<{
      org_id: string; member_id: string; role: OrgMembershipRole; left_at: string | null; bucket_grace: number;
      org_status: OrgStatus | 'deleted' | null; plan: string | null; trial_ends_at: string | null;
    }, [string, string, string, string, string]>(`
      SELECT m.org_id, m.member_id, m.role, m.left_at, m.bucket_grace,
        o.status AS org_status, o.plan, o.trial_ends_at
      FROM org_memberships m LEFT JOIN orgs o ON o.id = m.org_id
      WHERE m.member_id = ? AND m.org_id = COALESCE(
        (SELECT id FROM orgs WHERE id = ? OR slug = ? COLLATE NOCASE ORDER BY id = ? DESC LIMIT 1), ?)
    `).get(memberId, orgId, orgId, orgId, orgId);
    if (!row) return null;
    const orgStatus = row.org_status === null || row.org_status === 'deleted'
      ? row.org_status
      : effectiveOrgStatus({ status: row.org_status, plan: row.plan ?? '', trialEndsAt: row.trial_ends_at }, Date.parse(now));
    const status: OrgMembershipStatus =
      row.left_at !== null || orgStatus === 'suspended' || orgStatus === 'deleted' ? 'revoked'
        : row.bucket_grace || orgStatus === 'grace' ? 'grace'
          : 'active';
    return { orgId: row.org_id, memberId: row.member_id, role: row.role, status };
  }

  function resolveQuota(orgId: string): OrgBucketQuota | null {
    if (options.membershipPort?.quotaForOrg) return options.membershipPort.quotaForOrg(orgId);
    const row = db.query(`
      SELECT max_bytes, max_files, max_file_bytes FROM org_bucket_quotas WHERE org_id = ?
    `).get(orgId) as { max_bytes: number; max_files: number; max_file_bytes: number } | null;
    if (!row) return null;
    return { maxBytes: row.max_bytes, maxFiles: row.max_files, maxFileBytes: row.max_file_bytes };
  }

  function usageForOrg(orgId: string): { usedBytes: number; usedFiles: number } {
    const row = db.query(`
      SELECT COALESCE(SUM(size_bytes), 0) AS used_bytes, COUNT(*) AS used_files
      FROM org_bucket_objects WHERE org_id = ?
    `).get(orgId) as { used_bytes: number; used_files: number };
    return { usedBytes: Number(row.used_bytes), usedFiles: Number(row.used_files) };
  }

  function appendMeterRow(entry: Omit<OrgBucketMeterEntry, 'id'>): OrgBucketMeterEntry {
    const id = randomUUID();
    db.query(`
      INSERT INTO org_bucket_meter_ledger
        (id, org_id, member_id, op, object_key, bytes_delta, egress_bytes, storage_bytes_after, sha256, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      entry.orgId,
      entry.memberId,
      entry.op,
      entry.key,
      entry.bytesDelta,
      entry.egressBytes,
      entry.storageBytesAfter,
      entry.sha256,
      entry.recordedAt,
    );
    return { id, ...entry };
  }

  function listMeterEntries(orgId: string): OrgBucketMeterEntry[] {
    const rows = db.query(`
      SELECT id, org_id, member_id, op, object_key, bytes_delta, egress_bytes, storage_bytes_after, sha256, recorded_at
      FROM org_bucket_meter_ledger
      WHERE org_id = ?
      ORDER BY rowid ASC
    `).all(orgId) as Array<{
      id: string;
      org_id: string;
      member_id: string;
      op: BucketMeterOp;
      object_key: string;
      bytes_delta: number;
      egress_bytes: number;
      storage_bytes_after: number;
      sha256: string;
      recorded_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      orgId: r.org_id,
      memberId: r.member_id,
      op: r.op,
      key: r.object_key,
      bytesDelta: r.bytes_delta,
      egressBytes: r.egress_bytes,
      storageBytesAfter: r.storage_bytes_after,
      sha256: r.sha256,
      recordedAt: r.recorded_at,
    }));
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    const route = parseBucketRoute(url.pathname);
    if (!route) return undefined;

    const token = readSessionToken(request);
    const now = nowIso();
    const member = options.authenticateMember ? options.authenticateMember(request)
      : token ? options.memberStore.memberForSession(token, now) : null;
    if (!member) {
      return json(401, { error: 'unauthorized' });
    }

    const membership = resolveMembership(member.id, route.orgId, now);
    if (!membership) {
      return json(403, { error: 'org-forbidden', orgId: route.orgId });
    }
    if (membership.status === 'revoked') {
      return json(403, { error: 'org-membership-revoked', orgId: route.orgId });
    }

    const parsed = { ...route, orgId: membership.orgId };
    const quota = resolveQuota(parsed.orgId);
    if (!quota) {
      return json(403, { error: 'org-quota-unprovisioned', orgId: parsed.orgId });
    }

    const method = request.method.toUpperCase();
    const isWrite = method === 'PUT' || method === 'POST' || method === 'DELETE';
    if (isWrite && membership.status === 'grace') {
      return json(403, { error: 'org-grace-read-only', orgId: parsed.orgId });
    }

    if (parsed.kind === 'meter') {
      if (method !== 'GET') return json(405, { error: 'method-not-allowed' });
      const usage = usageForOrg(parsed.orgId);
      const entries = listMeterEntries(parsed.orgId);
      const totalEgressBytes = entries.reduce((sum, e) => sum + e.egressBytes, 0);
      return json(200, {
        orgId: parsed.orgId,
        usedBytes: usage.usedBytes,
        usedFiles: usage.usedFiles,
        quota,
        totalEgressBytes,
        entries,
      });
    }

    if (parsed.kind === 'list') {
      if (method !== 'GET') return json(405, { error: 'method-not-allowed' });
      const prefix = url.searchParams.get('prefix') ?? '';
      const rows = db.query(`
        SELECT org_id, object_key, content_type, size_bytes, sha256, uploaded_by, created_at, updated_at
        FROM org_bucket_objects
        WHERE org_id = ?
        ORDER BY object_key ASC
      `).all(parsed.orgId) as Array<{
        org_id: string;
        object_key: string;
        content_type: string;
        size_bytes: number;
        sha256: string;
        uploaded_by: string;
        created_at: string;
        updated_at: string;
      }>;
      const files: OrgBucketFileSummary[] = rows
        .filter((r) => !prefix || r.object_key.startsWith(prefix))
        .map((r) => ({
          orgId: r.org_id,
          key: r.object_key,
          contentType: r.content_type,
          sizeBytes: r.size_bytes,
          sha256: r.sha256,
          uploadedBy: r.uploaded_by,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }));
      const usage = usageForOrg(parsed.orgId);
      return json(200, { orgId: parsed.orgId, usedBytes: usage.usedBytes, usedFiles: usage.usedFiles, quota, files });
    }

    // parsed.kind === 'file'
    const key = validateBucketKey(parsed.rawKey ?? '');
    if (!key) {
      return json(400, { error: 'invalid-bucket-key' });
    }

    if (method === 'PUT') {
      const contentLengthHeader = request.headers.get('content-length');
      if (contentLengthHeader) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > quota.maxFileBytes) {
          return json(413, {
            error: 'bucket-quota-exceeded',
            reason: 'max-file-bytes',
            incomingBytes: declared,
            maxFileBytes: quota.maxFileBytes,
          });
        }
      }
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.byteLength > quota.maxFileBytes) {
        return json(413, {
          error: 'bucket-quota-exceeded',
          reason: 'max-file-bytes',
          incomingBytes: bytes.byteLength,
          maxFileBytes: quota.maxFileBytes,
        });
      }
      const contentType = request.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
      const digest = sha256Hex(bytes);

      const tx = db.transaction(() => {
        const existing = db.query(`
          SELECT size_bytes, created_at FROM org_bucket_objects WHERE org_id = ? AND object_key = ?
        `).get(parsed.orgId, key) as { size_bytes: number; created_at: string } | null;
        const usage = usageForOrg(parsed.orgId);
        const previousBytes = existing ? Number(existing.size_bytes) : 0;
        const nextBytes = usage.usedBytes - previousBytes + bytes.byteLength;
        const nextFiles = usage.usedFiles + (existing ? 0 : 1);

        if (nextBytes > quota.maxBytes) {
          return {
            ok: false as const,
            status: 403,
            body: {
              error: 'bucket-quota-exceeded',
              reason: 'max-bytes',
              usedBytes: usage.usedBytes,
              incomingBytes: bytes.byteLength,
              maxBytes: quota.maxBytes,
            },
          };
        }
        if (nextFiles > quota.maxFiles) {
          return {
            ok: false as const,
            status: 403,
            body: {
              error: 'bucket-quota-exceeded',
              reason: 'max-files',
              usedFiles: usage.usedFiles,
              maxFiles: quota.maxFiles,
            },
          };
        }

        const createdAt = existing?.created_at ?? now;
        db.query(`
          INSERT INTO org_bucket_objects
            (org_id, object_key, content_type, size_bytes, sha256, payload, uploaded_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(org_id, object_key) DO UPDATE SET
            content_type = excluded.content_type,
            size_bytes = excluded.size_bytes,
            sha256 = excluded.sha256,
            payload = excluded.payload,
            uploaded_by = excluded.uploaded_by,
            updated_at = excluded.updated_at
        `).run(parsed.orgId, key, contentType, bytes.byteLength, digest, bytes, member.id, createdAt, now);

        const meter = appendMeterRow({
          orgId: parsed.orgId,
          memberId: member.id,
          op: 'put',
          key,
          bytesDelta: bytes.byteLength - previousBytes,
          egressBytes: 0,
          storageBytesAfter: nextBytes,
          sha256: digest,
          recordedAt: now,
        });

        return {
          ok: true as const,
          created: !existing,
          file: {
            orgId: parsed.orgId,
            key,
            contentType,
            sizeBytes: bytes.byteLength,
            sha256: digest,
            uploadedBy: member.id,
            createdAt,
            updatedAt: now,
          },
          usedBytes: nextBytes,
          usedFiles: nextFiles,
          meterId: meter.id,
        };
      });

      const result = tx.immediate();
      if (!result.ok) return json(result.status, result.body);
      return json(result.created ? 201 : 200, {
        file: result.file,
        usedBytes: result.usedBytes,
        usedFiles: result.usedFiles,
        meterId: result.meterId,
      });
    }

    if (method === 'GET') {
      const row = db.query(`
        SELECT content_type, size_bytes, sha256, payload FROM org_bucket_objects WHERE org_id = ? AND object_key = ?
      `).get(parsed.orgId, key) as { content_type: string; size_bytes: number; sha256: string; payload: Uint8Array } | null;
      if (!row) return json(404, { error: 'not-found' });
      const payload = new Uint8Array(row.payload);
      if (sha256Hex(payload) !== row.sha256) {
        return json(500, { error: 'bucket-integrity-mismatch' });
      }
      const usage = usageForOrg(parsed.orgId);
      const meter = appendMeterRow({
        orgId: parsed.orgId,
        memberId: member.id,
        op: 'get',
        key,
        bytesDelta: 0,
        egressBytes: payload.byteLength,
        storageBytesAfter: usage.usedBytes,
        sha256: row.sha256,
        recordedAt: now,
      });
      return new Response(Buffer.from(payload), {
        status: 200,
        headers: {
          'content-type': row.content_type,
          'content-length': String(payload.byteLength),
          'etag': `"${row.sha256}"`,
          'cache-control': 'no-store',
          'x-elanous-org-id': parsed.orgId,
          'x-elanous-meter-id': meter.id,
        },
      });
    }

    if (method === 'DELETE') {
      const tx = db.transaction(() => {
        const existing = db.query(`
          SELECT size_bytes, sha256, uploaded_by FROM org_bucket_objects WHERE org_id = ? AND object_key = ?
        `).get(parsed.orgId, key) as { size_bytes: number; sha256: string; uploaded_by: string } | null;
        if (!existing) return { status: 404 as const };
        if (membership.role !== 'org-admin' && existing.uploaded_by !== member.id) {
          return { status: 403 as const };
        }
        db.query(`DELETE FROM org_bucket_objects WHERE org_id = ? AND object_key = ?`).run(parsed.orgId, key);
        const usage = usageForOrg(parsed.orgId);
        const meter = appendMeterRow({
          orgId: parsed.orgId,
          memberId: member.id,
          op: 'delete',
          key,
          bytesDelta: -Number(existing.size_bytes),
          egressBytes: 0,
          storageBytesAfter: usage.usedBytes,
          sha256: existing.sha256,
          recordedAt: now,
        });
        return { status: 200 as const, usedBytes: usage.usedBytes, usedFiles: usage.usedFiles, meterId: meter.id };
      });
      const res = tx.immediate();
      if (res.status === 404) return json(404, { error: 'not-found' });
      if (res.status === 403) return json(403, { error: 'delete-requires-uploader-or-admin' });
      return json(200, { deleted: true, key, usedBytes: res.usedBytes, usedFiles: res.usedFiles, meterId: res.meterId });
    }

    return json(405, { error: 'method-not-allowed' });
  }

  return {
    handle,
    setOrgMembership,
    setOrgQuota,
    usageForOrg,
    storageForOrg(orgId: string) {
      const quota = resolveQuota(orgId);
      return quota ? { usedBytes: usageForOrg(orgId).usedBytes, limitBytes: quota.maxBytes } : null;
    },
    listMeterEntries,
    close(): void { db.close(); },
  };
}

/** Lazily binds the enterprise shared bucket API under `/v1/orgs/:orgId/bucket/*`. */
export function createEnterpriseBucketRoute(options: {
  readonly memberStore: Pick<MemberStore, 'memberForSession'>;
  readonly authenticateMember?: (request: Request) => { id: string } | null;
  readonly membershipPort?: EnterpriseBucketMembershipPort;
  readonly dbPath?: string;
  readonly now?: () => Date;
}) {
  let api: ReturnType<typeof createEnterpriseBucketApi> | undefined;
  const getApi = () => (api ??= createEnterpriseBucketApi({
    dbPath: options.dbPath ?? join(nexusRootDir(), 'members', 'enterprise-buckets.sqlite'),
    memberStore: options.memberStore,
    authenticateMember: options.authenticateMember,
    ...(options.membershipPort ? { membershipPort: options.membershipPort } : {}),
    ...(options.now ? { now: options.now } : {}),
  }));
  return {
    handle(request: Request): Promise<Response | undefined> | undefined {
      if (!isEnterpriseBucketPath(new URL(request.url).pathname)) return undefined;
      return getApi().handle(request);
    },
    storageForOrg(orgId: string) { return getApi().storageForOrg(orgId); },
    close(): void { api?.close(); api = undefined; },
  };
}
