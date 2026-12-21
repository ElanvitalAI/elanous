import { reportSpotHeal, readSpotHeal } from './spot-heal-report.js';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { sha256, type GrantPolicy } from './policy.js';

type Policy = NonNullable<GrantPolicy['spot']>;
type Launch = { instanceId: string; region: string; accountId: string; pool: string; roles: string[] };
export type SpotSeat = Launch & { lease: number; expires: number; heartbeat: number | null; hourly: Policy['hourly'] };
const secret = () => randomBytes(32).toString('hex');

// Only the relay-local CLI writes expectations. The public surface cannot enroll a launch.
export function expectSpot(db: Database, p: Policy, launch: Launch, now = Date.now()) {
  const { instanceId, region, accountId, roles, pool } = launch;
  if (!/^i-[0-9a-f]{8,17}$/.test(instanceId) || !/^\d{12}$/.test(accountId) || !Object.hasOwn(p.certificates, region)
    || !pool || !Array.isArray(roles) || !roles.length || !roles.every(r => typeof r === 'string' && /^[\w-]+$/.test(r)))
    throw Error('Invalid spot launch');
  db.run('INSERT INTO expected_cells(instance, launch, created, lease) VALUES(?,?,?,?)',
    [instanceId, JSON.stringify({ instanceId, region, accountId, roles, pool }), now, now + p.lease]);
}

export function spotStatus(db: Database, p: Policy, instance: string, now = Date.now()) {
  const row = db.query<{ heartbeat: number; notice: string; load: number }, [string, number]>(
    'SELECT heartbeat,notice,load FROM expected_cells WHERE instance=? AND expires>?').get(instance, now);
  return { ready: !!row?.heartbeat && now - row.heartbeat < p.heartbeat * p.misses && !row.notice,
    heal: readSpotHeal(db, instance), heartbeat: row?.heartbeat, notice: row?.notice ? JSON.parse(row.notice) : null, load: row?.load };
}

export function spotSeat(db: Database, request: Request, p: Policy, now = Date.now()): SpotSeat | null {
  const token = /^Bearer (est_[a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) return null;
  const row = db.query<{ launch: string; expires: number; lease: number; heartbeat: number | null }, [string, number]>(
    'SELECT launch,expires,lease,heartbeat FROM expected_cells WHERE token_sha256=? AND expires>?').get(sha256(token), now);
  return row && { ...JSON.parse(row.launch), expires: row.expires, lease: row.lease, heartbeat: row.heartbeat, hourly: p.hourly };
}

// AWS PKCS7 encapsulates the document. Ignore any signer certificate supplied by the caller.
function verified(pkcs7: unknown, document: string, cert: string) {
  if (typeof pkcs7 !== 'string' || !/^[A-Za-z0-9+/=\r\n]+$/.test(pkcs7)) return false;
  const dir = mkdtempSync(join(tmpdir(), 'spot-'));
  try {
    const path = join(dir, 'signer.pem');
    writeFileSync(path, cert);
    const r = spawnSync('openssl', ['cms', '-verify', '-binary', '-inform', 'DER', '-nointern', '-noverify', '-certfile', path],
      { input: Buffer.from(pkcs7, 'base64'), timeout: 2000, maxBuffer: 65536 });
    return r.status === 0 && r.stdout.equals(Buffer.from(document));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function spotRequest(db: Database, p: Policy, action: string, request: Request, body: Record<string, unknown>, now: number) {
  const reply = (data: object, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
  const deny = (code: string) => reply({ error: { code } }, 401);
  if (action === 'nonce') {
    const nonce = secret();
    db.run('DELETE FROM spot_nonces WHERE expires<=?', [now]);
    db.run('INSERT INTO spot_nonces VALUES(?,?)', [sha256(nonce), now + p.nonce]);
    return reply({ nonce });
  }
  if (action === 'heartbeat') {
    const seat = spotSeat(db, request, p, now);
    if (!seat || body.instanceId !== seat.instanceId || typeof body.documentHash !== 'string') {
      // Only a previously issued token with the matching identity may report its expired lease.
      const token = /^Bearer (est_[a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
      if (token && typeof body.instanceId === 'string' && typeof body.documentHash === 'string'
        && db.query('SELECT instance FROM expected_cells WHERE token_sha256=? AND instance=? AND document=?').get(sha256(token), body.instanceId, body.documentHash))
        reportSpotHeal(db, body.instanceId, [{ gap: 'lease', detected: new Date(now).toISOString(), recipe: 'relay-heartbeat-renewal', result: 'retire' }]);
      return deny('unknown-seat');
    }
    const expires = Math.min(seat.lease, now + p.ttl);
    const ok = db.run(`UPDATE expected_cells SET heartbeat=?, expires=?, notice=coalesce(?,notice), load=?
      WHERE instance=? AND document=? AND expires>?`, [now, expires, body.notice ? JSON.stringify(body.notice) : null,
      typeof body.load === 'number' && Number.isFinite(body.load) ? body.load : null, seat.instanceId, body.documentHash, now]);
    if (ok.changes) reportSpotHeal(db, seat.instanceId, body.heal);
    return ok.changes ? reply({ expires, heartbeatMs: p.heartbeat }) : deny('wrong-instance');
  }
  const { nonce, document, pkcs7 } = body;
  if (typeof nonce !== 'string' || !db.run('DELETE FROM spot_nonces WHERE hash=? AND expires>?', [sha256(nonce), now]).changes)
    return deny('invalid-nonce');
  if (typeof document !== 'string') return deny('bad-document');
  let id;
  try { id = JSON.parse(document); } catch { return deny('bad-document'); }
  if (typeof id?.region !== 'string' || !Object.hasOwn(p.certificates, id.region)) return deny('wrong-region');
  if (!verified(pkcs7, document, p.certificates[id.region]!)) return deny('bad-signature');
  const row = typeof id.instanceId === 'string' && db.query<{ launch: string; created: number; lease: number }, [string]>(
    'SELECT launch,created,lease FROM expected_cells WHERE instance=? AND token_sha256 IS NULL').get(id.instanceId);
  if (!row) return deny('unexpected-instance');
  const launch: Launch = JSON.parse(row.launch);
  if (launch.accountId !== id.accountId) return deny('wrong-account');
  if (launch.region !== id.region) return deny('wrong-region');
  const pending = Date.parse(id.pendingTime);
  if (!(pending <= now && pending > now - p.expected && row.created > now - p.expected && row.lease > now)) return deny('stale-launch');
  const token = 'est_' + secret(), expires = Math.min(now + p.ttl, row.lease);
  const issued = db.run(`UPDATE expected_cells SET token_sha256=?,document=?,expires=?
    WHERE instance=? AND token_sha256 IS NULL AND launch=? AND created=?`,
    [sha256(token), sha256(document), expires, id.instanceId, row.launch, row.created]);
  return issued.changes ? reply({ token, seat: id.instanceId, roles: launch.roles, hourly: p.hourly, expires, heartbeatMs: p.heartbeat })
    : deny('unexpected-instance');
}

/** Delete authorization rather than merely expiring a token; children join against this row. */
export function revokeSpot(db: Database, instance?: string) {
  if (instance !== undefined && !/^i-[0-9a-f]{8,17}$/.test(instance)) throw Error('Invalid spot instance');
  if (instance) return db.run('DELETE FROM expected_cells WHERE instance=?', [instance]).changes;
  return db.transaction(() => {
    const count = db.run('DELETE FROM expected_cells').changes;
    db.run('DELETE FROM spot_nonces');
    return count;
  })();
}
