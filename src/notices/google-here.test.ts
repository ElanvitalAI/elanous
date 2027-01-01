// ANDROID-NOTICES — what leaves a headquarters for its own Android phone, and for whom nothing leaves.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimPhoneInvite, endPhone, listPhones, makePhoneInvite } from '../auth/phone-keys.js';
import { handleIphoneDoor, handleSubscribePush } from '../nexus/api/meta-api.js';
import { registerRequestDevice } from '../nexus/api/request-device.js';
import { sendPushTo } from '../web-push/sender.js';
import { _setPushSubsPathForTest, listSubscriptions } from '../web-push/subscriptions.js';
import { _setGoogleHereForTest } from './google-here.js';
import { googleSender } from './google-sender.js';
import { noticePush } from './notice-policy.js';

const NAMES = ['ELANOUS_NEXUS_TAILNET_POLICY', 'ELANOUS_STATE_DIR', 'ELANOUS_CONFIG_DIR'] as const, token = `dX4:${'aB_-9'.repeat(28)}`;
const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
const keys = { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') };
let dir = '', before: (string | undefined)[] = [];
const gate = (more: Record<string, unknown>) => writeFileSync(join(dir, 'policy.yaml'), JSON.stringify({ listen: { host: '127.0.0.1', port: 5, passThrough: true }, routes: [],
  operator: { member_server: 'https://api.example.test', company: 'acme', address: 'https://hq.example.ts.net:8443', devices: ['nLaptop'], phones: ['nFold'], ...more } }));
const google = { google_notices: { project: 'some-notices', sign_in: '/home/op/.config/gcloud' } };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'android-')); before = NAMES.map(name => process.env[name]);
  Object.assign(process.env, { ELANOUS_NEXUS_TAILNET_POLICY: join(dir, 'policy.yaml'), ELANOUS_STATE_DIR: dir, ELANOUS_CONFIG_DIR: dir });
  _setPushSubsPathForTest(join(dir, 'subs.json'));
});
afterEach(() => { _setGoogleHereForTest(undefined); NAMES.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; }); rmSync(dir, { recursive: true, force: true }); });

const from = (device: string, path: string, body?: unknown) => { const req = new Request(`http://localhost${path}`, { headers: { authorization: 'Bearer t' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) }); registerRequestDevice(req, device); return req; };
const here = async (device: string) => (await (await handleIphoneDoor(from(device, '/v1/push/iphone?for=android'), { bearerToken: 't' } as never)).json() as { here: boolean; for: string });
const sends = async (device: string) => { const said = await here(device); expect(said.for).toBe('android'); return said.here; };
const subscribe = async (device: string) => (await handleSubscribePush(from(device, '/v1/push/subscribe', { subscription: { endpoint: `google:${token}`, keys }, kind: 'phone', lang: 'ko', label: 'Fold' }), { bearerToken: 't' } as never)).status;
const ring = (kind: string) => sendPushTo(listSubscriptions(), noticePush(kind, { url: '/app/', tag: 'q' }));

test('only a listed phone of a headquarters whose gate names a project is told, and only the kinds of the headquarters', async () => {
  const gone: { to: string; block: string }[] = [];
  _setGoogleHereForTest(async (to, block) => { gone.push({ to, block }); return 'taken'; });
  gate({ phone_notices: 'on' });
  claimPhoneInvite(makePhoneInvite({ headquarters: true }).code, 'Fold', { device: 'nFold' });
  expect([await sends('nFold'), await subscribe('nFold')]).toEqual([false, 403]); // off: no project is named
  gate({ phone_notices: 'on', google_notices: { project: 'some-notices', sign_in: '/a/../b' } });
  expect(await sends('nFold')).toBe(false);
  gate({ phone_notices: 'test', ...google });
  expect([await sends('nFold'), await sends('nLaptop'), await subscribe('nLaptop'), await subscribe('nFold')]).toEqual([true, false, 403, 201]);
  expect(readFileSync(join(dir, 'subs.json'), 'utf8')).not.toContain(token);
  await ring('decision'); await ring('owner_decision');
  expect(gone).toEqual([]);
  expect(await ring('test')).toMatchObject({ delivered: 1 });
  expect(gone[0]!.to).toBe(token);
  gate({ phone_notices: 'on', ...google });
  await ring('decision'); expect(gone).toHaveLength(1);
  await ring('owner_decision'); expect(gone).toHaveLength(2);
  // Switched off again: nothing leaves, and the phone is not forgotten for it.
  gate({ phone_notices: 'on' }); await ring('test');
  expect([gone.length, listSubscriptions().length]).toEqual([2, 1]);
  gate({ phone_notices: 'on', ...google }); endPhone(listPhones()[0]!.id);
  expect(await ring('test')).toMatchObject({ delivered: 0, removed: 1 });
  expect([gone.length, listSubscriptions().length]).toEqual([2, 0]);
});

test('Google gets a device name and a block, no words; a pass is used again until its time', async () => {
  const sent: { url: string; auth: string | null; body: any }[] = []; let passes = 0, clock = 0, answer = () => new Response('{}');
  const send = googleSender({ project: 'some-notices', now: () => clock, pass: async () => `pass-${++passes}`,
    fetch: (async (url: string, init: RequestInit) => { sent.push({ url, auth: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) }); return answer(); }) as never });
  expect(await send(token, 'BLOCK', 'same')).toBe('taken'); expect(await send(token, 'BLOCK')).toBe('taken');
  expect(sent[0]).toEqual({ url: 'https://fcm.googleapis.com/v1/projects/some-notices/messages:send', auth: 'Bearer pass-1',
    body: { message: { token, data: { locked: 'BLOCK', same: 'same' }, android: { priority: 'HIGH', ttl: '3600s' } } } });
  expect(passes).toBe(1); clock = 180_000; await send(token, 'BLOCK'); expect(passes).toBe(2);
  const refuse = (status: number, code: string) => () => Response.json({ error: { status: 'X', details: [{ errorCode: code }] } }, { status });
  answer = refuse(404, 'UNREGISTERED'); expect(await send(token, 'B')).toBe('gone');
  answer = refuse(403, 'SENDER_ID_MISMATCH'); expect(await send(token, 'B')).toBe('key');
  answer = () => new Response('{}'); await send(token, 'B'); const before = [passes, sent.length];
  // A pass that ended meanwhile: one more try with a fresh one, and the notice is not lost.
  answer = () => { answer = () => new Response('{}'); return refuse(401, 'UNAUTHENTICATED')(); };
  expect(await send(token, 'B')).toBe('taken'); expect([passes, sent.length]).toEqual([before[0]! + 1, before[1]! + 2]);
  answer = refuse(503, 'UNAVAILABLE'); expect(await send(token, 'B')).toBe('failed'); expect(sent.length).toBe(before[1]! + 4); // twice, never more
  expect(await googleSender({ project: 'some-notices', pass: async () => null })(token, 'B')).toBe('failed');
  expect(await googleSender({ project: 'some-notices', pass: async () => 'p', fetch: (async () => { throw new Error('away'); }) as never })(token, 'B')).toBe('failed');
});
