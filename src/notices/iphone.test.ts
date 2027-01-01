import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleSubscribePush, handleUnsubscribePush } from '../nexus/api/meta-api.js';
import { getSecretAsync } from '../nexus/config/secrets/index.js';
import { _setPushSubsPathForTest, listSubscriptions } from '../web-push/subscriptions.js';
import { sendPushTo } from '../web-push/sender.js';
import { _setSenderDoorForTest, lockNotice, iphoneMark, keepIphone } from './iphone.js';
import { phoneKey } from './open-notice.js';
import { _setAppleHereForTest } from './apple-here.js';
import { claimPhoneInvite, endPhone, listPhones, makePhoneInvite } from '../auth/phone-keys.js';
import { registerRequestDevice } from '../nexus/api/request-device.js';
import { handleIphoneDoor } from '../nexus/api/meta-api.js';
import { noticePushPolicy } from './notice-push-policy.js';
import { noticePush } from './notice-policy.js';
import { trialDoor } from './trial-door.js';

const DEVICE = 'q'.repeat(43);
afterEach(() => { _setSenderDoorForTest(undefined); _setPushSubsPathForTest(null); });

test('the phone opens the lock of web push as its standard writes it (RFC 8291, appendix A)', () => {
  const phone = phoneKey(Buffer.from('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', 'base64url'), Buffer.from('BTBZMqHH6r4Tts7J_aSIgg', 'base64url'));
  expect(phone.keys.p256dh).toBe('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4');
  expect(phone.open('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'))
    .toBe('When I grow up, I want to be a watermelon');
});

test('a block says neither the words nor their length, fits, and only this phone opens it', () => {
  const phone = phoneKey(), short = lockNotice(phone.keys, { title: '정해 주세요' }), long = lockNotice(phone.keys, { title: '정해 주세요', body: '기다리는 결정이 하나 있어요.'.repeat(4) });
  expect(short.length).toBe(long.length);
  expect(short.length).toBeLessThan(noticePushPolicy.limits.block_bytes);
  expect(JSON.parse(phone.open(short))).toEqual({ title: '정해 주세요' });
  expect(() => phoneKey().open(short)).toThrow();
  expect(short).not.toBe(lockNotice(phone.keys, { title: '정해 주세요' }));
});

