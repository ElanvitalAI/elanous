// MEMBER-BYOK-KEYS (내부 문서 `ENTERPRISE-SPACE` D8 · §7):
// Encrypted SQLite store for member-owned AI service keys (BYOK).
// Keys are encrypted at rest with AES-256-GCM bound to AAD = `member-byok-v1:${memberId}:${provider}` so
// cross-member decryption is cryptographically impossible. Only the last 4 characters are ever surfaced.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Database } from 'bun:sqlite';
import { readMemberByokPolicy } from './member-byok-policy.js';

export const BYOK_PROVIDERS = ['higgsfield', 'openai', 'anthropic', 'gemini', 'xai', 'openrouter'] as const;
export type ByokProvider = typeof BYOK_PROVIDERS[number];

export interface ByokKeySecret {
  readonly apiKey: string;
  /** Optional paired key identifier (e.g. Higgsfield keyId:secret). */
  readonly keyId?: string;
}

export interface ByokKeySummary {
  readonly provider: ByokProvider;
  readonly last4: string;
  readonly label: string | null;
  readonly verifiedAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ByokAuditEntry {
  readonly id: number;
  readonly memberId: string;
  readonly provider: ByokProvider;
  readonly action: 'register' | 'revoke' | 'proxy-call';
  readonly outcome: string;
  readonly requestId: string | null;
  readonly at: string;
}

export interface MemberByokStoreOptions {
  readonly dbPath: string;
  /** 32-byte AES-256 master key. When omitted, reads ELANOUS_MEMBER_BYOK_MASTER_KEY or a 0o600 server key file beside dbPath. */
  readonly masterKey?: Buffer | Uint8Array;
  readonly now?: () => Date;
}

const AES_KEY_BYTES = 32; // Source: 내부 문서 `ENTERPRISE-SPACE` D8 AES-256-GCM key bytes
const AES_IV_BYTES = 12; // Source: 내부 문서 `ENTERPRISE-SPACE` D8 AES-256-GCM nonce bytes
const AES_TAG_BYTES = 16; // Source: 내부 문서 `ENTERPRISE-SPACE` D8 AES-256-GCM auth tag bytes
const LAST4_CHARS = 4; // Source: 내부 문서 `ENTERPRISE-SPACE` §7 display last-4 mask

export function isByokProvider(value: unknown): value is ByokProvider {
  return typeof value === 'string' && (BYOK_PROVIDERS as readonly string[]).includes(value);
}

export function maskKeyLast4(apiKey: string): string {
  const trimmed = apiKey.trim();
  return trimmed.length <= LAST4_CHARS ? trimmed : trimmed.slice(-LAST4_CHARS);
}

function validateMemberId(memberId: string): string {
  if (typeof memberId !== 'string' || !memberId.trim() || memberId.includes(':') || /[\r\n\0]/.test(memberId)) {
    throw new Error('BYOK_INVALID_MEMBER');
  }
  return memberId.trim();
}

function validateSecret(secret: ByokKeySecret): ByokKeySecret {
  const { maxSecretChars } = readMemberByokPolicy();
  if (!secret || typeof secret.apiKey !== 'string') throw new Error('BYOK_INVALID_KEY');
  const apiKey = secret.apiKey.trim();
  if (!apiKey || apiKey.length > maxSecretChars || /[\r\n\0]/.test(apiKey)) {
    throw new Error('BYOK_INVALID_KEY');
  }
  if (secret.keyId !== undefined) {
    if (typeof secret.keyId !== 'string') throw new Error('BYOK_INVALID_KEY_ID');
    const keyId = secret.keyId.trim();
    if (!keyId || keyId.length > maxSecretChars || /[\r\n\0]/.test(keyId)) {
      throw new Error('BYOK_INVALID_KEY_ID');
    }
    return { apiKey, keyId };
  }
  return { apiKey };
}

function validateLabel(label: string | undefined): string | null {
  const { maxLabelChars } = readMemberByokPolicy();
  if (label === undefined || label === null) return null;
  if (typeof label !== 'string') throw new Error('BYOK_INVALID_LABEL');
  const clean = label.trim();
  if (!clean) return null;
  if (clean.length > maxLabelChars || /[\r\n\0]/.test(clean)) throw new Error('BYOK_INVALID_LABEL');
  return clean;
}

function resolveMasterKey(dbPath: string, provided?: Buffer | Uint8Array): Buffer {
  if (provided) {
    const key = Buffer.from(provided);
    if (key.length !== AES_KEY_BYTES) throw new Error('BYOK_INVALID_MASTER_KEY');
    return key;
  }
  const envKey = process.env.ELANOUS_MEMBER_BYOK_MASTER_KEY?.trim();
  if (envKey) {
    return createHash('sha256').update(envKey, 'utf8').digest();
  }
  if (dbPath === ':memory:') {
    return randomBytes(AES_KEY_BYTES);
  }
  const keyFile = join(dirname(dbPath), '.member-byok-master.key');
  mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
  if (existsSync(keyFile)) {
    const raw = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'base64');
    if (raw.length !== AES_KEY_BYTES) throw new Error('BYOK_CORRUPT_MASTER_KEY');
    return raw;
  }
  const created = randomBytes(AES_KEY_BYTES);
  writeFileSync(keyFile, created.toString('base64'), { mode: 0o600, flag: 'wx' });
  chmodSync(keyFile, 0o600);
  return created;
}

