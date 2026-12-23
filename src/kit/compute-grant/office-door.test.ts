// OFFICE-PC-DOOR — a real HTTP server, real Ed25519 enrollment, and the shipped policy. Only DPAPI is a stand-in (Windows only).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostFact } from '../resource-facts/types.js';
import { isTailnetAddress, OFFICE_DOOR_BIND, officeDoorPolicy, serveOfficeDoor } from './office-door.js';
import { loadGrantPolicy, sha256 } from './policy.js';
import type { GrantAuditRow } from './relay.js';
import { runSpotHeartbeat } from './spot-cell.js';
import { pullPolicy, spotJobs, type SpotJob } from './spot-jobs.js';
import { GrantStore } from './store.js';
import { deviceIdentity, enrollDevice } from './worker-device.js';
import { workerCapabilities, workerPolicy } from './worker-local.js';

const PC = '100.101.102.103';
const wrap = { available: () => true, protect: (b: Uint8Array) => Buffer.from(b), unprotect: (b: Uint8Array) => Buffer.from(b) };
const policy = loadGrantPolicy();
let root: string, store: GrantStore, open: boolean, pcs: string[], rows: GrantAuditRow[], server: ReturnType<typeof serveOfficeDoor>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'office-door-'));
  store = new GrantStore(':memory:');
  open = true; pcs = ['pc-a']; rows = [];
  server = serveOfficeDoor({ store, grant: () => policy, door: () => ({ enabled: open, port: 0, pcs }), record: (row) => { rows.push(row); } }, 0);
});
afterEach(() => { server.stop(true); store.close(); rmSync(root, { recursive: true, force: true }); });

const call = (path: string, init: RequestInit = {}, from: string | null = PC) => fetch(`http://${OFFICE_DOOR_BIND}:${server.port}${path}`, {
  ...init, headers: { 'content-type': 'application/json', ...(from ? { 'x-forwarded-for': from } : {}), ...(init.headers as Record<string, string>) },
});
const post = (path: string, body: object, token?: string, from: string | null = PC) =>
  call(path, { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: 'Bearer ' + token } : {} }, from);
function enroll(host: string) {
  const device = deviceIdentity(join(root, host), wrap);
  const fact: HostFact = { host, tags: workerPolicy().enrollment_tags, roles: ['review'], paid: false, paidApproved: false, hq: false,
    health: 'healthy', priority: 1, ncpu: 4, note: null, source: 'ledger' };
  enrollDevice(store.db, policy.spot!, host, device.publicKey, [fact]);
  return device;
}
const job = (id: string): SpotJob => ({ id, kind: 'review', host: 'pc-a', ref: 'main', head: 'a'.repeat(40), budget: 60000, deadline: Date.now() + 3600000,
  bundle_url: '', sha256: 'b'.repeat(64), policyHash: 'c'.repeat(64), version: 'test', steps: [{ backend: 'sim', prompt: 'Review this' }] });
async function connect(host: string, device = enroll(host)) {
  const { nonce } = await (await post('/v1/spot/nonce', {})).json() as { nonce: string };
  return post('/v1/spot/hello', device.hello(host, nonce));
}

test('ships closed, and refuses to start while closed', () => {
  expect(officeDoorPolicy({ office_door: { enabled: false, port: 7462, pcs: '' } }).enabled).toBe(false);
  expect(officeDoorPolicy({}).enabled).toBe(false);
  expect(officeDoorPolicy({ office_door: { enabled: true, port: 7462, pcs: '' } }).enabled).toBe(false);
  expect(officeDoorPolicy({ office_door: { enabled: 'true', port: 7462, pcs: 'pc-a' } }).enabled).toBe(false);
  expect(officeDoorPolicy({ office_door: { enabled: true, port: 'x', pcs: 'pc-a' } }).enabled).toBe(false);
  expect(officeDoorPolicy({ office_door: { enabled: true, port: 7462, pcs: ' pc-a, pc-b ' } })).toEqual({ enabled: true, port: 7462, pcs: ['pc-a', 'pc-b'] });
  expect(() => serveOfficeDoor({ store, grant: () => policy, door: () => ({ enabled: false, port: 0, pcs: [] }), record: () => {} })).toThrow('closed');
});

test('an enrolled PC leases one job and returns its receipt', async () => {
  const hello = await connect('pc-a');
  expect(hello.status).toBe(200);
  const seat = await hello.json() as { token: string; documentHash: string };
  expect((await post('/v1/spot/heartbeat', { instanceId: 'pc-a', documentHash: seat.documentHash, capabilities: workerCapabilities('win32', () => null) }, seat.token)).status).toBe(200);
  const queue = spotJobs(store.db, pullPolicy(policy.spot!));
  queue.admin('enqueue', job('one'));
  const lease = await (await call('/v1/spot/lease', { headers: { authorization: 'Bearer ' + seat.token } })).json() as { id: string; lease: string };
  expect(lease.id).toBe('one');
  expect((await post('/v1/spot/result', { id: lease.id, lease: 'other', receipt: {} }, seat.token)).status).toBe(409);
  expect((await post('/v1/spot/result', { id: lease.id, lease: lease.lease, receipt: { id: 'one', head: 'a'.repeat(40), steps: [{ rc: 0, stdout: 'Reviewed', stderr: '' }] } }, seat.token)).status).toBe(200);
});

