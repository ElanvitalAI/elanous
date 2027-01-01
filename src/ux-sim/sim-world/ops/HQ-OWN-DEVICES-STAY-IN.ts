// HQ-OWN-DEVICES-STAY-IN — inside the private network a listed device of the owner's own is told from others once and is then not asked again; a server under
// the same login, another device with the stolen secret, and anything that is not on the list still need the company account. Real: the Tailnet gate over
// HTTP, the door, the kept devices and tokens. Made up: `tailscale whois`, the member server and the browser.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import limits from '../../../../graphs/policies/own-devices.yaml';
import { listOwnDevices, matchOwnDevice } from '../../../auth/own-devices.js';
import { listTempTokens, matchTempToken } from '../../../auth/temp-tokens.js';
import { endOwnDeviceAndTokens, type HqOperatorPorts } from '../../../nexus/api/hq-operator-session.js';
import { HQ_OPERATOR_SESSION_PATH } from '../../../nexus/api/tailnet-auth-contract.js';
import { startTailnetAccess } from '../../../nexus/api/tailnet-auth.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'HQ-OWN-DEVICES-STAY-IN', HQ = 'https://hq.example.ts.net:8443', LOGIN = 'owner@example.test';
const peer = (StableID: string, ComputedName: string, OS?: string) => ({ Node: { StableID, ComputedName, ...(OS ? { Hostinfo: { OS } } : {}) }, UserProfile: { LoginName: LOGIN } });
/** All of them carry the owner's login. */
const PEERS: Record<string, object> = { '100.64.0.1': peer('nLaptop', 'laptop', 'macOS'), '100.64.0.2': peer('nTablet', 'tablet', 'iOS'), '100.64.0.3': peer('nServer', 'tablet', 'linux'), '100.64.0.4': peer('nWorkMac', 'office-mac', 'macOS') };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'The owner\'s own devices stay in the headquarters; a server or another machine under the same login does not',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'own-devices'); let questions = 0, n = 0;
    const ports: HqOperatorPorts = { tokenDir: dir, whois: async (ip) => { if (!PEERS[ip]) throw new Error('no such peer'); return PEERS[ip]; },
      fetch: async () => { questions++; return Response.json({ ok: true, company: 'acme', orgId: 'o' }); } };
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') }), port = probe.port!; probe.stop(true);
    const all = ['nLaptop', 'nTablet', 'nServer', 'nWorkMac'];
    const gate = startTailnetAccess({ listen: { host: '127.0.0.1', port, passThrough: true },
      // A server that somebody wrote on the list is still no device of the owner's own; the office machine runs other programs and is not on it.
      operator: { member_server: 'https://api.example.test', company: 'acme', address: HQ, devices: all, browsers: all, own: ['nLaptop', 'nTablet', 'nServer'] },
      routes: ['POST', 'DELETE'].map((method) => ({ method, path: HQ_OPERATOR_SESSION_PATH, logins: [LOGIN] })) }, async () => new Response('dispatched'), { fetch: async () => new Response('front') }, ports);
    const ask = async (from: string, body: object, more: Record<string, string> = {}, method = 'POST') => {
      const answer = await fetch(`http://127.0.0.1:${port}${HQ_OPERATOR_SESSION_PATH}`, { method, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
        headers: { 'tailscale-user-login': LOGIN, 'x-forwarded-for': from, 'x-elanous-desktop': 'hq-page', origin: HQ, 'sec-fetch-site': 'same-origin', ...more } });
      const set = answer.headers.get('set-cookie') ?? '';
      return { status: answer.status, set, cookie: set.split(';')[0]!, ...await answer.json() as { token?: string; error?: string; own?: boolean } };
    };
    const ticket = () => ({ ticket: `hqt_${String(n++).padStart(24, '0')}` }), good = (token?: string) => matchTempToken(token ?? '', { dir }) !== null;
    try {
      // Once with the company account, then never again on this device.
      assert.equal((await ask('100.64.0.2', {})).error, 'no-ticket', 'a listed device that never came in');
      const first = await ask('100.64.0.2', ticket());
      assert.equal(first.own, true); assert.match(first.set, /^__Secure-hq_device=[\w-]{43}; Path=\/hq\/operator\/session; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/u);
      const before = questions, back = await ask('100.64.0.2', {}, { cookie: first.cookie });
      assert.ok(good(back.token)); assert.equal(questions, before, 'nobody was asked'); assert.equal(back.cookie, first.cookie);
      assert.ok(!readFileSync(join(dir, 'own-devices.json'), 'utf8').includes(first.cookie.split('=')[1]!));

      // The same login is not enough, and neither is the secret alone.
      for (const [from, why] of [['100.64.0.1', 'the secret on another device of the list'], ['100.64.0.3', 'a server that somebody wrote on the list'], ['100.64.0.4', 'a machine on which other programs run']] as const)
        assert.equal((await ask(from, {}, { cookie: first.cookie })).error, 'no-ticket', why);
      for (const from of ['100.64.0.3', '100.64.0.4']) { const came = await ask(from, ticket()); assert.ok(good(came.token)); assert.equal(came.own, undefined); assert.equal(came.set, '', 'as before: twelve hours, then the account'); }
      assert.equal((await ask('100.64.0.2', {}, { cookie: first.cookie, origin: 'https://other.example.ts.net', 'sec-fetch-site': 'same-site' })).error, 'not-the-app', 'another page with his cookie');
      assert.equal((await ask('100.64.0.9', {}, { cookie: first.cookie })).error, 'device-not-approved');
      assert.equal((await ask('100.64.0.2, 100.64.0.2', {}, { cookie: first.cookie })).error, 'device-not-approved');
      assert.equal((await ask('100.64.0.2', {}, { cookie: `__Secure-hq_device=${'A'.repeat(43)}` })).error, 'no-ticket', 'a guessed secret');

      // The app has the company account itself: it is told that its time does not end.
      const app = { 'x-elanous-desktop': 'hq' }, inApp = await fetch(`http://127.0.0.1:${port}${HQ_OPERATOR_SESSION_PATH}`, { method: 'POST', body: JSON.stringify(ticket()), headers: { 'tailscale-user-login': LOGIN, 'x-forwarded-for': '100.64.0.1', ...app } });
      assert.equal((await inApp.json() as { own?: boolean }).own, true); assert.equal(inApp.headers.get('set-cookie'), null);

      // Ended alone: what it holds and its tokens. Thirty days away: over by itself. Leaving: over too.
      const row = listOwnDevices({ dir })[0]!;
      assert.equal(endOwnDeviceAndTokens(row.id, { dir }), true);
      assert.equal(good(first.token) || good(back.token), false); assert.ok(listTempTokens({ dir }).length > 0, 'the others stay');
      assert.equal((await ask('100.64.0.2', {}, { cookie: first.cookie })).error, 'no-ticket');
      const again = await ask('100.64.0.2', ticket()), secret = again.cookie.split('=')[1]!;
      assert.equal(matchOwnDevice(secret, 'nTablet', { dir, now: Date.now() + limits.unused_ms + 1 }), null);
      const left = await ask('100.64.0.2', {}, { cookie: again.cookie, authorization: `Bearer ${again.token}` }, 'DELETE');
      assert.equal(left.status, 200); assert.match(left.set, /Max-Age=0/u);
      assert.equal((await ask('100.64.0.2', {}, { cookie: again.cookie })).error, 'no-ticket');
      for (let i = 0; i <= limits.most_per_device; i++) await ask('100.64.0.2', ticket());
      assert.equal(listOwnDevices({ dir }).length, limits.most_per_device);
      writeFileSync(join(dir, 'own-devices.json'), 'broken'); assert.equal((await ask('100.64.0.2', {}, { cookie: again.cookie })).error, 'no-ticket', 'a broken file lets nobody in');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); } finally { gate.stop(true); }
  },
}];
