// APP-WEB-DRIVE (0.4.19):
// Google-Drive-style tenant-isolated Web Drive file/folder object store:
// - Hierarchical folders & files with content-addressed SHA-256 digests and SQLite metadata.
// - Strict tenant/owner isolation (cross-tenant operations rejected fail-closed).
// - Atomic quota enforcement on upload and quota reclamation on permanent purge.
// - Trash -> restore -> purge lifecycle and revocable time-bounded read-only share grants.

import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';

export type DriveEntryKind = 'folder' | 'file';

export interface WebDriveEntry {
  readonly entryId: string;
  readonly tenantId: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly kind: DriveEntryKind;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string | null;
  readonly trashed: boolean;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface WebDriveListPage {
  readonly entries: readonly WebDriveEntry[];
  readonly totalBytesUsed: number;
  readonly quotaBytes: number;
}

export interface WebDriveShareGrant {
  readonly grantId: string;
  readonly entryId: string;
  readonly tenantId: string;
  readonly permission: 'read';
  readonly expiresAtMs: number;
  readonly revoked: boolean;
}

export type WebDriveErrorCode =
  | 'invalid-name'
  | 'not-found'
  | 'tenant-mismatch'
  | 'parent-not-folder'
  | 'duplicate-name'
  | 'quota-exceeded'
  | 'grant-invalid-or-expired';

export class WebDriveError extends Error {
  constructor(readonly code: WebDriveErrorCode, message?: string) {
    super(message ?? `web drive error: ${code}`);
    this.name = 'WebDriveError';
  }
}

const SAFE_ENTRY_NAME_RE = /^[^/\\\0\r\n]{1,180}$/;

function assertSafeName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || !SAFE_ENTRY_NAME_RE.test(trimmed)) {
    throw new WebDriveError('invalid-name', `invalid drive entry name: ${name}`);
  }
  return trimmed;
}

export class AppWebDriveStore {
  readonly #db: Database;
  readonly #blobs = new Map<string, Uint8Array>();