function buildAad(memberId: string, provider: ByokProvider): Buffer {
  return Buffer.from(`elanous-member-byok-v1:${memberId}:${provider}`, 'utf8');
}

function encryptSecret(masterKey: Buffer, memberId: string, provider: ByokProvider, secret: ByokKeySecret): {
  ivB64: string;
  tagB64: string;
  ciphertextB64: string;
} {
  const iv = randomBytes(AES_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv, { authTagLength: AES_TAG_BYTES });
  cipher.setAAD(buildAad(memberId, provider));
  const plaintext = Buffer.from(JSON.stringify(secret), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  plaintext.fill(0);
  return {
    ivB64: iv.toString('base64'),
    tagB64: tag.toString('base64'),
    ciphertextB64: ciphertext.toString('base64'),
  };
}

function decryptSecret(
  masterKey: Buffer,
  memberId: string,
  provider: ByokProvider,
  ivB64: string,
  tagB64: string,
  ciphertextB64: string,
): ByokKeySecret {
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', masterKey, iv, { authTagLength: AES_TAG_BYTES });
  decipher.setAAD(buildAad(memberId, provider));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const parsed = JSON.parse(plaintext.toString('utf8')) as unknown;
  plaintext.fill(0);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('BYOK_DECRYPT_CORRUPT');
  }
  return validateSecret(parsed as ByokKeySecret);
}

type StoredRow = {
  member_id: string;
  provider: string;
  last4: string;
  label: string | null;
  iv_b64: string;
  tag_b64: string;
  ciphertext_b64: string;
  verified_at: string;
  created_at: string;
  updated_at: string;
  revoked_at: string | null;
};

