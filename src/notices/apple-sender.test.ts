import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { appleSender, liveActivitySender } from './apple-sender.js';

const keyPem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const phone = { token: 'a'.repeat(64), sandbox: false };
/** Apple as it answers one notice. */
function apple(status: number, reason: string) {
  const says = { status, reason }, asked: string[] = [];
  const send = appleSender({ keyId: 'ABCDEFGHIJ', teamId: 'KLMNOPQRST', keyPem, http2Connect: host => ({ request() {
    const on: Record<string, (value?: unknown) => void> = {};
    return { on(event: string, listener: (value?: never) => void) { on[event] = listener as never; return this; }, end() {
      asked.push(host);
      queueMicrotask(() => { on.response!({ ':status': says.status }); if (says.reason) on.data!(JSON.stringify({ reason: says.reason })); on.end!(); });
    } } as never;
  } }) });
  return { send, says, asked };
}

test.each(['BadEnvironmentKeyInToken', 'InvalidProviderToken'])('a key that Apple refuses is not tried again: %s', async (reason) => {
  const t = apple(403, reason);
  expect(await t.send(phone, 'b')).toBe('key');
  expect(await t.send(phone, 'b')).toBe('key');
  expect(t.asked).toHaveLength(1);
  t.says.status = 200; t.says.reason = '';
  expect(await t.send({ ...phone, sandbox: true }, 'b')).toBe('taken'); // the other address of Apple is another question
  expect(await t.send(phone, 'b')).toBe('key');
});

test('a refusal that is not about the key does not stop the sender', async () => {
  const t = apple(503, 'ServiceUnavailable');
  expect(await t.send(phone, 'b')).toBe('failed');
  t.says.status = 400; t.says.reason = 'BadDeviceToken';
  expect(await t.send(phone, 'b')).toBe('gone');
  t.says.status = 200; t.says.reason = '';
  expect(await t.send(phone, 'b')).toBe('taken');
  expect(t.asked).toHaveLength(3);
});

test('the same thing sent again has the same name at Apple, so that it takes its own place on the phone', async () => {
  const names: unknown[] = [];
  const send = appleSender({ keyId: 'ABCDEFGHIJ', teamId: 'KLMNOPQRST', keyPem, http2Connect: () => ({ request(headers: Record<string, unknown>) {
    names.push(headers['apns-collapse-id']);
    const on: Record<string, (value?: unknown) => void> = {};
    return { on(event: string, listener: (value?: never) => void) { on[event] = listener as never; return this; }, end() { queueMicrotask(() => { on.response!({ ':status': 200 }); on.end!(); }); } } as never;
  } }) });
  await send(phone, 'b', 'one'); await send(phone, 'b', 'one'); await send(phone, 'b');
  expect(names).toEqual(['one', 'one', undefined]);
});

test('Live Activity sends only the allowed state and reports a dead token', async () => {
  const requests: { headers: Record<string, unknown>; body: unknown }[] = [];
  const send = liveActivitySender({ keyId: 'ABCDEFGHIJ', teamId: 'KLMNOPQRST', keyPem, now: () => 1700000000000, http2Connect: () => ({ request(headers: Record<string, unknown>) {
    const on: Record<string, (value?: unknown) => void> = {};
    return { on(event: string, listener: (value?: never) => void) { on[event] = listener as never; return this; }, end(body: string) {
      requests.push({ headers, body: JSON.parse(body) });
      queueMicrotask(() => { on.response!({ ':status': 410 }); on.end!(); });
    } } as never;
  } }) });
  expect(await send(phone, { kind: 'mission', completedSteps: 1, totalSteps: 3, startedAt: 1699999900, title: 'secret work' } as never, 'end')).toBe('gone');
  expect(requests[0]!.body).toEqual({ aps: { timestamp: 1700000000, event: 'end', 'content-state': { kind: 'mission', completedSteps: 1, totalSteps: 3, startedAt: 1699999900 } } });
  expect(requests[0]!.headers['apns-push-type']).toBe('liveactivity');
  expect(requests[0]!.headers['apns-topic']).toBe('com.elanvitalai.elanous.ios.push-type.liveactivity');
});

test('concurrent Live Activity sends use one topic suffix in both Apple environments and preserve failures', async () => {
  const requests: { host: string; headers: Record<string, unknown> }[] = [];
  const send = liveActivitySender({ keyId: 'ABCDEFGHIJ', teamId: 'KLMNOPQRST', keyPem, now: () => 1700000000000, http2Connect: host => ({ request(headers: Record<string, unknown>) {
    const on: Record<string, (value?: unknown) => void> = {};
    return { on(event: string, listener: (value?: never) => void) { on[event] = listener as never; return this; }, end() {
      requests.push({ host, headers });
      queueMicrotask(() => { on.response!({ ':status': host === 'api.sandbox.push.apple.com' ? 503 : 200 }); on.end!(); });
    } } as never;
  } }) });
  const state = { kind: 'mission' as const, completedSteps: 0, totalSteps: 0, startedAt: 0 };
  expect(await Promise.all([send(phone, state, 'update'), send({ ...phone, sandbox: true }, state, 'end')])).toEqual(['taken', 'failed']);
  expect(requests.map(({ host, headers }) => [host, headers['apns-topic'], headers['apns-push-type']])).toEqual([
    ['api.push.apple.com', 'com.elanvitalai.elanous.ios.push-type.liveactivity', 'liveactivity'],
    ['api.sandbox.push.apple.com', 'com.elanvitalai.elanous.ios.push-type.liveactivity', 'liveactivity'],
  ]);
  expect(await send(phone, { ...state, completedSteps: 1 }, 'update')).toBe('failed');
  expect(requests).toHaveLength(2);
});