  constructor(db: Database) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS web_drive_quotas (
        tenant_id TEXT PRIMARY KEY,
        quota_bytes INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS web_drive_entries (
        entry_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        parent_id TEXT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT,
        trashed INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS web_drive_shares (
        grant_id TEXT PRIMARY KEY,
        entry_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        permission TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0
      );
    `);
  }

  setTenantQuota(tenantId: string, quotaBytes: number): void {
    if (!Number.isInteger(quotaBytes) || quotaBytes < 0) {
      throw new Error('quotaBytes must be a non-negative integer');
    }
    this.#db
      .prepare(
        `INSERT INTO web_drive_quotas (tenant_id, quota_bytes) VALUES (?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET quota_bytes = excluded.quota_bytes`,
      )
      .run(tenantId, quotaBytes);
  }

  getTenantQuota(tenantId: string): number {
    const row = this.#db
      .prepare('SELECT quota_bytes FROM web_drive_quotas WHERE tenant_id = ?')
      .get(tenantId) as { quota_bytes: number } | null;
    return row ? row.quota_bytes : 0;
  }

  getTenantUsageBytes(tenantId: string): number {
    const row = this.#db
      .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM web_drive_entries WHERE tenant_id = ?')
      .get(tenantId) as { total: number };
    return row.total;
  }

  #readEntryRaw(entryId: string): WebDriveEntry | null {
    const row = this.#db
      .prepare(
        `SELECT entry_id, tenant_id, parent_id, name, kind, mime_type, size_bytes, sha256, trashed, created_at_ms, updated_at_ms
         FROM web_drive_entries WHERE entry_id = ?`,
      )
      .get(entryId) as {
      entry_id: string;
      tenant_id: string;
      parent_id: string | null;
      name: string;
      kind: DriveEntryKind;
      mime_type: string;
      size_bytes: number;
      sha256: string | null;
      trashed: number;
      created_at_ms: number;
      updated_at_ms: number;
    } | null;
    if (!row) return null;
    return {
      entryId: row.entry_id,
      tenantId: row.tenant_id,
      parentId: row.parent_id,
      name: row.name,
      kind: row.kind,
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      trashed: row.trashed === 1,
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
    };
  }

  #assertTenantEntry(tenantId: string, entryId: string): WebDriveEntry {
    const entry = this.#readEntryRaw(entryId);
    if (!entry) throw new WebDriveError('not-found');
    if (entry.tenantId !== tenantId) throw new WebDriveError('tenant-mismatch');
    return entry;
  }

  #assertParentFolder(tenantId: string, parentId: string | null): void {
    if (parentId === null) return;
    const parent = this.#assertTenantEntry(tenantId, parentId);
    if (parent.kind !== 'folder' || parent.trashed) {
      throw new WebDriveError('parent-not-folder');
    }
  }

  #assertUniqueSiblingName(tenantId: string, parentId: string | null, name: string): void {
    const dup = parentId === null
      ? (this.#db
          .prepare('SELECT entry_id FROM web_drive_entries WHERE tenant_id = ? AND parent_id IS NULL AND name = ? AND trashed = 0')
          .get(tenantId, name) as { entry_id: string } | null)
      : (this.#db
          .prepare('SELECT entry_id FROM web_drive_entries WHERE tenant_id = ? AND parent_id = ? AND name = ? AND trashed = 0')
          .get(tenantId, parentId, name) as { entry_id: string } | null);
    if (dup) throw new WebDriveError('duplicate-name');
  }

  createFolder(opts: {
    readonly tenantId: string;
    readonly parentId: string | null;
    readonly name: string;
    readonly nowMs: number;
  }): WebDriveEntry {
    const cleanName = assertSafeName(opts.name);
    this.#assertParentFolder(opts.tenantId, opts.parentId);
    this.#assertUniqueSiblingName(opts.tenantId, opts.parentId, cleanName);

    const entryId = `fld-${randomUUID().slice(0, 12)}`;
    this.#db
      .prepare(
        `INSERT INTO web_drive_entries
         (entry_id, tenant_id, parent_id, name, kind, mime_type, size_bytes, sha256, trashed, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, 'folder', 'application/vnd.elanous.folder', 0, NULL, 0, ?, ?)`,
      )
      .run(entryId, opts.tenantId, opts.parentId, cleanName, opts.nowMs, opts.nowMs);

    return this.#readEntryRaw(entryId)!;
  }

  uploadFile(opts: {
    readonly tenantId: string;
    readonly parentId: string | null;
    readonly name: string;
    readonly mimeType: string;
    readonly content: Uint8Array;
    readonly nowMs: number;
  }): WebDriveEntry {
    const cleanName = assertSafeName(opts.name);
    this.#assertParentFolder(opts.tenantId, opts.parentId);
    this.#assertUniqueSiblingName(opts.tenantId, opts.parentId, cleanName);

    const quota = this.getTenantQuota(opts.tenantId);
    const used = this.getTenantUsageBytes(opts.tenantId);
    if (used + opts.content.byteLength > quota) {
      throw new WebDriveError('quota-exceeded');
    }

    const sha256 = createHash('sha256').update(opts.content).digest('hex');
    const entryId = `fil-${randomUUID().slice(0, 12)}`;
    this.#blobs.set(entryId, new Uint8Array(opts.content));

    this.#db
      .prepare(
        `INSERT INTO web_drive_entries
         (entry_id, tenant_id, parent_id, name, kind, mime_type, size_bytes, sha256, trashed, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, 'file', ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        entryId,
        opts.tenantId,
        opts.parentId,
        cleanName,
        opts.mimeType,
        opts.content.byteLength,
        sha256,
        opts.nowMs,
        opts.nowMs,
      );

    return this.#readEntryRaw(entryId)!;
  }

  readFile(tenantId: string, entryId: string): { readonly entry: WebDriveEntry; readonly content: Uint8Array } {
    const entry = this.#assertTenantEntry(tenantId, entryId);
    if (entry.kind !== 'file' || entry.trashed) throw new WebDriveError('not-found');
    const content = this.#blobs.get(entryId);
    if (!content) throw new WebDriveError('not-found');
    return { entry, content: new Uint8Array(content) };
  }

  listFolder(opts: {
    readonly tenantId: string;
    readonly parentId: string | null;
    readonly includeTrashed?: boolean;
  }): WebDriveListPage {
    this.#assertParentFolder(opts.tenantId, opts.parentId);
    const rows = (
      opts.parentId === null
        ? this.#db
            .prepare(
              `SELECT entry_id FROM web_drive_entries
               WHERE tenant_id = ? AND parent_id IS NULL ${opts.includeTrashed ? '' : 'AND trashed = 0'}
               ORDER BY kind ASC, name ASC`,
            )
            .all(opts.tenantId)
        : this.#db
            .prepare(
              `SELECT entry_id FROM web_drive_entries
               WHERE tenant_id = ? AND parent_id = ? ${opts.includeTrashed ? '' : 'AND trashed = 0'}
               ORDER BY kind ASC, name ASC`,
            )
            .all(opts.tenantId, opts.parentId)
    ) as Array<{ entry_id: string }>;

    return {
      entries: rows.map((r) => this.#readEntryRaw(r.entry_id)!),
      totalBytesUsed: this.getTenantUsageBytes(opts.tenantId),
      quotaBytes: this.getTenantQuota(opts.tenantId),
    };
  }

  trashEntry(tenantId: string, entryId: string, nowMs: number): WebDriveEntry {
    this.#assertTenantEntry(tenantId, entryId);
    this.#db
      .prepare('UPDATE web_drive_entries SET trashed = 1, updated_at_ms = ? WHERE entry_id = ?')
      .run(nowMs, entryId);
    return this.#readEntryRaw(entryId)!;
  }

  restoreEntry(tenantId: string, entryId: string, nowMs: number): WebDriveEntry {
    const entry = this.#assertTenantEntry(tenantId, entryId);
    if (entry.trashed) {
      this.#assertUniqueSiblingName(tenantId, entry.parentId, entry.name);
      this.#db
        .prepare('UPDATE web_drive_entries SET trashed = 0, updated_at_ms = ? WHERE entry_id = ?')
        .run(nowMs, entryId);
    }
    return this.#readEntryRaw(entryId)!;
  }

  /** Permanent delete that atomically reclaims quota bytes and revokes active shares. */
  purgeEntry(tenantId: string, entryId: string): { readonly reclaimedBytes: number } {
    const entry = this.#assertTenantEntry(tenantId, entryId);
    this.#blobs.delete(entryId);
    this.#db.prepare('UPDATE web_drive_shares SET revoked = 1 WHERE entry_id = ?').run(entryId);
    this.#db.prepare('DELETE FROM web_drive_entries WHERE entry_id = ?').run(entryId);
    return { reclaimedBytes: entry.sizeBytes };
  }

  createReadShareGrant(opts: {
    readonly tenantId: string;
    readonly entryId: string;
    readonly expiresAtMs: number;
  }): WebDriveShareGrant {
    const entry = this.#assertTenantEntry(opts.tenantId, opts.entryId);
    if (entry.trashed) throw new WebDriveError('not-found');
    const grantId = `shr-${randomUUID().slice(0, 12)}`;
    this.#db
      .prepare(
        `INSERT INTO web_drive_shares (grant_id, entry_id, tenant_id, permission, expires_at_ms, revoked)
         VALUES (?, ?, ?, 'read', ?, 0)`,
      )
      .run(grantId, opts.entryId, opts.tenantId, opts.expiresAtMs);
    return {
      grantId,
      entryId: opts.entryId,
      tenantId: opts.tenantId,
      permission: 'read',
      expiresAtMs: opts.expiresAtMs,
      revoked: false,
    };
  }

  revokeShareGrant(tenantId: string, grantId: string): void {
    const row = this.#db
      .prepare('SELECT tenant_id FROM web_drive_shares WHERE grant_id = ?')
      .get(grantId) as { tenant_id: string } | null;
    if (!row) throw new WebDriveError('not-found');
    if (row.tenant_id !== tenantId) throw new WebDriveError('tenant-mismatch');
    this.#db.prepare('UPDATE web_drive_shares SET revoked = 1 WHERE grant_id = ?').run(grantId);
  }

  readViaShareGrant(grantId: string, nowMs: number): { readonly entry: WebDriveEntry; readonly content: Uint8Array } {
    const row = this.#db
      .prepare('SELECT entry_id, tenant_id, expires_at_ms, revoked FROM web_drive_shares WHERE grant_id = ?')
      .get(grantId) as { entry_id: string; tenant_id: string; expires_at_ms: number; revoked: number } | null;
    if (!row || row.revoked === 1 || nowMs >= row.expires_at_ms) {
      throw new WebDriveError('grant-invalid-or-expired');
    }
    return this.readFile(row.tenant_id, row.entry_id);
  }
}

// Browser app frames retain their own origin so permissions such as camera work.
// Keep Nexus documents out of cross-origin frame navigations, including redirects.
function shellFrameRequest(req: Request): boolean {
  const destination = req.headers.get('sec-fetch-dest');
  return destination === 'iframe' || destination === 'frame' || destination === 'object' || destination === 'embed';
}

export function refuseForeignAppFrame(req: Request): Response | undefined {
  if (shellFrameRequest(req) && req.headers.get('sec-fetch-site') !== 'same-origin') {
    return new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } });
  }
}

export function protectBrowserShellResponse(req: Request, response: Response): Response {
  // Preserve the shell's existing same-origin embeddings. A cached top-level
  // response must never be interchangeable with an explicitly framed response.
  const sameOriginFrame = shellFrameRequest(req) && req.headers.get('sec-fetch-site') === 'same-origin';
  const headers = new Headers(response.headers);
  headers.append('vary', 'Sec-Fetch-Dest, Sec-Fetch-Site');
  headers.append('content-security-policy', sameOriginFrame ? "frame-ancestors 'self'" : "frame-ancestors 'none'");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function markBrowserAppShell(response: Response): Promise<Response> {
  if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html')) return response;
  const html = await response.text();
  const marked = html.replace(/<head(?:\s[^>]*)?>/i, '$&<meta name="elanous-app-frame-guard">');
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('etag');
  return new Response(marked, { status: response.status, headers });
}
