import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot, spotStatus, spotSeat } from '../../../kit/compute-grant/spot.js';

test('expected signed launch only, single-use even with a fresh nonce, instance-bound heartbeat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-sim-')), store = new GrantStore(':memory:');
  try {
    let now = Date.now();
    const policy = loadGrantPolicy(), p = policy.spot!;
    const region = Object.keys(p.certificates)[0]!;
    const launch = { region, accountId: '1'.repeat(12), instanceId: 'i-12345678', roles: ['test'], pool: 'sim' };
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null,
      peer: () => 'sim', record: () => {}, now: () => now });
    const post = async (action: string, body = {}, token = '') => {
      const request = new Request('https://relay.invalid/v1/spot/' + action, { method: 'POST',
        headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
      return await (await relay.handle(request)).json() as any;
    };
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=sim',
      '-keyout', 'key', '-out', 'cert'], { cwd: dir, stdio: 'ignore' });
    const signed = (fields = {}) => {
      const document = JSON.stringify({ ...launch, pendingTime: new Date(now).toISOString(), ...fields });
      const pkcs7 = execFileSync('openssl', ['cms', '-sign', '-binary', '-nodetach', '-outform', 'DER',
        '-signer', 'cert', '-inkey', 'key'], { cwd: dir, input: document }).toString('base64');
      return { document, pkcs7 };
    };
    const hello = async (doc: object) => post('hello', { ...doc, ...await post('nonce') });
    const doc = signed();
    expect((await hello(doc)).error.code).toBe('bad-signature');
    p.certificates[region] = readFileSync(join(dir, 'cert'), 'utf8');
    expect((await hello(doc)).error.code).toBe('unexpected-instance');
    expectSpot(store.db, p, launch, now);
    expect((await hello({ ...doc, document: doc.document + ' ' })).error.code).toBe('bad-signature');
    expect((await hello(signed({ accountId: '2'.repeat(12) }))).error.code).toBe('wrong-account');
    expect((await hello(signed({ pendingTime: new Date(now - p.expected).toISOString() }))).error.code).toBe('stale-launch');
    const body = { ...doc, ...await post('nonce') };
    const { token, expires } = await post('hello', body);
    expect(token).toMatch(/^est_/);
    expect(expires).toBe(now + p.ttl);
    expect((await post('hello', body)).error.code).toBe('invalid-nonce');
    expect((await hello(doc)).error.code).toBe('unexpected-instance');
    const beat = { instanceId: launch.instanceId, documentHash: sha256(doc.document) };
    expect((await post('heartbeat', { ...beat, documentHash: '' }, token)).error.code).toBe('wrong-instance');
    expect((await post('heartbeat', beat, token)).expires).toBe(expires);
    const ready = () => spotStatus(store.db, p, launch.instanceId, now).ready;
    expect(ready()).toBe(true);
    now += p.heartbeat * p.misses;
    expect(ready()).toBe(false);
    const request = new Request('https://relay.invalid', { headers: { authorization: 'Bearer ' + token } });
    expect(spotSeat(store.db, request, p, now)?.roles).toEqual(launch.roles);
    expect(spotSeat(store.db, request, p, expires)).toBeNull();
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
