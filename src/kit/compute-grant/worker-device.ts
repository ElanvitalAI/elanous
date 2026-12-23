import { debug } from '../../debug/log.js';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { createDpapi } from '../../platform/dpapi.js';
import { ownerOnly } from './owner-only.js';
import { workerPolicy, workerRunDir } from './worker-local.js';
import { sha256, type GrantPolicy } from './policy.js';
import { resourceFacts } from '../resource-facts/index.js';

type Policy = NonNullable<GrantPolicy['spot']>;
const message = (host: string, nonce: string) => Buffer.from(JSON.stringify(['device-ed25519', host, nonce]));
export function deviceIdentity(root = workerRunDir(), dpapi = createDpapi()) {
  if (!dpapi.available()) throw Error('Device enrollment requires Windows DPAPI');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') ownerOnly('win32')(root);
  const path = join(root, workerPolicy().key_file);
  if (!existsSync(path)) {
    const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' });
    writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
    try { ownerOnly(process.platform)(path); writeFileSync(path, Buffer.from(dpapi.protect(key)).toString('base64')); }
    catch (error) { rmSync(path, { force: true }); throw error; } finally { key.fill(0); }
  }
  const bytes = Buffer.from(dpapi.unprotect(Buffer.from(readFileSync(path, 'utf8'), 'base64')));
  let key;
  try { key = createPrivateKey({ key: bytes, type: 'pkcs8', format: 'der' }); } finally { bytes.fill(0); }
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString();
  return { publicKey, hello: (host: string, nonce: string) => ({ kind: workerPolicy().identity_kinds.owned,
    host, nonce, signature: sign(null, message(host, nonce), key).toString('base64') }) };
}
// Relay-local trust decision: the remote caller cannot supply registry facts or replace an enrolled key.
export function enrollDevice(db: Database, p: Policy, host: string, publicKey: string,
  hosts = resourceFacts().hosts, now = Date.now()) {
  const row = hosts.find(h => h.host === host);
  if (!row) throw Error('Device enrollment refused: host absent from relay resource facts');
  if (row.preemptible || !workerPolicy().enrollment_tags.every(t => row.tags?.includes(t)))
    throw Error('Device enrollment refused: owned Windows registry tags required');
  if (createPublicKey(publicKey).asymmetricKeyType !== 'ed25519') throw Error('Device enrollment refused: Ed25519 public key required');
  const launch = JSON.stringify({ instanceId: host, kind: workerPolicy().identity_kinds.owned, publicKey,
    roles: row.roles, pool: 'owned', capabilities: [] });
  const inserted = db.run('INSERT INTO expected_cells(instance,launch,created,lease) VALUES(?,?,?,?) ON CONFLICT(instance) DO NOTHING',
    [host, launch, now, now + p.lease]);
  if (!inserted.changes) throw Error('Device already enrolled; revoke locally before intentional key replacement');
  debug.log('worker.device', 'enrolled', { host });
}
export function deviceHello(db: Database, p: Policy, body: Record<string, unknown>, now: number) {
  const row = typeof body.host === 'string' && db.query<{ launch: string }, [string]>(
    'SELECT launch FROM expected_cells WHERE instance=?').get(body.host);
  if (!row) throw Error('Unknown device');
  const launch = JSON.parse(row.launch);
  if (launch.kind !== workerPolicy().identity_kinds.owned || typeof body.nonce !== 'string' ||
    typeof body.signature !== 'string' || !verify(null, message(launch.instanceId, body.nonce),
      launch.publicKey, Buffer.from(body.signature, 'base64'))) throw Error('Device identity refused');
  const token = 'est_' + randomBytes(32).toString('hex'), expires = now + p.ttl;
  const documentHash = sha256(launch.publicKey);
  db.run(`UPDATE expected_cells SET token_sha256=?,document=?,expires=?,lease=?,heartbeat=NULL,notice=NULL,
    launch=json_set(launch,'$.capabilities',json('[]')) WHERE instance=?`,
    [sha256(token), documentHash, expires, now + p.lease, launch.instanceId]);
  return { token, expires, documentHash, seat: launch.instanceId, heartbeatMs: p.heartbeat };
}