test('every other relay door answers 404, even with a valid PC token', async () => {
  const { token } = await (await connect('pc-a')).json() as { token: string };
  for (const path of ['/', '/llm/v1/responses', '/llm/v1/chat/completions', '/mcp', '/g/CODE-1234', '/v1/grant/preview', '/v1/grant/redeem', '/v1/grant/me',
    '/v1/grant/run', '/v1/grant/release', '/v1/grant/org-batch/preview', '/v1/desktop/hello', '/v1/spot/brain', '/v1/spot/brain/v1/responses', '/v1/spot/search', '/v1/spot/bootstrap',
    '/v1/spot/bootstrap-signature', '/v1/spot/credentials', '/v1/spot/notice', '/v1/spot/constructor', '/v1/spot/lease/', '/x/v1/spot/lease', '/v1/spot/%6cease']) {
    for (const method of ['GET', 'POST']) {
      const response = await call(path, { method, headers: { authorization: 'Bearer ' + token }, ...(method === 'POST' ? { body: '{}' } : {}) });
      expect([path, method, response.status]).toEqual([path, method, 404]);
    }
  }
  expect(rows.filter((row) => row.code === 'not-found').length).toBe(46);
});

test('only the office tailnet reaches it', async () => {
  for (const [ip, inside] of [['100.64.0.1', true], ['100.127.255.254', true], ['fd7a:115c:a1e0::1', true], ['100.63.255.255', false], ['100.128.0.1', false],
    ['192.168.0.4', false], ['10.0.0.4', false], ['8.8.8.8', false], ['127.0.0.1', false], ['fd7a:115c:a1e1::1', false], ['', false]] as const) {
    expect([ip, isTailnetAddress(ip)]).toEqual([ip, inside]);
  }
  expect(server.hostname).toBe('127.0.0.1');
  for (const from of [null, '8.8.8.8', '192.168.0.4', `${PC}, 8.8.8.8`]) expect([from, (await post('/v1/spot/nonce', {}, undefined, from)).status]).toEqual([from, 403]);
  expect((await call('/v1/spot/nonce', { method: 'POST', body: '{}', headers: { 'tailscale-funnel-request': '?1', 'x-eln-peer': PC } })).status).toBe(403);
});

test('a PC that is not enrolled, not listed, or not a PC is refused', async () => {
  expect((await connect('pc-a', deviceIdentity(join(root, 'stranger'), wrap))).status).toBe(401);
  expect((await connect('pc-b')).status).toBe(401); // enrolled, but not on the door's list
  const { nonce } = await (await post('/v1/spot/nonce', {})).json() as { nonce: string };
  expect((await post('/v1/spot/hello', { document: '{}', pkcs7: 'AAAA', nonce })).status).toBe(401); // a cloud machine's identity
  const token = 'est_' + 'a'.repeat(64);
  store.db.run('INSERT INTO expected_cells(instance,launch,created,lease,token_sha256,expires) VALUES(?,?,?,?,?,?)',
    ['i-1', JSON.stringify({ instanceId: 'pc-a', roles: ['review'] }), Date.now(), Date.now() + 60000, sha256(token), Date.now() + 60000]);
  expect((await call('/v1/spot/lease', { headers: { authorization: 'Bearer ' + token } })).status).toBe(401); // a cloud machine's live token
  expect((await call('/v1/spot/lease')).status).toBe(401);
});

test('taking a PC off the list, or closing the door, stops its live token at once', async () => {
  const { token } = await (await connect('pc-a')).json() as { token: string };
  const lease = () => call('/v1/spot/lease', { headers: { authorization: 'Bearer ' + token } });
  pcs = ['pc-b'];
  expect((await lease()).status).toBe(401);
  pcs = ['pc-a']; open = false;
  expect((await lease()).status).toBe(503);
  expect((await post('/v1/spot/nonce', {})).status).toBe(503);
});

for (const [name, change, status, code] of [
  ['taken off the list', () => { pcs = ['pc-b']; }, 401, 'not-listed'],
  ['left with a closed door', () => { open = false; }, 503, 'door-closed'],
] as const) test(`a PC ${name} while it waits does not get the work that arrives next`, async () => {
  const seat = await (await connect('pc-a')).json() as { token: string; documentHash: string };
  await post('/v1/spot/heartbeat', { instanceId: 'pc-a', documentHash: seat.documentHash, capabilities: workerCapabilities('win32', () => null) }, seat.token);
  let answered = false;
  const waiting = call('/v1/spot/lease', { headers: { authorization: 'Bearer ' + seat.token } }).finally(() => { answered = true; });
  await Bun.sleep(300);
  expect(answered).toBe(false); // it is waiting inside the relay, past the first check
  change();
  spotJobs(store.db, pullPolicy(policy.spot!)).admin('enqueue', job('late'));
  const response = await waiting;
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code } });
}, 20000);

test('a PC may name the door by address and port, HTTPS only', async () => {
  const start = (base: string) => runSpotHeartbeat(base, base + '/v1/spot/nonce', async () => { throw new Error('reached'); });
  await expect(start('https://hq.example.ts.net:7462')).rejects.toThrow('reached');
  for (const base of ['http://hq.example.ts.net:7462', 'https://hq.example.ts.net:7462/x', 'https://user@hq.example.ts.net:7462']) {
    await expect(start(base)).rejects.toThrow('Invalid relay URL');
  }
});
