import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { receiveProxySshCall, signProxySshCall } from '../../../proxy/ssh-proof.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-POST-LAND-CORE-45710-PROOF';

export function replaySshProof(root: string) {
  const fixture = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/land', id + '.yaml'), 'utf8')).fixture as { args: string[]; issued: number };
  const dir = mkdtempSync(join(root, 'ssh-proof-'));
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(dir, 'ssh-signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    const verifyKey = join(dir, 'ssh-verify.pem');
    writeFileSync(verifyKey, publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const { args, issued } = fixture;
    const token = signProxySshCall(dir, args, issued, 'sim-grant');
    const [payload, signature] = token.split('.') as [string, string];
    const modified = Buffer.from(signature, 'base64url');
    modified[0] = modified[0]! ^ 1;
    strictEqual(receiveProxySshCall(dir, `${payload}.${modified.toString('base64url')}`, args, issued), null, 'changed signature');
    strictEqual(receiveProxySshCall(dir, token, [...args, '--extra'], issued), null, 'changed arguments');
    strictEqual(receiveProxySshCall(dir, token, args, issued - 1), null, 'future proof');
    const accepted = receiveProxySshCall(dir, token, args, issued);
    ok(accepted, 'valid signed proof');
    strictEqual(accepted.issued, issued);
    ok(accepted.expires > issued);
    strictEqual(receiveProxySshCall(dir, token, args, issued + 1), null, 'replay');
    deepStrictEqual(receiveProxySshCall(dir, token, args, issued + 1, accepted.id), accepted, 'same accepted invocation');
    strictEqual(receiveProxySshCall(dir, token, args, accepted.expires, accepted.id), null, 'expiry boundary');
    const liveToken = signProxySshCall(dir, args, issued + 1, 'sim-grant');
    const live = receiveProxySshCall(dir, liveToken, args, issued + 1);
    ok(live);
    const fresh = signProxySshCall(dir, args, accepted.expires, 'sim-grant');
    ok(receiveProxySshCall(dir, fresh, args, accepted.expires));
    const db = new Database(join(dir, 'ssh-replay.sqlite'), { readonly: true });
    try {
      const ids = (db.query('SELECT id FROM used').all() as { id: string }[]).map(row => row.id);
      ok(!ids.includes(accepted.id), 'expired replay record removed');
      ok(ids.includes(live.id), 'unexpired replay record retained');
    } finally { db.close(); }
    strictEqual(receiveProxySshCall(dir, liveToken, args, accepted.expires), null, 'live replay still blocked');
    unlinkSync(verifyKey);
    strictEqual(receiveProxySshCall(dir, liveToken, args, accepted.expires, live.id), null, 'revoked key even for accepted invocation');
    return { signed: true, tamperRejected: true, argsBound: true, futureRejected: true, replayRejected: true, acceptedInvocationReused: true, expiryBoundaryRejected: true, expiredRecordPurged: true, liveRecordRetained: true, revokedRejected: true };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'SSH proxy proof enforces signing, invocation binding, expiry, replay and revocation',
  async run(ctx) {
    try {
      ctx.recorder.event('ssh-proof.result', replaySshProof(ctx.universeRoot));
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error), reason: 'SSH proxy proof isolation differs' };
    }
  },
}];
