import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cameInByTicket, comeBack, comeIn, leave, takeTicket } from './hq-entry';

const TICKET = `hqt_${'a'.repeat(43)}`;
const originalWindow = globalThis.window, originalStorage = globalThis.localStorage;
let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  const localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } };
  Object.assign(globalThis, { localStorage, window: { localStorage, location: { origin: 'https://hq.example.ts.net:8443', protocol: 'https:', host: 'hq.example.ts.net:8443' } } });
});
afterEach(() => { Object.assign(globalThis, { window: originalWindow, localStorage: originalStorage }); });

test('the ticket leaves the address before anything else happens, and nothing else is taken for one', () => {
  const seen: string[] = [];
  const history = { replaceState: (_: unknown, __: string, to: string) => { seen.push(to); } } as never;
  expect(takeTicket({ hash: `#ticket=${TICKET}`, pathname: '/app/hq/', search: '' }, history)).toBe(TICKET);
  expect(seen).toEqual(['/app/hq/']);
  for (const hash of ['', '#ticket=', '#ticket=elt_x', `#t=${TICKET}`, `#ticket=${TICKET}&next=//evil`]) expect(takeTicket({ hash, pathname: '/app/hq/', search: '' }, history)).toBeNull();
});

test('a ticket becomes the token of this device; the ticket goes in the body, never in an address', async () => {
  const asked: Array<[string, RequestInit]> = [];
  const door = (async (url: string, init: RequestInit) => { asked.push([url, init]); return Response.json({ token: 'elt_day', expiresAt: 'x' }); }) as never;
  expect(await comeIn(TICKET, door)).toBe('in');
  expect(asked[0]![0]).toBe('/hq/operator/session');
  expect(asked[0]![1].headers).toMatchObject({ 'x-elanous-desktop': 'hq-page' });
  expect(asked[0]![1].body).toBe(JSON.stringify({ ticket: TICKET }));
  expect(kept.get('elanous.daemon.token')).toBe('elt_day');
  expect(cameInByTicket()).toBe(true);
  await leave(door);
  expect(asked[1]![1]).toMatchObject({ method: 'DELETE', headers: { authorization: 'Bearer elt_day' } });
  expect(kept.get('elanous.daemon.token')).toBe('');
  expect(cameInByTicket()).toBe(false);
});

test('one of the own devices comes back without a ticket, and its browser hands over what it was given', async () => {
  const asked: RequestInit[] = [];
  const door = (async (_url: string, init: RequestInit) => { asked.push(init); return Response.json({ token: 'elt_next', expiresAt: 'x', own: true }); }) as never;
  expect(await comeBack(door)).toBe('in');
  expect(asked[0]).toMatchObject({ body: '{}', credentials: 'same-origin' });
  expect(kept.get('elanous.daemon.token')).toBe('elt_next');
  expect(await comeBack((async () => Response.json({ error: 'no-ticket' }, { status: 400 })) as never)).toBe('not-operator');
});

test('a refusal keeps nothing and says its own reason', async () => {
  for (const [error, why] of [['device-not-approved', 'device'], ['not-an-operator', 'not-operator'], ['member-server-unreachable', 'member'], ['member-server-busy', 'busy'], ['not-the-app', 'browser'], ['not-set-up', 'not-ready'], ['forbidden', 'not-ready']] as const)
    expect(await comeIn(TICKET, (async () => Response.json({ error }, { status: 403 })) as never)).toBe(why);
  expect(await comeIn(TICKET, (async () => { throw new Error('offline'); }) as never)).toBe('unreachable');
  expect(await comeIn(TICKET, (async () => Response.json({ token: 'something else' })) as never)).toBe('not-ready');
  expect(kept.size).toBe(0);
});
