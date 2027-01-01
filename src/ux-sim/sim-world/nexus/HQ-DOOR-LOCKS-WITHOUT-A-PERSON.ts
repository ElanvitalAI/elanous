// HQ-DOOR-LOCKS-WITHOUT-A-PERSON — a page of the headquarters left open on somebody else's computer asks for its list and its news by itself. That is no
// person: after the pause the door locks it. Real: the door, its kept file, the list and the local connection. Made up: what the service answers, the
// member server's answer, the browser with its two fingers, and the clock of the door.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import limits from '../../../../graphs/policies/hq-door.yaml';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createHqDoor } from '../../../hq-door/door.js';
import { endAllSessions, makeJoinCode, openDoor, setPart } from '../../../hq-door/kept.js';
import { playedFinger } from './HQ-DOOR-OPENS-DESIGN-ONLY.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'HQ-DOOR-LOCKS-WITHOUT-A-PERSON', HOST = 'hq.example.app', SIGN_IN = 'https://sign-in.example.com';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A page left open outside locks after the pause although it goes on asking, and only the finger opens it again',
  async run(ctx) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-locks-'))), dir = join(root, 'state'), pages = join(root, 'pages'), was = getElanousConfigDirOverride();
    try {
      setElanousConfigDir(dir); mkdirSync(dir, { recursive: true });
      for (const page of ['chat', 'design/link']) { mkdirSync(join(pages, page), { recursive: true }); writeFileSync(join(pages, page, 'index.html'), `<html><head></head>the page ${page}</html>`); }
      const lines = new Map<string, ReadableStreamDefaultController<Uint8Array>>(), text = new TextEncoder();
      let now = Date.parse('2027-01-01T00:00:00.000Z');
      const plan = async () => Response.json({ ok: true, title: 'the plan of March' });
      const make = () => createHqDoor({ dir, pages, now: () => now, signIn: { origin: SIGN_IN, page: `${SIGN_IN}/` }, operator: async () => 'yes', boards: plan, docs: plan, service: async (req) => {
        const at = new URL(req.url).pathname; if (at !== '/v1/chat/events' && at !== '/v1/prompt/stream') return Response.json({ ok: true });
        return new Response(new ReadableStream({ start(to) { lines.set(at, to); req.signal.addEventListener('abort', () => to.error(new Error('cut'))); to.enqueue(text.encode('first')); } }));
      } });
      let door = make();
      const ask = (method: string, path: string, headers: Record<string, string>, body?: unknown) => door(new Request(`http://${HOST}${path}`, { method, headers: { 'x-elanous-visitor-hash': 'v', 'sec-fetch-site': 'same-origin', origin: `http://${HOST}`, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }));
      const get = (path: string, cookie: string) => ask('GET', path, { cookie }), post = (path: string, cookie: string, body: unknown = {}) => ask('POST', path, { cookie }, body);
      const said = async (answer: Response): Promise<Record<string, unknown>> => await answer.json() as Record<string, unknown>;
      const cookieOf = (answer: Response): string => answer.headers.get('set-cookie')?.split(';')[0] ?? '';
      const signIn = async (): Promise<string> => cookieOf(await ask('POST', '/door/ticket', { origin: SIGN_IN, 'sec-fetch-site': 'same-site', 'content-type': 'application/x-www-form-urlencoded' }, `ticket=hqt_${'C'.repeat(43)}`));
      const enroll = async (finger: ReturnType<typeof playedFinger>, name: string): Promise<string> => {
        const waiting = await signIn(), { code } = makeJoinCode(dir, now), { question } = await said(await post('/door/ask', waiting, { join: code }));
        return cookieOf(await post('/door/join', waiting, { code, name, passkey: finger.make(String(question)) }));
      };
      const press = async (cookie: string, finger: ReturnType<typeof playedFinger>): Promise<Response> => post('/door/finger', cookie, { passkey: finger.open(String((await said(await post('/door/ask', cookie))).question)) });

      openDoor(HOST, 'ws://127.0.0.1:1/host', root, dir); setPart('chat', true, dir);
      const mine = playedFinger(), other = playedFinger(), cookie = await enroll(mine, 'iPhone'); await enroll(other, 'iPad');
      assert.ok((await (await get('/app/chat/', cookie)).text()).includes('name="elanous-hq-door"')); assert.ok((await (await get('/app/design/link/', cookie)).text()).includes('name="elanous-hq-door"'), 'Design is emptied as well');

      const heard = async (answer: Response) => { const reader = answer.body!.getReader(); await reader.read(); return reader; };
      const next = (reader: ReadableStreamDefaultReader<Uint8Array>) => Promise.race([reader.read().then(({ done, value }) => done ? 'over' : new TextDecoder().decode(value)), Bun.sleep(limits.look_ms * 2).then(() => 'silent')]); // wait-reason: the door looks every look_ms of real time
      const answer = await heard(await post('/v1/prompt/stream', cookie, { text: 'x' })), news = await heard(await get('/v1/chat/events?sessionId=a', cookie));
      // The empty chair: a question every minute, until the pause is over.
      const began = now;
      for (; now < began + limits.idle_ms; now += 60_000) assert.equal((await get('/v1/sessions/store?limit=5', cookie)).status, 200);
      const late = await get('/v1/sessions/store?limit=5', cookie); assert.equal(late.status, 401, 'asking by itself keeps nothing open'); assert.equal((await said(late)).reason, 'finger');
      assert.equal((await said(await get('/door/state', cookie))).step, 'finger');
      assert.equal((await post('/door/here', cookie)).status, 401, 'a locked page is not woken by a press'); assert.equal((await get('/v1/sessions/store?limit=5', cookie)).status, 401);

      assert.equal(await next(news), 'over', 'nobody is there to be told news');
      lines.get('/v1/prompt/stream')!.enqueue(text.encode('goes on')); assert.equal(await next(answer), 'goes on', 'the answer that is being written runs on');

      // The same finger: the page may show again what stood on it.
      const again = await press(cookie, mine), open = cookieOf(again); assert.deepEqual(await said(again), { ok: true, to: '/app/chat/', same: true });
      assert.equal((await get('/v1/sessions/store?limit=5', open)).status, 200); assert.equal((await get('/v1/sessions/store?limit=5', cookie)).status, 401, 'the old secret opens nothing');
      await Bun.sleep(limits.look_ms * 1.5); // wait-reason: the door has looked once more
      lines.get('/v1/prompt/stream')!.enqueue(text.encode('to its end')); assert.equal(await next(answer), 'to its end', 'the finger does not cut it either');
      // A person who reads and presses now and then stays in, also when nothing is sent.
      for (let i = 0; i < 4; i++) { now += limits.idle_ms - 1; const here = await post('/door/here', open); assert.equal(here.status, 200); assert.equal((await said(here)).idle, limits.idle_ms); }
      now += limits.idle_ms - 1; assert.equal((await post('/v1/sessions/store/a/messages', open, { role: 'user', content: 'x' })).status, 200); now += limits.idle_ms - 1;
      assert.equal((await get('/v1/sessions/store?limit=5', open)).status, 200, 'sending something is a person');
      now += limits.idle_ms; const two = await press(open, other); assert.equal((await said(two)).same, false, 'another device gets nothing of what stood there'); assert.equal(await next(answer), 'over', 'nor the answer that was running');
      // Each page is left open with everything it asks by itself. Loaded again after the pause it shows nothing and wants the finger.
      let last = cookieOf(two);
      for (const [page, asks] of [['/app/design/link/', ['/v1/design/boards', '/v1/design/docs']], ['/app/design/link/?board=icon', ['/v1/design/boards/icon', '/v1/design/boards/icon?since=x', '/v1/design/docs']], ['/app/chat/', ['/v1/sessions/store?limit=5']]] as const) {
        last = cookieOf(await press(last, other)); const left = now;
        for (; now < left + limits.idle_ms; now += 60_000) for (const one of asks) assert.equal((await get(one, last)).status, 200, one);
        const again = await get(page, last); assert.equal(again.status, 303, `${page} loaded again wants the finger`); assert.equal((await again.text()).includes('March'), false);
        assert.equal((await said(await get('/door/state', last))).step, 'finger', page);
      }
      // The page locks first (its clock, its eyes): the door does the same for this one sign-in, also over a restart, and only the finger opens it.
      last = cookieOf(await press(last, other)); const beside = cookieOf(await press(await signIn(), mine));
      assert.equal((await ask('POST', '/door/lock', { cookie: last, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.net' }, {})).status, 404, 'no other page can lock it');
      assert.equal((await get('/v1/design/boards', last)).status, 200); assert.equal((await post('/door/lock', last)).status, 200);
      assert.equal((await get('/app/chat/', last)).status, 303); assert.equal((await post('/door/here', last)).status, 401); assert.equal((await get('/app/chat/', beside)).status, 200, 'the other device stays in');
      door = make(); assert.equal((await said(await get('/door/state', last))).step, 'finger', 'a restart does not open it'); assert.equal((await said(await get('/door/state', beside))).step, 'open');
      assert.equal((await post('/door/lock', await signIn())).status, 200, 'nothing to lock'); last = cookieOf(await press(last, other)); assert.equal((await get('/app/chat/', last)).status, 200);
      // Locked right after the sign-in, when the pause would reach back before it: after a restart only this one is locked, nobody else is signed out.
      const young = cookieOf(await press(await signIn(), other)), friend = cookieOf(await press(await signIn(), mine));
      assert.equal((await post('/door/lock', young)).status, 200); door = make();
      assert.equal((await said(await get('/door/state', young))).step, 'finger'); assert.equal((await said(await get('/door/state', friend))).step, 'open', 'one locked device signs nobody else out'); assert.equal((await said(await get('/door/state', last))).step, 'open');
      // A part that is shut ends every session. A new sign-in is a new beginning, also with the same finger.
      now += 1000; setPart('chat', false, dir, now); assert.equal((await said(await post('/door/finger', last, {}))).reason, 'sign-in');
      now += 1000; const three = await press(await signIn(), other); assert.deepEqual(await said(three), { ok: true, to: '/app/design/link/', same: false });
      // Ended at the headquarters: not even the finger, the sign-in is asked.
      now += 1000; endAllSessions(dir, now); assert.equal((await said(await get('/door/state', cookieOf(three)))).step, 'sign-in'); assert.equal((await post('/door/here', cookieOf(three))).status, 401);
      ctx.recorder.event('hq-door.locks-without-a-person', { idleMs: limits.idle_ms });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id);
    } finally { if (was) setElanousConfigDir(was); else resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
  },
}];
