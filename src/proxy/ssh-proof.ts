import { Database } from 'bun:sqlite';
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { readTrustDefaults } from '../msg/trust-defaults.js';

export const SSH_PROOF_ENV = 'ELANOUS_PROXY_SSH_PROOF';

export function proxySshDir(): string {
  return join(userInfo().homedir, '.elanous', 'proxy');
}

export function readProxySshFile(dir: string, name: string): string {
  const file = join(dir, name);
  const st = lstatSync(file);
  if (!st.isFile() || st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o600) throw new Error('Unsafe SSH proxy configuration');
  return readFileSync(file, 'utf8');
}

function argsDigest(args: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(args)).digest('hex');
}

export function signProxySshCall(dir: string, args: readonly string[], now: number, grantId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(grantId)) throw new Error('Invalid SSH proxy grant id');
  const key = createPrivateKey(readProxySshFile(dir, 'ssh-signing.pem'));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('SSH proxy requires an Ed25519 key');
  const payload = Buffer.from(JSON.stringify({ digest: argsDigest(args), issued: now, id: randomUUID(), grantId })).toString('base64url');
  return `${payload}.${sign(null, Buffer.from(payload), key).toString('base64url')}`;
}

export function revokeProxySshGrant(dir: string, grantId: string, now = Date.now()): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(grantId)) throw new Error('Invalid SSH proxy grant id');
  const db = new Database(join(dir, 'ssh-replay.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS revoked_grants (grant_id TEXT PRIMARY KEY, revoked_at INTEGER NOT NULL); BEGIN IMMEDIATE');
    try {
      db.query('INSERT OR IGNORE INTO revoked_grants (grant_id, revoked_at) VALUES (?, ?)').run(grantId, now);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally { db.close(); }
}

export function receiveProxySshCall(dir: string, token: string, args: readonly string[], now: number, acceptedId?: string):
  { id: string; grantId: string; issued: number; expires: number } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2 || token.length > 1024 || !parts.every((part) => /^[\w-]+$/.test(part))) return null;
    const [payload, signature] = parts as [string, string];
    const key = createPublicKey(readProxySshFile(dir, 'ssh-verify.pem'));
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64url'))) return null;
    const proof = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { digest: unknown; issued: number; id: string; grantId: string };
    const lifetime = readTrustDefaults().claudeOpSshProofMs ?? 0;
    if (!Number.isSafeInteger(proof.issued) || proof.issued > now || now - proof.issued >= lifetime
      || !/^[0-9a-f-]{36}$/.test(proof.id) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(proof.grantId)
      || proof.digest !== argsDigest(args)) return null;
    const expires = proof.issued + lifetime;
    const db = new Database(join(dir, 'ssh-replay.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS revoked_grants (grant_id TEXT PRIMARY KEY, revoked_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS used (id TEXT PRIMARY KEY, expires INTEGER NOT NULL); BEGIN IMMEDIATE');
      try {
        if (db.query('SELECT 1 FROM revoked_grants WHERE grant_id = ?').get(proof.grantId) !== null) {
          db.exec('ROLLBACK');
          return null;
        }
        if (proof.id !== acceptedId) {
          db.query('DELETE FROM used WHERE expires <= ?').run(now);
          if (db.query('INSERT OR IGNORE INTO used (id, expires) VALUES (?, ?)').run(proof.id, expires).changes !== 1) {
            db.exec('ROLLBACK');
            return null;
          }
        }
        db.exec('COMMIT');
        return { id: proof.id, grantId: proof.grantId, issued: proof.issued, expires };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } finally { db.close(); }
  } catch { return null; }
}