test('the computer sends the number and the block and nothing else; a phone that is gone is forgotten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iphone-')), phone = phoneKey(), asked: { url: string; body: string; who: string[] }[] = [];
  let status = 202;
  _setPushSubsPathForTest(join(dir, 'subs.json'));
  _setSenderDoorForTest({ base: 'https://api.example.test', fetch: (async (url: URL, init: RequestInit) => {
    asked.push({ url: String(url), body: String(init.body), who: Object.keys(init.headers as object) });
    return Response.json(status === 202 ? { sent: true } : { error: status === 404 ? 'phone-gone' : 'too-many-notices' }, { status });
  }) as unknown as typeof fetch });
  try {
    const subscribe = (keys = phone.keys, number = DEVICE) => handleSubscribePush(new Request('http://localhost/v1/push/subscribe', { method: 'POST', headers: { authorization: 'Bearer t' },
      body: JSON.stringify({ subscription: { endpoint: `iphone:${number}`, keys }, kind: 'phone', lang: 'en', label: '내 아이폰' }) }), { bearerToken: 't' } as never);
    expect((await subscribe()).status).toBe(201);
    // The number and the phone's second secret lie with the other secrets, not in the list.
    const listed = readFileSync(join(dir, 'subs.json'), 'utf8');
    for (const secret of [DEVICE, phone.keys.auth]) expect(listed).not.toContain(secret);
    expect(await sendPushTo(listSubscriptions(), noticePush('decision', { url: '/app/home/', tag: 'd' }))).toMatchObject({ delivered: 1 });
    expect(asked[0]).toMatchObject({ url: 'https://api.example.test/v1/members/notice-push/send', who: ['content-type'] });
    const { device, block, ...rest } = JSON.parse(asked[0]!.body) as { device: string; block: string };
    expect([device, rest]).toEqual([DEVICE, {}]);
    expect(JSON.parse(phone.open(block))).toEqual({ title: 'Please decide', body: 'One decision is waiting for you.', url: '/app/home/', tag: 'd' });
    status = 429;
    expect(await sendPushTo(listSubscriptions(), noticePush('test', {}))).toMatchObject({ delivered: 0, removed: 0 });
    status = 404;
    expect(await sendPushTo(listSubscriptions(), noticePush('test', {}))).toMatchObject({ delivered: 0, removed: 1 });
    expect(listSubscriptions()).toEqual([]);
    // A new number of the same phone takes the place of the old one; taking the phone out of the settings ends it at the sender too.
    await subscribe(); await subscribe(phone.keys, 'r'.repeat(43));
    const [only, ...more] = listSubscriptions();
    expect(more).toEqual([]);
    status = 202;
    expect((await handleUnsubscribePush(new Request('http://localhost/', { method: 'DELETE', headers: { authorization: 'Bearer t' } }), only!.id, { bearerToken: 't' } as never)).status).toBe(200);
    expect(asked.at(-1)).toMatchObject({ url: 'https://api.example.test/v1/members/notice-push/forget', body: JSON.stringify({ device: 'r'.repeat(43) }) });
    expect(await getSecretAsync(`notices.iphone.${iphoneMark(only!.subscription.endpoint)}`)).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an iPhone with the app and Elanous on its home screen is told once, by the app', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iphone-')), record = (id: string, endpoint: string) => ({ id, subscription: { endpoint, keys: { p256dh: '', auth: '' } } });
  expect(await keepIphone({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: '', auth: '' } })).toBeNull();
  const trial = trialDoor(dir, { subscriptions: () => [record('app', `iphone:${'a'.repeat(32)}`), record('home-screen', 'https://web.push.apple.com/x'), record('android', 'https://fcm.googleapis.com/x')] });
  try {
    trial.door.happened({ key: 'chat:a', kind: 'answer_done', place: 'chat:a', url: '/app/', name: '' });
    await trial.pass();
    expect(trial.sent.map(one => one.to)).toEqual([['app', 'android']]);
  } finally { trial.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a headquarters sends to its own listed phone itself: only what is named for it, and nobody else', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iphone-')), phone = phoneKey(), gone: { token: string; sandbox: boolean; block: string }[] = [], token = 'ab'.repeat(32), policyFile = join(dir, 'policy.yaml');
  const before = { policy: process.env.ELANOUS_NEXUS_TAILNET_POLICY, state: process.env.ELANOUS_STATE_DIR, config: process.env.ELANOUS_CONFIG_DIR };
  const policy = (notices?: string) => writeFileSync(policyFile, JSON.stringify({ listen: { host: '127.0.0.1', port: 5, passThrough: true }, routes: [],
    operator: { member_server: 'https://api.example.test', company: 'acme', address: 'https://hq.example.ts.net:8443', devices: ['nLaptop'], phones: ['nPhone'], ...(notices ? { phone_notices: notices } : {}) } }));
  Object.assign(process.env, { ELANOUS_NEXUS_TAILNET_POLICY: policyFile, ELANOUS_STATE_DIR: dir, ELANOUS_CONFIG_DIR: dir });
  _setPushSubsPathForTest(join(dir, 'subs.json'));
  let answer: 'taken' | 'gone' = 'taken';
  _setAppleHereForTest(async (to, block) => { gone.push({ ...to, block }); return answer; });
  const from = (device: string | undefined, req: Request) => { if (device) registerRequestDevice(req, device); return req; };
  const door = async (device?: string) => (await (await handleIphoneDoor(from(device, new Request('http://localhost/v1/push/iphone', { headers: { authorization: 'Bearer t' } })), { bearerToken: 't' } as never)).json() as { here: boolean }).here;
  const subscribe = async (device?: string) => (await handleSubscribePush(from(device, new Request('http://localhost/v1/push/subscribe', { method: 'POST', headers: { authorization: 'Bearer t' },
    body: JSON.stringify({ subscription: { endpoint: `apple:${token}`, keys: phone.keys }, kind: 'phone', lang: 'ko', label: '아이폰 듀오' }) })), { bearerToken: 't' } as never)).status;
  const ring = (kind: string, data = {}) => sendPushTo(listSubscriptions(), noticePush(kind, { url: '/app/', tag: 'q', data }));
  try {
    policy('test');
    expect(await door('nPhone')).toBe(false); // listed, but no key of its own yet
    claimPhoneInvite(makePhoneInvite({ headquarters: true }).code, 'Duo', { device: 'nPhone' });
    expect([await door('nPhone'), await door('nLaptop'), await door()]).toEqual([true, false, false]);
    policy();
    expect(await door('nPhone')).toBe(false); // no switch: nothing is on
    policy('test');
    expect([await subscribe('nLaptop'), await subscribe(), await subscribe('nPhone')]).toEqual([403, 403, 201]);
    expect(readFileSync(join(dir, 'subs.json'), 'utf8')).not.toContain(token);
    // Before it is opened only the test goes; a question among the elans never.
    await ring('decision'); await ring('approval');
    expect(gone).toEqual([]);
    expect(await ring('test')).toMatchObject({ delivered: 1 });
    expect(gone).toHaveLength(1);
    expect(gone[0]).toMatchObject({ token, sandbox: false });
    expect(JSON.parse(phone.open(gone[0]!.block))).toMatchObject({ title: '알림이 잘 와요' });
    policy('on');
    await ring('decision');
    expect(gone).toHaveLength(1);
    // «It is over» follows what it ends.
    await ring('decision_over', { silent: true, kind: 'decision' }); expect(gone).toHaveLength(1);
    await ring('decision_over', { silent: true, kind: 'event_rule_asks' }); expect(gone).toHaveLength(2);
    // The phone's key ended: nothing is sent and the phone is forgotten.
    endPhone(listPhones()[0]!.id);
    expect(await ring('test')).toMatchObject({ delivered: 0, removed: 1 });
    expect([gone.length, listSubscriptions().length]).toEqual([2, 0]);
  } finally {
    _setAppleHereForTest(undefined); rmSync(dir, { recursive: true, force: true });
    for (const [name, value] of [['ELANOUS_NEXUS_TAILNET_POLICY', before.policy], ['ELANOUS_STATE_DIR', before.state], ['ELANOUS_CONFIG_DIR', before.config]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});
