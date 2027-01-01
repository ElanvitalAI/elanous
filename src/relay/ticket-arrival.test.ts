import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { generateDaemonKeyPair, serverIdFromPublicKey } from './channel.js';
import { webChatTicketKeys, webChatTicketWords } from '../members/webchat-ticket.js';
import { connectRelayHost } from './host-connector.js';
import { startRelayServer } from './relay-server.js';
import { createRelayWebChatLedger, createWebChatHandoffLedger, routeBareWebChatHostRequest } from '../nexus/api/http-server.js';

// The real relay, the real sealed line and the real check on the computer. The members and the computer are invented.
const KEY = 'ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY', kept = process.env[KEY], FROM = 'https://api.elanous.ai', usedDir = mkdtempSync(join(tmpdir(), 'tickets-used-'));
const pair = generateKeyPairSync('ed25519'), stranger = generateKeyPairSync('ed25519').privateKey, list = webChatTicketKeys() as Record<string, string>;
const signed = (memberId: string, handle: string, { from = pair.privateKey as KeyObject, kid = 'test-arrival', iat = Date.now(), words = webChatTicketWords } = {}) => {
  const body = Buffer.from(JSON.stringify({ kid, handle, memberId, nonce: randomBytes(16).toString('base64url'), iat, exp: iat + 60_000 })).toString('base64url');
  return `wch2_${body}.${sign(null, words(body), from).toString('base64url')}`;
};
/** What a computer before this version says to every ticket of the new kind. */
let old: string | undefined;
const tickets = createWebChatHandoffLedger({}, Date.now, { usedDir }), pins = createRelayWebChatLedger({}), reached: { method: string; search: string; headers: Headers }[] = [];
let relay: ReturnType<typeof startRelayServer>, host: Awaited<ReturnType<typeof connectRelayHost>>, connectAgain: () => Promise<void>;