export function createMemberByokStore(options: MemberByokStoreOptions) {
  const now = options.now ?? (() => new Date());
  if (options.dbPath !== ':memory:') {
    mkdirSync(dirname(options.dbPath), { recursive: true, mode: 0o700 });
  }
  const masterKey = resolveMasterKey(options.dbPath, options.masterKey);
  const db = new Database(options.dbPath, { create: true });
  if (options.dbPath !== ':memory:') {
    chmodSync(options.dbPath, 0o600);
  }
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_byok_keys (
      member_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      last4 TEXT NOT NULL,
      label TEXT,
      iv_b64 TEXT NOT NULL,
      tag_b64 TEXT NOT NULL,
      ciphertext_b64 TEXT NOT NULL,
      verified_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT,
      PRIMARY KEY (member_id, provider)
    );
    CREATE INDEX IF NOT EXISTS idx_member_byok_active ON member_byok_keys(member_id, revoked_at);
    CREATE TABLE IF NOT EXISTS member_byok_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      action TEXT NOT NULL,
      outcome TEXT NOT NULL,
      request_id TEXT,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_member_byok_audit ON member_byok_audit(member_id, id DESC);
  `);

  const recordAudit = (
    memberId: string,
    provider: ByokProvider,
    action: ByokAuditEntry['action'],
    outcome: string,
    requestId?: string,
  ): void => {
    db.query('INSERT INTO member_byok_audit(member_id, provider, action, outcome, request_id, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(memberId, provider, action, outcome, requestId ?? null, now().toISOString());
  };

  return {
    upsertKey(
      memberIdRaw: string,
      provider: ByokProvider,
      secretRaw: ByokKeySecret,
      meta: { readonly label?: string; readonly verifiedAt: string },
    ): ByokKeySummary {
      const memberId = validateMemberId(memberIdRaw);
      if (!isByokProvider(provider)) throw new Error('BYOK_INVALID_PROVIDER');
      const secret = validateSecret(secretRaw);
      const label = validateLabel(meta.label);
      const last4 = maskKeyLast4(secret.apiKey);
      const encrypted = encryptSecret(masterKey, memberId, provider, secret);
      const ts = now().toISOString();
      const existing = db.query('SELECT created_at FROM member_byok_keys WHERE member_id = ? AND provider = ?')
        .get(memberId, provider) as { created_at: string } | null;
      const createdAt = existing?.created_at ?? ts;
      db.query(`
        INSERT INTO member_byok_keys(
          member_id, provider, last4, label, iv_b64, tag_b64, ciphertext_b64,
          verified_at, created_at, updated_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(member_id, provider) DO UPDATE SET
          last4 = excluded.last4,
          label = excluded.label,
          iv_b64 = excluded.iv_b64,
          tag_b64 = excluded.tag_b64,
          ciphertext_b64 = excluded.ciphertext_b64,
          verified_at = excluded.verified_at,
          updated_at = excluded.updated_at,
          revoked_at = NULL
      `).run(
        memberId,
        provider,
        last4,
        label,
        encrypted.ivB64,
        encrypted.tagB64,
        encrypted.ciphertextB64,
        meta.verifiedAt,
        createdAt,
        ts,
      );
      recordAudit(memberId, provider, 'register', 'verified');
      return {
        provider,
        last4,
        label,
        verifiedAt: meta.verifiedAt,
        createdAt,
        updatedAt: ts,
      };
    },

    listKeys(memberIdRaw: string): ByokKeySummary[] {
      const memberId = validateMemberId(memberIdRaw);
      const rows = db.query(`
        SELECT provider, last4, label, verified_at, created_at, updated_at
        FROM member_byok_keys
        WHERE member_id = ? AND revoked_at IS NULL
        ORDER BY provider ASC
      `).all(memberId) as Array<Pick<StoredRow, 'provider' | 'last4' | 'label' | 'verified_at' | 'created_at' | 'updated_at'>>;
      return rows
        .filter((row) => isByokProvider(row.provider))
        .map((row) => ({
          provider: row.provider as ByokProvider,
          last4: row.last4,
          label: row.label,
          verifiedAt: row.verified_at,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }));
    },

    revokeKey(memberIdRaw: string, provider: ByokProvider): boolean {
      const memberId = validateMemberId(memberIdRaw);
      if (!isByokProvider(provider)) return false;
      const ts = now().toISOString();
      const result = db.query(`
        UPDATE member_byok_keys
        SET iv_b64 = '', tag_b64 = '', ciphertext_b64 = '', revoked_at = ?, updated_at = ?
        WHERE member_id = ? AND provider = ? AND revoked_at IS NULL
      `).run(ts, ts, memberId, provider);
      if (result.changes > 0) {
        recordAudit(memberId, provider, 'revoke', 'revoked');
        return true;
      }
      return false;
    },

    /** Server-internal only: decrypts ONLY the key owned by `memberId` for `provider` (AAD-bound). */
    resolveForProxy(memberIdRaw: string, provider: ByokProvider): { readonly secret: ByokKeySecret; readonly last4: string } | null {
      const memberId = validateMemberId(memberIdRaw);
      if (!isByokProvider(provider)) return null;
      const row = db.query(`
        SELECT last4, iv_b64, tag_b64, ciphertext_b64
        FROM member_byok_keys
        WHERE member_id = ? AND provider = ? AND revoked_at IS NULL
      `).get(memberId, provider) as Pick<StoredRow, 'last4' | 'iv_b64' | 'tag_b64' | 'ciphertext_b64'> | null;
      if (!row || !row.ciphertext_b64) return null;
      const secret = decryptSecret(masterKey, memberId, provider, row.iv_b64, row.tag_b64, row.ciphertext_b64);
      return { secret, last4: row.last4 };
    },

    recordProxyCall(memberIdRaw: string, provider: ByokProvider, outcome: 'ok' | 'upstream-error' | 'denied', requestId?: string): void {
      const memberId = validateMemberId(memberIdRaw);
      if (!isByokProvider(provider)) return;
      recordAudit(memberId, provider, 'proxy-call', outcome, requestId);
    },

    listAudit(memberIdRaw: string, limit?: number): ByokAuditEntry[] {
      const memberId = validateMemberId(memberIdRaw);
      const { defaultAuditRows, maxAuditRows } = readMemberByokPolicy();
      const bounded = Math.max(1, Math.min(limit ?? defaultAuditRows, maxAuditRows));
      const rows = db.query(`
        SELECT id, member_id, provider, action, outcome, request_id, at
        FROM member_byok_audit
        WHERE member_id = ?
        ORDER BY id DESC
        LIMIT ?
      `).all(memberId, bounded) as Array<{
        id: number;
        member_id: string;
        provider: string;
        action: ByokAuditEntry['action'];
        outcome: string;
        request_id: string | null;
        at: string;
      }>;
      return rows.map((row) => ({
        id: row.id,
        memberId: row.member_id,
        provider: row.provider as ByokProvider,
        action: row.action,
        outcome: row.outcome,
        requestId: row.request_id,
        at: row.at,
      }));
    },

    close(): void {
      db.close();
    },
  };
}

export type MemberByokStore = ReturnType<typeof createMemberByokStore>;
