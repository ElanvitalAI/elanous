// SHARE-INTO-CHAT-AND-ROOM — «Saved»: one press, no chat, and no key of an address is kept.
import { afterEach, expect, test } from 'bun:test';
import { canKeep, keepThing, needsSignIn } from './keep-thing';

const kept = globalThis.fetch;
afterEach(() => { globalThis.fetch = kept; });
const config = { baseUrl: 'http://x', token: '', provider: '' } as never;
function door(signedIn = true) {
  const got: { key: string | null; body: unknown }[] = [];
  globalThis.fetch = (async (url: URL, init?: RequestInit) => {
    if (String(url).endsWith('/v1/members')) return signedIn ? Response.json({ member: { id: 'm' } }) : new Response('', { status: 401 });
    got.push({ key: new Headers(init?.headers).get('idempotency-key'), body: JSON.parse(String(init!.body)) });
    return Response.json({ id: 's1' }, { status: 201 });
  }) as never;
  return got;
}

test('an address, a film and words are kept as what they are, under one name for a second press', async () => {
  const got = door();
  await keepThing(config, 'k', [{ kind: 'page', title: 'Cups', url: 'https://a.test/c?token=t&p=1' }, { kind: 'page', title: 'Film', url: 'https://youtu.be/abc' }, { kind: 'text', title: 'one', text: 'one\ntwo' }]);
  expect(got).toEqual([
    { key: 'k-0:url', body: { kind: 'web', source: 'pwa', raw: { url: 'https://a.test/c?p=1', text: 'Cups' } } },
    { key: 'k-1:url', body: { kind: 'youtube', source: 'pwa', raw: { url: 'https://youtu.be/abc', text: 'Film' } } },
    { key: 'k-2:text', body: { kind: 'text', source: 'pwa', raw: { text: 'one\ntwo' } } },
  ]);
});

test('says what cannot be kept, and that a sign-in is missing', async () => {
  expect(canKeep([{ kind: 'design', title: 'x', href: '/design/studio?board=b' }])).toBe(false);
  expect(canKeep([{ kind: 'file', title: 'x', file: new File(['x'], 'a.pdf', { type: 'application/pdf' }) }])).toBe(false);
  expect(canKeep([{ kind: 'picture', title: 'x', file: new File(['x'], 'a.png', { type: 'image/png' }) }])).toBe(true);
  door(false);
  const error = await keepThing(config, 'k', [{ kind: 'text', title: 'a', text: 'a' }]).catch((e) => e);
  expect(needsSignIn(error)).toBe(true);
});
