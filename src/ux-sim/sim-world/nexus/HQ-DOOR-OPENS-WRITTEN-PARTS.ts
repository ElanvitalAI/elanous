// HQ-DOOR-OPENS-WRITTEN-PARTS — behind the outside door stand, besides Design, the parts of a headquarters its owner opened: the written list and nothing
// more. Real: the door, its kept file, the list, the key between the two programs, the gate of the headquarters' service (checkAuth) and both ways over a real
// local connection. Made up: what the service answers, the relay, the member server's answer, the browser with its finger, and the clock of the door.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import limits from '../../../../graphs/policies/hq-door.yaml';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createHqDoor, type HqDoorPorts } from '../../../hq-door/door.js';
import { requestSum } from '../../../hq-door/forward.js';
import { endAllSessions, makeJoinCode, openDoor, setPart, shutDoor } from '../../../hq-door/kept.js';
import { serviceBehind } from '../../../hq-door/live.js';
import { cameFromOutside, outsideLimits, readOutsideKey } from '../../../hq-door/outside.js';
import { checkAuth } from '../../../nexus/api/meta-auth.js';
import { playedFinger } from './HQ-DOOR-OPENS-DESIGN-ONLY.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'HQ-DOOR-OPENS-WRITTEN-PARTS', HOST = 'hq.example.app', SIGN_IN = 'https://sign-in.example.com';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'From outside, the owner reaches the parts of headquarters that were opened, as written in one list, and nothing beside it',
  async run(ctx) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-outside-'))), dir = join(root, 'state'), pages = join(root, 'pages'), was = getElanousConfigDirOverride();
    const seen: { method: string; at: string; headers: Record<string, string>; outside: boolean }[] = [];
    let lineEnded = 0;
    // The headquarters' service: its real gate, and behind it a secret that must never come out.
    const service = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 30, async fetch(req) {
      const url = new URL(req.url);
      if (!checkAuth(req, { bearerToken: 'the-key-of-the-service' })) return Response.json({ error: 'unauthorized' }, { status: 401 });
      seen.push({ method: req.method, at: url.pathname + url.search, headers: Object.fromEntries(req.headers), outside: cameFromOutside(req) });
      if (url.pathname === '/v1/chat/events') return new Response(new ReadableStream({ start(to) { to.enqueue(new TextEncoder().encode('data: first\n\n')); }, cancel() { lineEnded++; } }), { headers: { 'content-type': 'text/event-stream' } });
      if (url.pathname === '/v1/rooms') return new Response(null, { status: 302, headers: { location: 'https://evil.example.net/' } });
      return Response.json({ at: url.pathname, body: await req.text() }, { headers: { 'set-cookie': 'inner=1', 'access-control-allow-origin': '*', 'x-inner': 'name of a folder' } });
    } });
    try {
      setElanousConfigDir(dir);
      mkdirSync(dir, { recursive: true }); mkdirSync(join(pages, 'chat'), { recursive: true }); mkdirSync(join(pages, 'settings'), { recursive: true });
      for (const page of ['chat', 'settings']) writeFileSync(join(pages, page, 'index.html'), `<html><head><title>t</title></head>the page ${page}</html>`);
      let now = Date.now();
      const at = `http://127.0.0.1:${service.port}`, never = () => { throw new Error('not asked here'); };
      const ports: HqDoorPorts = { dir, pages, now: () => now, signIn: { origin: SIGN_IN, page: `${SIGN_IN}/` }, operator: async () => 'yes', boards: never, docs: never, service: serviceBehind(dir, at) };
      const door = createHqDoor(ports);
      const ask = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => door(new Request(`http://${HOST}${path}`, { method: init.method ?? 'GET', headers: { 'x-elanous-visitor-hash': 'v', ...init.headers }, ...(init.body === undefined ? {} : { body: init.body }) }));
      const own = (cookie: string, more: Record<string, string> = {}) => ({ 'sec-fetch-site': 'same-origin', origin: `http://${HOST}`, 'content-type': 'application/json', cookie, ...more });
      const get = (path: string, cookie: string, more = {}) => ask(path, { headers: { 'sec-fetch-site': 'same-origin', cookie, ...more } });
      const send = (method: string, path: string, cookie: string, body: unknown, more = {}) => ask(path, { method, headers: own(cookie, more), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const said = async (answer: Response): Promise<Record<string, unknown>> => await answer.json() as Record<string, unknown>;
      const cookieOf = (answer: Response): string => answer.headers.get('set-cookie')?.split(';')[0] ?? '';

      openDoor(HOST, 'ws://127.0.0.1:1/host', root, dir);
      const mine = playedFinger(), signIn = async (): Promise<string> => cookieOf(await ask('/door/ticket', { method: 'POST', headers: { origin: SIGN_IN, 'content-type': 'application/x-www-form-urlencoded' }, body: `ticket=hqt_${'C'.repeat(43)}` }));
      const question = async (cookie: string, body: unknown = {}): Promise<string> => String((await said(await send('POST', '/door/ask', cookie, body))).question);
      const waiting = await signIn(), { code } = makeJoinCode(dir, now);
      const cookie = cookieOf(await send('POST', '/door/join', waiting, { code, name: 'iPhone', passkey: mine.make(await question(waiting, { join: code })) }));

      // Nothing but Design until its owner opens a part on the computer itself.
      assert.deepEqual((await said(await get('/door/open', cookie))).parts, ['design']);
      assert.equal((await get('/v1/sessions/store', cookie)).status, 404, 'a part nobody opened');
      assert.equal((await get('/app/chat/', cookie)).status, 404, 'its page neither');
      setPart('chat', true, dir);
      assert.deepEqual((await said(await get('/door/open', cookie))).parts, ['design', 'chat']);
      const shown = await (await get('/app/chat/', cookie)).text();
      assert.ok(shown.includes('the page chat') && shown.includes('<head><meta name="elanous-hq-door" content="1"><meta name="elanous-hq-outside" content="design,chat">') && shown.includes('/v1/sessions/store/*') && !shown.includes('/v1/usage'), 'the page is told what is open, and no more');
      assert.equal((await get('/app/settings/', cookie)).status, 404, 'another page of the app');
      assert.equal((await get('/app/chat/', waiting)).status, 303, 'the page waits for the finger');

      // What stands on the list goes through, with nothing of the browser and nothing of the service that is not meant to travel.
      const list = await get('/v1/sessions/store?limit=5', cookie, { 'x-forwarded-for': '203.0.113.7', authorization: 'Bearer something-else', 'x-door-yes': 'x' });
      assert.equal(list.status, 200); assert.equal((await said(list)).at, '/v1/sessions/store');
      for (const name of ['set-cookie', 'access-control-allow-origin', 'x-inner']) assert.equal(list.headers.get(name), null, name);
      const last = seen.at(-1)!;
      assert.equal(last.at, '/v1/sessions/store?limit=5'); assert.equal(last.outside, true, 'the service knows that it came from outside');
      for (const name of ['cookie', 'origin', 'sec-fetch-site', 'x-forwarded-for', 'x-door-yes', 'x-elanous-visitor-hash']) assert.equal(last.headers[name], undefined, name);
      assert.equal((await said(await send('POST', '/v1/prompt/stream', cookie, { text: 'hello' }))).body, '{"text":"hello"}');

      // Everything else: the plain answer, and the service is not even asked.
      let asked = seen.length;
      for (const path of ['/v1/config/secrets', '/v1/credentials/list', '/v1/vault/items', '/v1/tokens', '/v1/setup/state', '/v1/devices', '/v1/phone/claim', '/v1/members/home', '/v1/logs', '/v1/terminals', '/v1/hq/operator/session',
        '/v1/sessions/store/', '/v1/sessions/store/a/b', '/v1/sessions/store/..', '/v1/sessions/store/%2e%2e', '/v1/sessions/store/a%2f..%2f..%2ftokens', '/v1//tokens', '/v1/sessions/store?limit=1&folder=/etc', '/v1/sessions/store?limit=1&limit=2', '/v1/projects', '/v1/usage'])
        assert.equal((await get(path, cookie)).status, 404, path);
      for (const [method, path] of [['POST', '/v1/sessions/store'], ['DELETE', '/v1/attachments/a'], ['PUT', '/v1/sessions/store/a'], ['POST', '/v1/skills/exec'], ['POST', '/v1/agent-cli/prompt'], ['POST', '/v1/actions/run']] as const) assert.equal((await send(method, path, cookie, {})).status, 404, path);
      for (const more of [{ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.net' }, { 'sec-fetch-site': 'same-site', origin: 'https://shop.example.app' }]) assert.equal((await send('POST', '/v1/prompt/stream', cookie, { text: 'x' }, more)).status, 404, 'another site with his cookie');
      assert.equal((await get('/v1/sessions/store', waiting)).status, 401, 'signed in before, without the finger');
      assert.equal((await send('POST', '/v1/prompt/stream', cookie, { text: 'x'.repeat(outsideLimits.bodyBytes) })).status, 413);
      assert.equal(seen.length, asked, 'nothing of it reached the service');
      assert.equal((await get('/v1/rooms', cookie)).status, 502, 'the service cannot send him elsewhere');

      // Deleting asks the finger for exactly this, once.
      const gone = (path: string, yes = '') => send('DELETE', path, cookie, undefined, yes ? { 'x-door-yes': yes } : {});
      const sum = (path: string): string => requestSum('DELETE', new URL(`http://${HOST}${path}`), new Uint8Array());
      const yesFor = async (path: string, finger = mine): Promise<Record<string, unknown>> => said(await send('POST', '/door/yes', cookie, { passkey: finger.open(await question(cookie, { what: sum(path) })) }));
      asked = seen.length;
      assert.equal((await said(await gone('/v1/sessions/store/a'))).reason, 'ask-finger');
      assert.equal((await gone('/v1/sessions/store/b', String((await yesFor('/v1/sessions/store/a')).yes))).status, 403, 'a yes for one chat deletes no other');
      assert.equal((await yesFor('/v1/sessions/store/a', playedFinger())).reason, 'other-key', 'somebody else\'s finger');
      assert.equal((await said(await send('POST', '/door/yes', cookie, { passkey: mine.open(await question(cookie)) }))).reason, 'no-question', 'the finger that opens the door says yes to nothing');
      const late = String((await yesFor('/v1/sessions/store/a')).yes); now += outsideLimits.yesMs;
      assert.equal((await gone('/v1/sessions/store/a', late)).status, 403, 'a yes does not keep');
      assert.equal(seen.length, asked);
      const yes = String((await yesFor('/v1/sessions/store/a')).yes);
      assert.equal((await gone('/v1/sessions/store/a', yes)).status, 200); assert.equal(seen.at(-1)!.at, '/v1/sessions/store/a');
      assert.equal((await gone('/v1/sessions/store/a', yes)).status, 403, 'twice');

      // The key between the two programs opens the list and nothing else, also for somebody who took it.
      const key = readOutsideKey(dir)!, straight = (path: string, more: Record<string, string> = {}, method = 'GET') => fetch(`${at}${path}`, { method, headers: { authorization: `Bearer ${key}`, ...more } });
      assert.equal((await straight('/v1/sessions/store')).status, 200);
      for (const path of ['/v1/tokens', '/v1/config/secrets', '/v1/terminals', '/v1/projects', '/v1/sessions/store?folder=x']) assert.equal((await straight(path, { 'sec-fetch-site': 'same-origin', origin: at })).status, 401, path);
      assert.equal((await fetch(`${at}/v1/sessions/store`, { headers: { authorization: `Bearer elo_${'A'.repeat(43)}` } })).status, 401, 'a guessed key');
      if (process.platform !== 'win32') { const file = join(dir, 'relay', 'hq-outside-key'); chmodSync(file, 0o644); assert.equal((await straight('/v1/sessions/store')).status, 401, 'a key that others can read is none'); chmodSync(file, 0o600); }

      // A line of news is no sign of a person, and it ends with the session.
      const idle = now; now = idle + limits.idle_ms - 1;
      const news = await get('/v1/chat/events', cookie), reader = news.body!.getReader();
      assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: first\n\n');
      now = idle + limits.idle_ms;
      assert.equal((await said(await get('/v1/sessions/store', cookie))).reason, 'finger', 'listening alone keeps nothing open');
      endAllSessions(dir, now);
      assert.equal((await reader.read()).done, true, 'the line ends with the session');
      await Bun.sleep(50); assert.equal(lineEnded, 1, 'also at the service');

      // Shut: neither the door nor the key opens anything.
      shutDoor(dir, now);
      assert.equal((await get('/v1/sessions/store', cookie)).status, 404);
      assert.equal((await straight('/v1/sessions/store')).status, 401, 'the door is shut: its key is worth nothing');
      ctx.recorder.event('hq-outside.scene', { requests: seen.length });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); } finally {
      if (was === undefined) resetElanousConfigDir(); else setElanousConfigDir(was);
      void service.stop(true); rmSync(root, { recursive: true, force: true });
    }
  },
}];