/** The relay itself says whether the computer is there: a busy server takes as long as it needs. */
const there = async (relay: ReturnType<typeof startRelayServer>, serverId: string, wanted: boolean): Promise<void> => {
  const end = Date.now() + 20_000; // not-policy: how long a busy test server may take
  while (relay.publicHostReady(serverId) !== wanted) {
    if (Date.now() > end) throw new Error(`the relay does not ${wanted ? 'see the computer' : 'notice that the computer is gone'}`);
    await new Promise((done) => setTimeout(done, 5)); // wait-reason: asks the relay again
  }
};
let computer = '';
beforeAll(async () => {
  process.env[KEY] = 'invented-key-for-this-test-only-32-bytes'; list['test-arrival'] = String(pair.publicKey.export({ format: 'jwk' }).x);
  pins.recordPin('tester', 'member-one', Promise.resolve({ ok: true }));
  const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(7)), serverId = serverIdFromPublicKey(daemonKeys.publicKey), signing = generateKeyPairSync('ed25519');
  computer = serverId;
  relay = startRelayServer({ port: 0, hostname: '127.0.0.1', publicDomain: 'elanous.app', publicServerId: serverId, publicUserId: 'tester', memberRequired: true,
    trustedHostKeys: new Map([[serverId, (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url')]]),
    hostOwnerMemberIds: new Map([[serverId, 'member-one']]), validateMemberToken: async (token) => token === 'emt_host' ? { memberId: 'member-one', expiresAt: '2100-01-01T00:00:00Z' } as never : null });
  connectAgain = async () => {
    host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys, hostSigningKey: signing.privateKey, getMemberToken: async () => 'emt_host',
      async handleRequest(request) {
        reached.push({ method: request.method, search: new URL(request.url).search, headers: request.headers });
        if (old && new URL(request.url).pathname === '/app/chat/handoff') return Response.json({ error: old }, { status: 401 });
        return await routeBareWebChatHostRequest(request, { pinnedHandles: pins.handles, pinOwners: pins.pinOwners, webChatHandoff: tickets }) ?? new Response(null, { status: 404 });
      } });
    await there(relay, serverId, true);
  };
  await connectAgain();
});
afterAll(() => { host?.close(); relay?.stop(); delete list['test-arrival']; rmSync(usedDir, { recursive: true, force: true }); if (kept === undefined) delete process.env[KEY]; else process.env[KEY] = kept; });

const form = (ticket: string) => new URLSearchParams({ ticket }).toString();
const send = (body: string, { handle = 'tester', path = '/app/chat/handoff', ...more }: Record<string, string> = {}) => {
  const headers: Record<string, string> = { host: `${handle}.elanous.app`, origin: FROM, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', ...more };
  for (const [name, value] of Object.entries(headers)) if (!value) delete headers[name];
  return fetch(`http://127.0.0.1:${relay.port}${path}`, { method: 'POST', redirect: 'manual', headers, body });
};
const seen = async (answer: Response) => ({ status: answer.status, body: await answer.text(), headers: [...answer.headers].filter(([name]) => !['date', 'connection', 'content-length'].includes(name)) });
const REFUSED = { status: 303, body: '', headers: [['cache-control', 'no-store'], ['location', '/'], ['referrer-policy', 'no-referrer']] as [string, string][] };
const refused = async (answer: Response) => expect(await seen(answer)).toEqual(REFUSED);
const right = () => signed('member-one', 'tester');

test('a right ticket in the form lets the member in, and the ticket is in nothing that the browser gets', async () => {
  reached.length = 0;
  const ticket = right(), answer = await send(form(ticket), { cookie: 'other=1', authorization: 'Bearer x', referer: `${FROM}/` });
  expect([answer.status, answer.headers.get('location'), answer.headers.get('referrer-policy'), answer.headers.get('cache-control')]).toEqual([303, '/app/chat/', 'no-referrer', 'no-store']);
  const cookies = answer.headers.getSetCookie();
  expect(cookies.length).toBe(4);
  for (const one of cookies) expect(one).toMatch(/^__Secure-elanous_webchat_session=wcs_[^;]+; Path=[^;]+; Secure; HttpOnly; SameSite=Lax$/);
  expect(JSON.stringify([...answer.headers]) + await answer.text()).not.toContain(ticket);
  // The computer gets today's shape, and nothing else of the browser's.
  expect(reached.map(({ method, search }) => [method, search])).toEqual([['GET', `?handoff-token=${ticket}`]]);
  for (const name of ['cookie', 'authorization', 'origin', 'referer', 'content-type']) expect(reached[0]!.headers.get(name)).toBeNull();
});

test('a ticket used twice, too old, forged, for another handle or for another member is refused, always with the same answer', async () => {
  const once = right();
  expect((await send(form(once))).headers.get('location')).toBe('/app/chat/');
  await refused(await send(form(once)));
  await refused(await send(form(signed('member-one', 'tester', { iat: Date.now() - 91_000 })))); // 60 seconds, and 30 for clocks that differ
  await refused(await send(form(`${right()}A`)));
  await refused(await send(form('wch2_e30.AAAA')));
  await refused(await send(form(signed('member-one', 'tester', { from: stranger }))));
  await refused(await send(form(signed('member-one', 'tester', { kid: 'nobody' }))));
  await refused(await send(form(signed('member-one', 'tester', { words: (body) => Buffer.from(`another purpose\n${body}`) }))));
  await refused(await send(form(signed('member-one', 'another'))));
  await refused(await send(form(signed('member-two', 'tester'))));
  // The older kind, signed with the shared secret, has no way in through this form.
  await refused(await send(form(tickets.issue('member-one', 'tester')!)));
});

test('neither the relay nor the computer writes a ticket down, taken or refused', async () => {
  const written: string[] = [], given = [right(), right(), signed('member-two', 'tester')];
  const keep = (...words: unknown[]) => { written.push(words.map((word) => typeof word === 'string' ? word : Bun.inspect(word, { depth: 8 })).join(' ')); };
  const spies = [spyOn(debug, 'log').mockImplementation(keep as never), ...(['log', 'info', 'warn', 'error'] as const).map((name) => spyOn(console, name).mockImplementation(keep))];
  try {
    debug.log('scene', 'the spy hears');
    expect((await send(form(given[0]!))).headers.get('location')).toBe('/app/chat/');
    await refused(await send(form(given[1]!), { origin: 'https://example.test' })); await refused(await send(form(given[2]!))); await refused(await send('', { path: `/app/chat/handoff?handoff-token=${given[1]!}` }));
  } finally { for (const spy of spies) spy.mockRestore(); }
  expect(written.join('\n')).toContain('the spy hears');
  for (const ticket of given) expect(written.join('\n')).not.toContain(ticket.slice(0, 40));
});

test('whatever is not the one form of the sign-in server never reaches the computer', async () => {
  reached.length = 0;
  const ticket = right(), body = form(ticket);
  for (const origin of ['', 'null', 'https://elanous.ai', 'https://tester.elanous.app', 'https://api.elanous.ai.example.test', 'http://api.elanous.ai', 'https://api.elanous.ai:444', `${FROM}/`]) await refused(await send(body, { origin }));
  for (const type of ['', 'application/json', 'text/plain', 'multipart/form-data; boundary=x']) await refused(await send(body, { 'content-type': type }));
  for (const wrong of ['', 'ticket=', `${body}&next=%2F`, `${body}&${body}`, `token=${ticket}`, `ticket=${ticket}%0Ax`, `${body}&pad=${'x'.repeat(5_000)}`, `ticket=wch2_${'x'.repeat(5_000)}.x`]) await refused(await send(wrong));
  // In the address in place of the body, alone or together with a right form.
  await refused(await send('', { path: `/app/chat/handoff?handoff-token=${ticket}` }));
  await refused(await send(body, { path: `/app/chat/handoff?ticket=${ticket}` }));
  await refused(await send(body, { path: '/app/chat/handoff?next=https://example.test' }));
  for (const method of ['GET', 'HEAD']) await refused(await fetch(`http://127.0.0.1:${relay.port}/app/chat/handoff?handoff-token=wch2_e30.AAAA`, { method, redirect: 'manual', headers: { host: 'tester.elanous.app' } }));
  expect(reached).toEqual([]);
  // None of it used the ticket up.
  expect((await send(body)).headers.get('location')).toBe('/app/chat/');
});

test('an old computer leads to «update», but only for a ticket that is really signed for this address', async () => {
  try {
    for (old of ['webchat-handoff-unknown', 'webchat-handoff-invalid-signature', 'webchat-handoff-unknown-key']) {
      const answer = await send(form(right()));
      expect([answer.status, answer.headers.get('location'), answer.headers.getSetCookie()]).toEqual([303, '/?update', []]);
      for (const ticket of [signed('member-one', 'tester', { from: stranger }), signed('member-one', 'tester', { iat: Date.now() - 91_000 }), signed('member-one', 'another'), 'wch2_e30.AAAA']) await refused(await send(form(ticket)));
    }
    for (old of ['webchat-handoff-spent', 'webchat-handoff-pin-mismatch', 'anything else']) await refused(await send(form(right())));
  } finally { old = undefined; }
});

test('a form that never ends gets its refusal and holds nothing', async () => {
  const said = await new Promise<string>((done, fail) => {
    let text = '';
    const line = connect(Number(relay.port), '127.0.0.1', () => line.write(`POST /app/chat/handoff HTTP/1.1\r\nHost: tester.elanous.app\r\nOrigin: ${FROM}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: 40\r\n\r\nticket=`));
    line.on('data', (data) => { text += data; if (text.includes('\r\n\r\n')) { line.destroy(); done(text); } });
    line.on('error', fail);
  });
  expect(said).toMatch(/^HTTP\/1\.1 303 /); expect(said.toLowerCase()).toContain('location: /\r\n');
}, 15_000);

test('an unknown name, a computer that is off and a refused ticket look the same; an app address and a reserved name are not this door', async () => {
  await refused(await send(form(right()), { handle: 'nobodyhere' }));
  expect((await send(form(right()), { handle: 'app--tester' })).headers.get('location')).toBeNull();
  const page = async (handle: string, search = '', language = 'ko') => {
    const answer = await fetch(`http://127.0.0.1:${relay.port}/${search}`, { headers: { host: `${handle}.elanous.app`, accept: 'text/html', 'accept-language': language } });
    return JSON.stringify(await seen(answer)).replaceAll(handle, 'NAME');
  };
  const on = await page('tester'), update = await page('tester', '?update');
  host.close(); await there(relay, computer, false);
  await refused(await send(form(right())));
  expect([await page('tester'), await page('nobodyhere')]).toEqual([on, on]);
  expect([await page('tester', '?update'), await page('nobodyhere', '?update')]).toEqual([update, update]);
  for (const words of ['내 컴퓨터를 켜거나', '업데이트가 있으면', '다시 해 보기', 'https://elanous.ai/members/#go']) expect(on).toContain(words);
  expect(update).toContain('엘라누스를 업데이트해 주세요'); expect(await page('tester', '', 'en')).toContain('Turn your computer on');
  await connectAgain();
});
