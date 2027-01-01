// HQ-LETS-A-DEVICE-IN — inside the private network a new computer of the owner's own shows a QR; his phone, over the outside door, shows the same number and
// asks for the finger; only then the computer is in, and it is not asked again. Over the relay the same computer needs the finger, whatever it claims. Real: the
// Tailnet gate over HTTP, the outside door, both kept files, a real P-256 signature. Made up: `tailscale whois`, the member server, the browsers, the relay.
import assert from 'node:assert/strict';
import { chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import limits from '../../../../graphs/policies/own-devices.yaml';
import { askToComeIn, isLetIn, letIn, listLetIn, whoAsks } from '../../../auth/let-in.js';
import { matchTempToken } from '../../../auth/temp-tokens.js';
import { createHqDoor } from '../../../hq-door/door.js';
import { makeJoinCode, openDoor, readKept, shutDoor } from '../../../hq-door/kept.js';
import { endOwnDeviceAndTokens, type HqOperatorPorts } from '../../../nexus/api/hq-operator-session.js';
import { HQ_OPERATOR_SESSION_PATH } from '../../../nexus/api/tailnet-auth-contract.js';
import { startTailnetAccess } from '../../../nexus/api/tailnet-auth.js';
import { playedFinger } from '../nexus/HQ-DOOR-OPENS-DESIGN-ONLY.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'HQ-LETS-A-DEVICE-IN', HQ = 'https://hq.example.ts.net:8443', LOGIN = 'owner@example.test', OUT = 'hq.example.app', NEAR = `${HQ}/app/hq/#go`, SIGN_IN = 'https://members.example.net';
const peer = (StableID: string, ComputedName: string, OS: string, more: object = {}, LoginName = LOGIN) => ({ Node: { StableID, ComputedName, Hostinfo: { OS }, ...more }, UserProfile: { LoginName } });
const LISTED = '100.64.0.1', NEW = '100.64.0.2', OTHER = '100.64.0.3', SERVER = '100.64.0.4', TAGGED = '100.64.0.5', SHARED = '100.64.0.6', GUEST = '100.64.0.7';
const PEERS: Record<string, object> = { [LISTED]: peer('nLaptop', 'laptop', 'macOS'), [NEW]: peer('nAir', 'office <b>air</b>', 'macOS'), [OTHER]: peer('nWin', 'win', 'windows'), [SERVER]: peer('nServer', 'server', 'linux'),
  [TAGGED]: peer('nSpot', 'spot', 'macOS', { Tags: ['tag:fleet'] }), [SHARED]: peer('nShared', 'shared', 'macOS', { Sharer: 7 }), [GUEST]: peer('nGuest', 'guest', 'macOS', {}, 'guest@example.test') };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A new computer of the owner\'s own comes into the headquarters by QR, number and finger once, and nobody else does',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'let-in'); let n = 0;
    const ports: HqOperatorPorts = { tokenDir: dir, whois: async (ip) => { if (!PEERS[ip]) throw new Error('no such peer'); return PEERS[ip]; }, fetch: async () => Response.json({ ok: true, company: 'acme', orgId: 'o' }) };
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') }), port = probe.port!; probe.stop(true);
    const gate = startTailnetAccess({ listen: { host: '127.0.0.1', port, passThrough: true }, operator: { member_server: 'https://api.example.test', company: 'acme', address: HQ, devices: ['nLaptop'], browsers: ['nLaptop'], own: ['nLaptop'] },
      routes: ['POST', 'DELETE'].map((method) => ({ method, path: HQ_OPERATOR_SESSION_PATH, logins: [LOGIN] })) }, async () => new Response('dispatched'), { fetch: async () => new Response('front') }, ports);
    /** A browser inside the private network. */
    const inside = async (from: string, body: object, cookie = '', more: Record<string, string> = {}) => {
      const answer = await fetch(`http://127.0.0.1:${port}${HQ_OPERATOR_SESSION_PATH}`, { method: 'POST', body: JSON.stringify(body),
        headers: { 'tailscale-user-login': from === GUEST ? 'guest@example.test' : LOGIN, 'x-forwarded-for': from, 'x-elanous-desktop': 'hq-page', origin: HQ, 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}), ...more } });
      const cookies = Object.fromEntries(answer.headers.getSetCookie().map((set) => set.split(';')[0]!.split(/=(.*)/su) as [string, string]));
      return { status: answer.status, cookies, ...await answer.json() as { token?: string; error?: string; link?: string; number?: string; waiting?: boolean; door?: string } };
    };
    const asking = (answer: { cookies: Record<string, string> }): string => `__Secure-hq_asking=${answer.cookies['__Secure-hq_asking']}`, device = (answer: { cookies: Record<string, string> }): string => `__Secure-hq_device=${answer.cookies['__Secure-hq_device']}`;
    const ticket = () => `hqt_${String(n++).padStart(43, '0')}`, good = (token?: string) => matchTempToken(token ?? '', { dir }) !== null;
    /** The outside door, as the relay brings it. */
    const never = () => { throw new Error('not asked here'); };
    const door = createHqDoor({ dir, pages: dir, near: NEAR, signIn: { origin: SIGN_IN, page: `${SIGN_IN}/` }, operator: async () => 'yes', boards: never, docs: never });
    const outside = async (path: string, cookie: string, body?: object, more: Record<string, string> = {}) => {
      const answer = await door(new Request(`http://${OUT}${path}`, { method: body ? 'POST' : 'GET', ...(body ? { body: JSON.stringify(body) } : {}), headers: { 'sec-fetch-site': 'same-origin', origin: `http://${OUT}`, 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...more } }));
      return { status: answer.status, cookie: answer.headers.get('set-cookie')?.split(';')[0] ?? '', ...await answer.clone().json().catch(() => ({})) as { ok?: boolean; reason?: string; question?: string; number?: string; name?: string; system?: string; step?: string } };
    };
    const account = async () => (await door(new Request(`http://${OUT}/door/ticket`, { method: 'POST', headers: { origin: SIGN_IN, 'content-type': 'application/x-www-form-urlencoded' }, body: `ticket=${ticket()}` }))).headers.get('set-cookie')!.split(';')[0]!;
    try {
      // While the outside door is shut nobody can answer, so nothing is shown.
      assert.equal((await inside(NEW, { ask: true })).error, 'no-door');
      openDoor(OUT, 'ws://127.0.0.1:1/host', dir, dir);
      const phone = playedFinger(`https://${OUT}`, OUT), signed = await account(), { code: join_ } = makeJoinCode(dir), made = phone.make(String((await outside('/door/ask', signed, { join: join_ })).question));
      const open = (await outside('/door/join', signed, { code: join_, name: 'iPhone', passkey: made })).cookie, by = readKept(dir).devices[0]!.short;

      // A device that is known: in with the account once, then with nothing at all.
      const laptop = await inside(LISTED, { ticket: ticket() }); assert.ok(good(laptop.token)); assert.equal(laptop.door, `https://${OUT}`, 'it hears where the outside address is');
      assert.ok(good((await inside(LISTED, {}, device(laptop))).token), 'a known device, no finger');

      // A new one: the account alone opens nothing and writes nothing.
      assert.equal((await inside(NEW, { ticket: ticket() })).error, 'device-not-approved'); assert.deepEqual(listLetIn({ dir }), []);
      const shown = await inside(NEW, { ask: true }), code = shown.link!.split('#let=')[1]!;
      assert.match(shown.link!, /^https:\/\/hq\.example\.app\/#let=hql_[\w-]{43}$/u); assert.match(shown.number!, /^\d{3}$/u); assert.equal(shown.token, undefined);
      const file = join(dir, 'own-devices-let-in.json'), text = readFileSync(file, 'utf8');
      assert.equal(text.includes(code) || text.includes(shown.cookies['__Secure-hq_asking']!), false, 'the file holds neither secret');
      assert.equal((await inside(NEW, { wait: true }, asking(shown))).waiting, true);

      // The phone: who asks and the same number, for him alone; then the finger.
      assert.equal((await outside('/door/new-device', '', { code })).reason, 'sign-in', 'a stranger with the QR learns nothing');
      const seen = await outside('/door/new-device', open, { code });
      assert.equal(seen.number, shown.number); assert.equal(seen.system, 'macOS'); assert.equal(/[<>]/u.test(seen.name!), false);
      const plain = String((await outside('/door/ask', open, {})).question);
      assert.equal((await outside('/door/let-in', open, { code, passkey: phone.open(plain) })).reason, 'no-question', 'a finger for coming in lets no computer in');
      const wrong = String((await outside('/door/ask', open, { letIn: code })).question);
      assert.equal((await outside('/door/finger', open, { passkey: phone.open(wrong) })).reason, 'no-question', 'nor the other way round');
      assert.equal((await outside('/door/ask', open, { letIn: `hql_${'A'.repeat(43)}` })).reason, 'device-code', 'a guessed code');
      const touched = String((await outside('/door/ask', open, { letIn: code })).question);
      assert.equal((await outside('/door/let-in', open, { code, passkey: phone.open(touched, 0x01) })).reason, 'no-finger'); assert.deepEqual(listLetIn({ dir }), [], 'nothing is written without the finger');
      const second = await inside(OTHER, { ask: true }), swapped = second.link!.split('#let=')[1]!, mine = String((await outside('/door/ask', open, { letIn: code })).question);
      assert.equal((await outside('/door/let-in', open, { code: swapped, passkey: phone.open(mine) })).reason, 'no-question', 'the finger said yes to another computer');
      const question = String((await outside('/door/ask', open, { letIn: code })).question), signature = phone.open(question);
      assert.equal((await outside('/door/let-in', open, { code, passkey: signature })).ok, true);
      assert.deepEqual(listLetIn({ dir }).map((row) => [row.device, row.by]), [['nAir', by]]);
      assert.equal((await outside('/door/new-device', open, { code })).reason, 'device-code', 'the code is over with its first use');
      assert.equal(letIn(code, by, { dir }), null);

      // Only the browser that showed the QR, on that very computer, is in now; it stays in, and only there.
      for (const [from, cookie, why] of [[NEW, '', 'another browser of it'], [OTHER, asking(shown), 'its secret elsewhere'], [OTHER, asking(second), 'the one nobody said yes to']] as const) assert.equal((await inside(from, { wait: true }, cookie)).token, undefined, why);
      const came = await inside(NEW, { wait: true }, asking(shown)); assert.ok(good(came.token)); assert.equal(came.door, `https://${OUT}`);
      assert.equal((await inside(NEW, { wait: true }, asking(shown))).error, 'asking-over', 'once');
      assert.ok(good((await inside(NEW, {}, device(came))).token), 'not asked again');
      assert.equal((await inside(OTHER, {}, device(came))).error, 'device-not-approved');

      // No server, no tagged, shared or foreign machine; no other page; no app.
      for (const from of [SERVER, TAGGED, SHARED, GUEST]) assert.notEqual((await inside(from, { ask: true })).status, 200, from);
      assert.equal((await inside(NEW, { ask: true }, '', { origin: 'https://evil.example.net', 'sec-fetch-site': 'cross-site' })).error, 'not-the-app');
      assert.equal((await inside(NEW, {}, device(came), { 'x-elanous-desktop': 'hq' })).error, 'not-the-app');

      // The same computer over the relay: the finger, whatever it says of itself.
      const claims = { 'x-forwarded-for': NEW, 'tailscale-user-login': LOGIN, 'x-elanous-desktop': 'hq-page', 'x-real-ip': NEW };
      assert.equal((await outside('/door/state', device(came), undefined, claims)).step, 'sign-in'); assert.equal((await outside(HQ_OPERATOR_SESSION_PATH, device(came), {}, claims)).status, 404);
      const half = await account(); assert.equal((await outside('/door/state', `${half}; ${device(came)}`, undefined, claims)).step, 'finger');

      // Time, and a lost computer.
      const late = askToComeIn({ device: 'nWin', name: 'win', system: 'windows' }, { dir }); assert.ok(whoAsks(late.code, { dir }));
      assert.equal(whoAsks(late.code, { dir, now: late.until }), null); assert.equal(letIn(late.code, by, { dir, now: late.until }), null); assert.equal(late.until - Date.now() <= limits.ask_ms, true);
      assert.equal(endOwnDeviceAndTokens('nAir', { dir }), true); assert.equal(good(came.token), false); assert.equal((await inside(NEW, {}, device(came))).error, 'device-not-approved', 'out at the next request');
      assert.ok(good((await inside(LISTED, {}, device(laptop))).token), 'the others stay');
      const again = await inside(NEW, { ask: true }), next = again.link!.split('#let=')[1]!; assert.ok(letIn(next, by, { dir })); assert.ok(isLetIn('nAir', { dir }));
      if (process.platform !== 'win32') { chmodSync(file, 0o644); assert.equal(isLetIn('nAir', { dir }), false, 'a file that others can read lets nobody in'); chmodSync(file, 0o600); }
      shutDoor(dir); assert.equal((await inside(OTHER, { ask: true })).error, 'no-door');
      ctx.recorder.event('ops.hq-lets-a-device-in', { letIn: 1, refused: 'everybody else' });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); } finally { gate.stop(true); }
  },
}];
