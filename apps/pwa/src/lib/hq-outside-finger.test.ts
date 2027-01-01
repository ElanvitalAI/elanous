import { afterEach, expect, test } from 'bun:test';
import { requestSum as doorSum } from '../../../../src/hq-door/forward';
import { NoFinger, prepareFinger, requestSum, withFinger } from './hq-outside-finger';

const PATH = '/v1/sessions/store/a', bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const outside = (): void => { (globalThis as Record<string, unknown>).document = { querySelector: () => ({ getAttribute: () => 'design,chat' }) }; };
const had = Object.getOwnPropertyDescriptor(globalThis, 'document');
afterEach(() => { if (had) Object.defineProperty(globalThis, 'document', had); else delete (globalThis as Record<string, unknown>).document; });

function door(yes: unknown = { ok: true, yes: 'token-of-the-yes' }) {
  const sent: [string, Record<string, unknown>][] = [], looked: PublicKeyCredentialRequestOptions[] = [];
  const send = async (to: string, init: RequestInit): Promise<Response> => { sent.push([to, JSON.parse(String(init.body))]); return Response.json(to === '/door/ask' ? { ok: true, question: 'cXVlc3Rpb24', host: 'hq.example.app', keys: ['a2V5'] } : yes); };
  const keys = { get: async (want?: CredentialRequestOptions) => { looked.push(want!.publicKey!); return { id: 'a2V5', response: { clientDataJSON: bytes('client'), authenticatorData: bytes('data'), signature: bytes('sign') } } as unknown as Credential; } };
  return { sent, looked, send, keys };
}

test('the page makes the same sum as the door', async () => {
  for (const [method, path, body] of [['DELETE', PATH, ''], ['POST', '/v1/x?a=1', '{"b":"가"}']] as const) expect(await requestSum(method, path, body)).toBe(doorSum(method, new URL(`http://hq.example.app${path}`), new TextEncoder().encode(body)));
});
test('at the headquarters itself no finger is asked', async () => {
  const it = door(); await prepareFinger('DELETE', PATH, '', it.send);
  expect(await withFinger('DELETE', PATH, '', it.send, it.keys)).toEqual({}); expect(it.sent).toEqual([]);
});
test('the question fetched before the press is used once, for this request only', async () => {
  outside(); const it = door(), sum = await requestSum('DELETE', PATH);
  await prepareFinger('DELETE', PATH, '', it.send);
  expect(await withFinger('DELETE', PATH, '', it.send, it.keys)).toEqual({ 'x-door-yes': 'token-of-the-yes' });
  expect(it.sent).toEqual([['/door/ask', { what: sum }], ['/door/yes', { passkey: { id: 'a2V5', client: 'Y2xpZW50', data: 'ZGF0YQ', signature: 'c2lnbg' } }]]);
  expect(new TextDecoder().decode(it.looked[0]!.challenge as ArrayBuffer)).toBe('question'); expect(it.looked[0]!.userVerification).toBe('required'); expect(it.looked[0]!.rpId).toBe('hq.example.app');
  await prepareFinger('DELETE', PATH, '', it.send); await withFinger('DELETE', '/v1/sessions/store/b', '', it.send, it.keys);
  expect(it.sent.filter(([to]) => to === '/door/ask').map(([, what]) => what.what)).toEqual([sum, sum, await requestSum('DELETE', '/v1/sessions/store/b')]);
});
test('no finger, or one the door does not take: the request is not sent', async () => {
  outside(); const it = door({ ok: false, reason: 'other-key' });
  expect(withFinger('DELETE', PATH, '', it.send, it.keys)).rejects.toBeInstanceOf(NoFinger);
  const closed = { get: async () => { throw new DOMException('closed', 'NotAllowedError'); } };
  await expect(withFinger('DELETE', PATH, '', door().send, closed)).rejects.toThrow('NotAllowedError');
});
