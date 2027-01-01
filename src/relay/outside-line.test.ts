// A browser far away reaches the door of a computer whose owner opened it, and nothing else there. The real relay, the real host connector and real sockets.
import { afterEach, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { generateDaemonKeyPair, serverIdFromPublicKey } from './channel.js';
import { connectRelayHost, type RelayDeviceEnd, type RelayOutsideLine } from './host-connector.js';
import { createOutsideCounter, NOT_OPEN, OUTSIDE_PAGE_ORIGIN, outsideHandle, outsideLimits, readOutsideSaid, TOO_MANY } from './outside-line.js';
import { startRelayServer, type RelayServerOptions } from './relay-server.js';

const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); });
async function until<T>(f: () => T | undefined | null | false, what: string): Promise<T> {
  for (let n = 0; n < 300; n++) { const v = f(); if (v) return v; await Bun.sleep(10); }
  throw new Error(`not within 3 s: ${what}`);
}
const words = (b: Uint8Array): string => new TextDecoder().decode(b), bytes = (t: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(t);

async function computer(handle: string) {
  const daemonKeys = await generateDaemonKeyPair(), signing = generateKeyPairSync('ed25519');
  return { handle, member: `m-${handle}`, daemonKeys, key: signing.privateKey, serverId: serverIdFromPublicKey(daemonKeys.publicKey), pub: (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url') };
}
type Computer = Awaited<ReturnType<typeof computer>>;
const start = (options: RelayServerOptions) => { const relay = startRelayServer({ hostname: '127.0.0.1', port: 0, publicDomain: 'elanous.app', outsideLines: true, ...options }); undo.push(() => relay.stop()); return relay; };
const members = (computers: Computer[], more: RelayServerOptions = {}) => start({ memberRequired: true, trustedHostKeys: new Map(computers.map((c) => [c.serverId, c.pub])),
  hostOwnerMemberIds: new Map(computers.map((c) => [c.serverId, c.member])), publicDispatchRoutes: new Map(computers.map((c) => [c.handle, { serverId: c.serverId, ownerMemberId: c.member }])),
  validateMemberToken: async (t) => (t.startsWith('emt_') ? { memberId: t.slice(4) } : null), ...more });
type Relay = ReturnType<typeof startRelayServer>;
/** The computer's end. It answers with the same words. */
async function connect(relay: Relay, c: Computer, doors = true) {
  const lines: (RelayOutsideLine & { heard: string[]; over: boolean })[] = [], requests: string[] = [];
  const host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys: c.daemonKeys, hostSigningKey: c.key, getMemberToken: () => `emt_${c.member}`,
    handleRequest: (r) => { requests.push(new URL(r.url).pathname); return new Response(`whole ${new URL(r.url).pathname}`, { headers: { 'x-host': r.headers.get('host') ?? '', 'x-cookie': r.headers.get('cookie') ?? '' } }); },
    ...(doors ? { onOutsideLine: (line: RelayOutsideLine): RelayDeviceEnd => { const one = { ...line, heard: [] as string[], over: false }; lines.push(one);
      return { take: (b) => { one.heard.push(words(b)); one.send(bytes(`heard ${words(b)}`)); }, gone: () => { one.over = true; } }; } } : {}) });
  undo.push(() => host.close());
  return { host, lines, requests };
}
let visitor = 0;
/** The browser. Its headers are written as a browser and the edge proxy write them. */
function browser(relay: Relay, handle: string, o: { origin?: string; from?: string; path?: string } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${relay.port}${o.path ?? '/outside-terminal'}`, { headers: { host: `${handle}.elanous.app`, origin: o.origin ?? OUTSIDE_PAGE_ORIGIN, 'x-forwarded-for': o.from ?? `203.0.113.${++visitor % 250}` } } as unknown as string[]);
  const got: string[] = [], state = { text: [] as string[], closed: 0, why: '', open: false, at: 0 }, began = Date.now();
  ws.binaryType = 'arraybuffer'; undo.push(() => ws.close());
  ws.onopen = () => { state.open = true; };
  ws.onmessage = (e) => { if (typeof e.data === 'string') state.text.push(e.data); else got.push(words(new Uint8Array(e.data as ArrayBuffer))); };
  ws.onclose = (e) => { state.closed = e.code; state.why = e.reason; state.at = Date.now() - began; };
  return { ws, got, state, open: () => until(() => state.open, 'open'), closed: () => until(() => state.closed, 'closed') };
}

describe('lines from outside', () => {
  test('an open door gets the bytes both ways; the request road of the computer hears nothing', async () => {
    const c = await computer('ann'), relay = members([c]), end = await connect(relay, c);
    expect(end.host.sayOutsideDoor(true)).toBe(true); await Bun.sleep(50);
    const b = browser(relay, 'ann'); await b.open(); await until(() => end.lines[0], 'a line');
    b.ws.send(bytes('hello')); await until(() => b.got[0], 'an answer');
    expect(b.got).toEqual(['heard hello']); expect(end.lines[0]!.handle).toBe('ann'); expect(end.requests).toEqual([]); expect(b.state.text).toEqual([]);
    b.ws.close(); await until(() => end.lines[0]!.over, 'told');
  });
  test('an unknown name, a sleeping computer and a closed door cannot be told apart', async () => {
    const shut = await computer('ann'), asleep = await computer('bob'), relay = members([shut, asleep]); await connect(relay, shut);
    const seen: unknown[][] = [];
    for (const name of ['ann', 'bob', 'nobody', 'relay']) { const b = browser(relay, name); await b.closed(); seen.push([b.state.open, b.state.closed, b.state.why]); seen.at(-1)!.push(b.state.at + 20 > outsideLimits.not_open_ms); }
    expect(new Set(seen.map((s) => JSON.stringify(s)))).toEqual(new Set([JSON.stringify([true, NOT_OPEN, 'not open', true])]));
  });
  test('another site, another path and a text message get nothing', async () => {
    const c = await computer('ann'), relay = members([c]), end = await connect(relay, c); end.host.sayOutsideDoor(true); await Bun.sleep(50);
    for (const o of [{ origin: 'https://evil.example' }, { origin: '' }, { origin: 'null' }, { origin: `${OUTSIDE_PAGE_ORIGIN}.evil.example` }]) { const b = browser(relay, 'ann', o); await b.closed(); expect(b.state.open).toBe(false); }
    const client = browser(relay, 'ann', { path: `/client?serverId=${c.serverId}` }); expect(await client.closed()).toBe(4401);
    const b = browser(relay, 'ann'); await b.open(); await until(() => end.lines[0], 'a line'); b.ws.send('text'); expect(await b.closed()).toBe(1003);
    expect(end.lines).toHaveLength(1); expect(end.lines[0]!.heard).toEqual([]);
  });
  test('one visitor holds only so many waiting places; a finger frees them; a crowd does not take the owner\'s own room', async () => {
    const c = await computer('ann'), relay = members([c]), end = await connect(relay, c); end.host.sayOutsideDoor(true); await Bun.sleep(50);
    const most = outsideLimits.waiting_a_visitor; for (let i = 0; i < most; i++) await browser(relay, 'ann', { from: '198.51.100.1' }).open();
    await until(() => end.lines.length === most, 'all of them');
    expect(await browser(relay, 'ann', { from: '198.51.100.1' }).closed()).toBe(TOO_MANY);
    end.lines[0]!.known(); await Bun.sleep(50);
    await browser(relay, 'ann', { from: '198.51.100.1' }).open(); await until(() => end.lines.length === most + 1, 'one more');
    for (let n = end.lines.length - 1; n < outsideLimits.waiting_a_computer; n++) await browser(relay, 'ann').open();
    await until(() => end.lines.length === outsideLimits.waiting_a_computer + 1, 'full');
    expect(await browser(relay, 'ann').closed()).toBe(TOO_MANY);
    const owner = new WebSocket(`ws://127.0.0.1:${relay.port}/client?serverId=${c.serverId}`, ['emt_m-ann']); let connected = false; owner.onmessage = (e) => { connected ||= String(e.data).includes('"connected"'); };
    undo.push(() => owner.close()); await until(() => connected, 'the owner');
  });
  test('switching off cuts every line, and a computer that goes takes its door with it', async () => {
    const c = await computer('ann'), relay = members([c]), end = await connect(relay, c); end.host.sayOutsideDoor(true); await Bun.sleep(50);
    const one = browser(relay, 'ann'); await one.open(); await until(() => end.lines[0], 'a line'); end.lines[0]!.known();
    end.host.sayOutsideDoor(false); expect(await one.closed()).toBe(1000); expect(await browser(relay, 'ann').closed()).toBe(NOT_OPEN);
    end.host.sayOutsideDoor(true); await Bun.sleep(50); const two = browser(relay, 'ann'); await two.open(); await until(() => end.lines[1], 'a line');
    end.lines[1]!.close(4401); expect(await two.closed()).toBe(4401);
    end.host.close(); await Bun.sleep(50); await connect(relay, c); expect(await browser(relay, 'ann').closed()).toBe(NOT_OPEN);
  });
  test('a relay without the start flag offers nothing, and a computer without such a door closes the line', async () => {
    const c = await computer('ann'), old = members([c], { outsideLines: false }), end = await connect(old, c); expect(end.host.sayOutsideDoor(true)).toBe(false);
    const b = browser(old, 'ann'); await b.closed(); expect(b.state.open).toBe(false);
    const relay = members([c]), bare = await connect(relay, c, false); bare.host.sayOutsideDoor(true); await Bun.sleep(50); expect(await browser(relay, 'ann').closed()).toBe(1000);
  });
  test('the common name leads to the common page and is nobody\'s, also when somebody holds it', async () => {
    const c = await computer('terminal'), relay = members([c]), end = await connect(relay, c); end.host.sayOutsideDoor(true); await Bun.sleep(50);
    for (const path of ['/', '/terminal', '/app/chat/', '/v1/x']) { const r = await fetch(`http://127.0.0.1:${relay.port}${path}`, { redirect: 'manual', headers: { host: 'terminal.elanous.app' } }); expect([r.status, r.headers.get('location')]).toEqual([302, `${OUTSIDE_PAGE_ORIGIN}/`]); }
    expect((await fetch(`http://127.0.0.1:${relay.port}/`, { method: 'POST', headers: { host: 'terminal.elanous.app' } })).status).toBe(404);
    expect(await browser(relay, 'terminal').closed()).not.toBe(1000); expect(end.lines).toHaveLength(0); expect(end.requests).toEqual([]);
  });
  test('/terminal leads every name to the one page', async () => {
    const c = await computer('ann'), relay = members([c]);
    for (const name of ['ann', 'nobody']) { const r = await fetch(`http://127.0.0.1:${relay.port}/terminal`, { redirect: 'manual', headers: { host: `${name}.elanous.app` } }); expect([r.status, r.headers.get('location')]).toEqual([302, `${OUTSIDE_PAGE_ORIGIN}/#h=${name}`]); }
  });
});

describe('a relay for one whole address', () => {
  test('its computer may answer a page of fifty files at once; a shared relay keeps its pace', async () => {
    const c = await computer('hq'), relay = start({ trustedHostKeys: new Map([[c.serverId, c.pub]]), publicServerId: c.serverId, publicUserId: 'hq', wholeHost: {} }), file = new Uint8Array(300_000).fill(65);
    const host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys: c.daemonKeys, hostSigningKey: c.key, handleRequest: () => new Response(file) }); undo.push(() => host.close());
    await until(() => relay.publicHostReady(c.serverId), 'ready');
    const all = await Promise.all(Array.from({ length: 50 }, async (_, n) => { const r = await fetch(`http://127.0.0.1:${relay.port}/app/${n}.js`, { headers: { host: 'hq.elanous.app' } }); return [r.status, (await r.arrayBuffer()).byteLength]; }));
    expect(all.filter(([status, size]) => status !== 200 || size !== file.length)).toEqual([]); expect(relay.publicHostReady(c.serverId)).toBe(true);
  });
  test('every request of that address goes to its computer as it is, and the terminals to the other one', async () => {
    const pages = await computer('hq'), terminals = await computer('hq2');
    const relay = start({ trustedHostKeys: new Map([pages, terminals].map((c) => [c.serverId, c.pub])), publicServerId: pages.serverId, publicUserId: 'hq', wholeHost: { terminals: terminals.serverId } });
    const get = (path: string, host = 'hq.elanous.app', headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${relay.port}${path}`, { headers: { host, ...headers } });
    expect((await get('/')).status).toBe(503);
    const end = await connect(relay, pages), other = await connect(relay, terminals); await until(() => relay.publicHostReady(pages.serverId), 'ready');
    for (const path of ['/', '/door/state', '/app/design/link/', '/v1/design/boards', '/.well-known/elanous/apps', '/.well-known/elanous/report']) { const r = await get(path, undefined, { cookie: 'a=1', accept: 'text/html' }); expect([r.status, await r.text(), r.headers.get('x-host'), r.headers.get('x-cookie')]).toEqual([200, `whole ${path}`, 'hq.elanous.app', 'a=1']); }
    for (const host of ['ann.elanous.app', 'x--hq.elanous.app', 'evil.example', 'hq.elanous.app.evil.example']) expect((await get('/', host)).status).toBe(404);
    other.host.sayOutsideDoor(true); await Bun.sleep(50);
    const b = browser(relay, 'hq'); await b.open(); await until(() => other.lines[0], 'a line'); expect(end.lines).toHaveLength(0); expect(other.requests).toEqual([]);
    expect(await browser(relay, 'ann').closed()).toBe(NOT_OPEN);
  });
  test('it cannot be mixed with members', async () => {
    const c = await computer('hq'), one = { trustedHostKeys: new Map([[c.serverId, c.pub]]), publicServerId: c.serverId, publicUserId: 'hq' };
    expect(() => startRelayServer({ ...one, publicDomain: 'elanous.app', memberRequired: true, hostOwnerMemberIds: new Map([[c.serverId, 'm']]), validateMemberToken: async () => null, wholeHost: {} })).toThrow('no members');
    expect(() => startRelayServer({ ...one, publicDomain: 'elanous.app', wholeHost: { terminals: 'f'.repeat(64) } })).toThrow('one computer');
    expect(() => startRelayServer({ ...one, publicDomain: 'elanous.app' })).toThrow('publicUserId');
  });
});

test('the counter forgets a visitor after his minute, and refuses new ones when it is full', () => {
  const small = createOutsideCounter({ ...outsideLimits, new_a_minute: 2, visitors_counted: 2 });
  expect([small.come('a', 0), small.come('a', 1), small.come('a', 2), small.come('b', 3), small.come('c', 4), small.come('a', 60_000), small.come('c', 60_001)]).toEqual([true, true, false, true, false, true, true]);
});
test('a line that was opened gives its try back; a guess does not', () => {
  const small = createOutsideCounter({ ...outsideLimits, new_a_minute: 1 });
  for (let i = 0; i < 5; i++) { expect(small.come('a', i)).toBe(true); small.opened('a'); }
  expect([small.come('a', 6), small.come('a', 7)]).toEqual([true, false]);
});
test('names and words are read exactly', () => {
  expect(['ann.elanous.app', 'app--ann.elanous.app', 'a.b.elanous.app', 'elanous.app', 'ann.elanous.app.x', 'ANN.elanous.app'].map((h) => outsideHandle(h, 'elanous.app'))).toEqual(['ann', undefined, undefined, undefined, undefined, undefined]);
  expect([{ type: 'outside-door', on: 'yes' }, { type: 'outside-line-close' }, { type: 'x', clientId: 1 }, { type: 'outside-line-close', clientId: 1, code: 9999 }].map(readOutsideSaid)).toEqual([undefined, undefined, undefined, { kind: 'close', clientId: 1, code: 1000 }]);
});
