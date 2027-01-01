// HQ-DOOR-OPENS-DESIGN-ONLY — the outside address of a headquarters: its owner comes in with the company account AND a finger and draws; every attack on
// that address gets nothing. Real: the door, its kept file, the reading of a passkey (a real P-256 key signs as a browser does), the boards and documents
// of a folder on the disk. Made up: the relay (it hands on a request as the real one does), the member server's answer, the browser and the clock.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import limits from '../../../../graphs/policies/hq-door.yaml';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { createHqDoor, HQ_DOOR_COOKIE, type HqDoorPorts } from '../../../hq-door/door.js';
import { endAllSessions, endDevice, HQ_DOOR_FILE, makeJoinCode, openDoor, readKept, shutDoor } from '../../../hq-door/kept.js';
import { DOOR_PAGE, DOOR_SCRIPT } from '../../../hq-door/page.js';
import { HQ_DOOR_SESSIONS_FILE } from '../../../hq-door/sessions.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'HQ-DOOR-OPENS-DESIGN-ONLY', HOST = 'hq.example.app', SIGN_IN = 'https://sign-in.example.com';
const sha = (data: string | Uint8Array): Buffer => createHash('sha256').update(data).digest();
const b64 = (data: string | Uint8Array): string => Buffer.from(data).toString('base64url');

/** A device with a finger, as its browser speaks. `page`: the site the person looks at while the finger is asked. */
export function playedFinger(page = `https://${HOST}`, about = HOST) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), key = publicKey.export({ format: 'jwk' }), credential = randomBytes(16);
  const client = (type: string, question: string): string => JSON.stringify({ type, challenge: question, origin: page, crossOrigin: false });
  const head = (flags: number): Buffer => Buffer.concat([sha(about), Buffer.from([flags]), Buffer.alloc(4)]);
  const FINGER = 0x05, KEY = 0x40;
  return {
    id: b64(credential),
    make: (question: string, flags = FINGER) => ({ client: b64(client('webauthn.create', question)), data: b64(Buffer.concat([head(flags | KEY), Buffer.alloc(16), Buffer.from([0, credential.length]), credential,
      Buffer.from('a5010203262001215820', 'hex'), Buffer.from(key.x!, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(key.y!, 'base64url')])) }),
    open: (question: string, flags = FINGER, by: KeyObject = privateKey) => {
      const said = client('webauthn.get', question), data = head(flags);
      return { id: b64(credential), client: b64(said), data: b64(data), signature: b64(sign('sha256', Buffer.concat([data, sha(said)]), by)) };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'From outside, headquarters opens Design to its owner with account and finger, and nothing else to anybody',
  async run(ctx) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-door-'))), dir = join(root, 'state'), folder = join(root, 'project'), pages = join(root, 'pages');
    try {
      mkdirSync(join(folder, 'docs'), { recursive: true }); writeFileSync(join(folder, 'docs', 'plan.md'), '# The plan'); writeFileSync(join(folder, 'secret.md'), '# Not of Design');
      mkdirSync(join(pages, 'design', 'link'), { recursive: true }); writeFileSync(join(pages, 'design', 'link', 'index.html'), 'the drawing page');
      mkdirSync(join(pages, '_next', 'static'), { recursive: true }); writeFileSync(join(pages, 'index.html'), 'the whole app'); writeFileSync(join(pages, '404.html'), 'no page');
      const store = createDesignStore({ projectRoot: folder });
      store.saveBoard(createDesignBoard({ id: 'icon', projectId: 'p', title: 'icon', updatedAt: '2027-01-01T00:00:00.000Z' }));
      let now = Date.parse('2027-01-01T00:00:00.000Z'), asked = 0;
      const only = (at: string) => ({ resolveRepository: () => ({ repoRoot: at, repoSource: 'project' as const }) });
      // Tickets work once. `C`: of the company. `O`: somebody else's account.
      const used = new Set<string>(), ticketOf = (who: 'C' | 'O'): string => `hqt_${who}${randomBytes(32).toString('base64url').slice(1)}`;
      const ports: HqDoorPorts = { dir, pages, now: () => now, signIn: { origin: SIGN_IN, page: `${SIGN_IN}/members/#hq-door` },
        operator: async (ticket) => { asked++; if (used.has(ticket)) return 'no'; used.add(ticket); return ticket.startsWith('hqt_C') ? 'yes' : 'no'; },
        boards: (req, path, at) => handleDesignBoards(req, path, { ...only(at), embeds: 'open' }), docs: (req, at) => handleDesignDocs(req, { ...only(at), projectFolder: () => null }) };
      const NEAR = 'https://hq.private.example.net/app/hq/#go';
      let door = createHqDoor({ ...ports, near: NEAR });
      const restart = (): void => { door = createHqDoor({ ...ports, near: NEAR }); };
      /** The relay: the outer address becomes its inner form, also in the Origin when that was exactly right. */
      const relay = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string; host?: string } = {}) => {
        const headers = new Headers(init.headers); headers.set('x-elanous-visitor-hash', 'visitor');
        if (headers.get('origin') === `https://${init.host ?? HOST}`) headers.set('origin', `http://${init.host ?? HOST}`);
        return door(new Request(`http://${init.host ?? HOST}${path}`, { method: init.method ?? 'GET', headers, ...(init.body === undefined ? {} : { body: init.body }) }));
      };
      const cookieOf = (answer: Response): string => answer.headers.get('set-cookie')?.split(';')[0] ?? '';
      const page = (cookie: string, more: Record<string, string> = {}) => ({ 'sec-fetch-site': 'same-origin', origin: `https://${HOST}`, 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...more });
      const post = (path: string, cookie: string, body: unknown, more = {}) => relay(path, { method: 'POST', headers: page(cookie, more), body: JSON.stringify(body) });
      const get = (path: string, cookie = '', more = {}) => relay(path, { headers: { 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}), ...more } });
      const bring = (ticket: string, origin = SIGN_IN) => relay('/door/ticket', { method: 'POST', headers: { origin, 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded' }, body: `ticket=${ticket}` });
      const said = async (answer: Response): Promise<Record<string, unknown>> => await answer.json() as Record<string, unknown>;
      const question = async (cookie: string, body: unknown = {}): Promise<string> => String((await said(await post('/door/ask', cookie, body))).question);

      // Before the owner opens it, and at every other name, there is no door.
      assert.equal((await relay('/')).status, 404, 'a door nobody opened');
      openDoor(HOST, 'ws://127.0.0.1:1/host', folder, dir);
      assert.equal((await relay('/')).status, 200);
      for (const host of ['hq2.example.app', 'example.app', 'admin.example.app', 'x.hq.example.app']) assert.equal((await relay('/', { host })).status, 404, `a guessed name: ${host}`);

      // The owner: account, then the new device with its one-time code and the finger.
      const { code } = makeJoinCode(dir, now), mine = playedFinger();
      const signedIn = await bring(ticketOf('C')), first = cookieOf(signedIn);
      assert.equal(signedIn.status, 303); assert.equal(signedIn.headers.get('location'), '/');
      assert.match(signedIn.headers.get('set-cookie')!, /^__Host-hq_door=[\w-]{43}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Strict$/u);
      assert.equal((await said(await get('/door/state', first))).step, 'no-device', 'signed in, and no device has a finger here yet: the page asks for the link');
      assert.equal((await said(await get('/door/state', first))).left, limits.join_ms, 'while a link for a new device is open, the sign-in waits as long as the link');
      assert.equal((await post('/door/failed', first, { name: 'NotAllowedError', join: true, kind: 'app-with-safari-name', focus: true, finger: 'x', ms: 17 })).status, 200, 'the phone said no: the door hears its word');
      assert.equal((await post('/door/failed', '', { name: 'NotAllowedError' })).status, 401, 'a stranger writes no line');
      assert.equal((await said(await get('/door/state'))).step, 'sign-in', 'a stranger is not told whether there are devices');
      assert.equal((await get('/v1/design/boards', first)).status, 401, 'the right account without the finger');
      assert.equal((await relay('/app/design/link/', { headers: { cookie: first } })).status, 303, 'the page too waits for the finger');
      assert.equal((await said(await post('/door/finger', first, { passkey: mine.open(await question(first)) }))).reason, 'other-key', 'a finger of a device that was never let in');
      assert.equal((await said(await post('/door/ask', first, { join: `hqj_${'A'.repeat(43)}` }))).reason, 'code', 'a guessed code');
      const joined = await post('/door/join', first, { code, name: 'iPhone', passkey: mine.make(await question(first, { join: code })) }), cookie = cookieOf(joined);
      assert.equal((await said(joined)).ok, true); assert.notEqual(cookie, first);
      assert.equal((await get('/v1/design/boards', first)).status, 401, 'the secret from before the finger opens nothing');
      assert.equal((await said(await post('/door/ask', cookie, { join: code }))).reason, 'code', 'the code works once');
      assert.equal(readFileSync(join(dir, HQ_DOOR_FILE), 'utf8').includes(code), false);

      // Design, all of it that stands here.
      assert.equal(await (await relay('/app/design/link/', { headers: { cookie } })).text(), 'the drawing page');
      const draw = (with_: string, more = {}) => post('/v1/design/boards/icon', with_, { action: 'canvas-ops', ops: [{ op: 'add-frame', id: `f${randomBytes(3).toString('hex')}`, title: 'from outside' }] }, more);
      assert.equal((await draw(cookie)).status, 200);
      const drawn = store.loadBoard('icon')!.frames.length;
      assert.equal(drawn, 1);
      assert.equal((await said(await get('/v1/design/docs?path=docs/plan.md', cookie))).text, '# The plan');
      assert.equal((await (await get('/v1/design/boards', cookie)).text()).includes(root), false, 'where the folder lies stays here');

      // Documents are changed here too: written, made, sought and taken back, all of it under docs/ only.
      const DOCS = '/v1/design/docs', plan = `${DOCS}?path=${encodeURIComponent('docs/plan.md')}`;
      const put = (path: string, with_: string, body: unknown, more = {}) => relay(path, { method: 'PUT', headers: page(with_, more), body: JSON.stringify(body) });
      const listed = await said(await get(DOCS, cookie)); assert.equal(listed.edit, true); assert.equal(JSON.stringify(listed).includes(root), false);
      const first_ = String((await said(await get(plan, cookie))).version);
      const wrote = await said(await put(plan, cookie, { text: '# The plan, from outside', version: first_ })); assert.equal(wrote.ok, true, JSON.stringify(wrote));
      assert.equal(readFileSync(join(folder, 'docs/plan.md'), 'utf8'), '# The plan, from outside');
      assert.equal((await said(await put(plan, cookie, { text: 'over it', version: first_ }))).reason, 'changed', 'nobody writes over a newer text');
      const older = (await said(await get(`${plan}&action=history`, cookie))).versions as readonly { id?: string; version?: string }[];
      assert.equal(older.length, 1, JSON.stringify(older));
      assert.equal((await said(await post(`${DOCS}?action=new`, cookie, { kind: 'drawing', name: 'from outside', language: 'en' }))).path, 'docs/from outside.excalidraw');
      assert.equal((await said(await get(`${DOCS}?action=search&words=plan`, cookie))).ok, true);
      assert.equal((await said(await post(`${DOCS}?action=versions`, cookie, { paths: ['docs/plan.md'] }))).ok, true);
      for (const path of ['secret.md', 'docs/../secret.md', 'docs//../../secret.md', '/etc/hosts', 'docs\\..\\secret.md', 'docs/./plan.md']) {
        const answer = await put(`${DOCS}?path=${encodeURIComponent(path)}`, cookie, { text: 'x', version: null }); assert.equal(answer.status, 403, path);
      }
      assert.equal((await post(`${DOCS}?action=versions`, cookie, { paths: ['secret.md'] })).status, 403, 'not even whether another file changed');
      for (const action of ['export', 'map', 'anything']) assert.equal((await post(`${DOCS}?action=${action}`, cookie, {})).status, 403, action);
      assert.equal((await put(`${plan}&raw=1`, cookie, { text: 'x', version: null })).status, 403);
      assert.equal((await put(plan, '', { text: 'x', version: first_ })).status, 401, 'a stranger writes nothing');
      assert.equal((await put(plan, cookie, { text: 'x', version: first_ }, { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.net' })).status, 404, 'another site writes nothing with his cookie');
      assert.equal(readFileSync(join(folder, 'docs/plan.md'), 'utf8'), '# The plan, from outside');

      // Nothing else, also for the owner: the same plain answer as for an address that does not exist.
      const plain = await (await get('/nothing-here', cookie)).text();
      for (const path of ['/v1/terminals', '/v1/chat', '/v1/chat/events', '/v1/prompt/stream', '/v1/files', '/v1/config', '/v1/tokens', '/v1/hq/operator/session', '/v1/design/direction', '/v1/design/boardsx',
        '/app/', '/app/chat/', '/app/settings/', '/app/design/', '/app/design/link/../../index.html', '/app/design/link/%2e%2e/%2e%2e/index.html', '/design-link/x', '/door/other', '/ws', '/health']) {
        const answer = await get(path, cookie);
        assert.equal(answer.status, 404, path); assert.equal(await answer.text(), plain, path);
      }
      for (const path of ['docs/../secret.md', 'secret.md', '/etc/hosts']) { const answer = await get(`/v1/design/docs?path=${encodeURIComponent(path)}`, cookie); assert.ok([400, 403].includes(answer.status), path); assert.ok(!(await answer.text()).includes('Not of Design')); }
      assert.equal((await post('/v1/design/boards/icon/apply-to-code', cookie, { action: 'apply' })).status, 403);
      assert.equal((await get('/v1/design/boards/icon?project=other', cookie)).status, 403);

      // The inner address is for him alone, and no header makes anybody here a device of his.
      const claims = { 'tailscale-user-login': 'owner@example.com', 'x-forwarded-for': '100.64.0.1', 'x-real-ip': '100.64.0.1', 'x-elanous-desktop': 'hq-page' };
      assert.equal(JSON.stringify(await said(await get('/door/state', '', claims))).includes('private'), false, 'a stranger hears no inner address');
      assert.equal(DOOR_PAGE.includes('ts.net') || DOOR_SCRIPT.includes('ts.net'), false);
      assert.equal((await said(await get('/door/state', cookie))).near, NEAR);
      assert.equal((await get('/v1/design/boards', '', claims)).status, 401, 'over the relay nobody is a device of the private network');
      assert.equal((await post('/hq/operator/session', '', {}, claims)).status, 404);

      // The attacks.
      const wrong = await bring(ticketOf('O'));
      assert.equal(wrong.headers.get('location'), '/?no=account'); assert.equal(cookieOf(wrong), '', 'the wrong account gets no session');
      const once = ticketOf('C'); await bring(once);
      assert.equal(cookieOf(await bring(once)), '', 'a ticket works once');
      const before = asked;
      for (const origin of [`https://${HOST}`, 'https://evil.example.net', `${SIGN_IN}.example.net`, 'null']) assert.equal((await bring(ticketOf('C'), origin)).status, 404, `a ticket from ${origin}`);
      assert.equal(asked, before, 'no other page makes us ask the member server');
      // His cookie rides along, but another site's page asks: also one beside this one under the same domain.
      for (const more of [{ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.net' }, { 'sec-fetch-site': 'same-site', origin: 'https://shop.example.app' }, { 'sec-fetch-site': 'none' }, { origin: 'https://shop.example.app' }]) {
        assert.equal((await draw(cookie, more)).status, 404, JSON.stringify(more));
        assert.equal((await get('/v1/design/boards', cookie, more)).status, 404, JSON.stringify(more));
      }
      assert.equal((await relay('/v1/design/boards', { headers: { cookie } })).status, 404, 'a program that says nothing of its page');
      assert.equal(store.loadBoard('icon')!.frames.length, drawn);
      assert.equal((await get('/v1/design/boards', `${HQ_DOOR_COOKIE}=${'A'.repeat(43)}`)).status, 401, 'a guessed cookie');
      const other = cookieOf(await bring(ticketOf('C'))), refused = async (passkey: unknown): Promise<unknown> => (await said(await post('/door/finger', other, { passkey }))).reason;
      const old = await question(other); now += limits.finger_ms;
      const again = cookieOf(await bring(ticketOf('C'))), late = async (passkey: unknown): Promise<unknown> => (await said(await post('/door/finger', again, { passkey }))).reason;
      assert.equal(await refused(mine.open(old)), 'sign-in', 'a sign-in without a finger is over after two minutes');
      const kept = await question(again), signed = mine.open(kept);
      assert.equal(await late(mine.open(old)), 'other-question', 'an old finger');
      assert.equal(await late(signed), 'no-question', 'the question went with the wrong answer');
      assert.equal(await late(mine.open(await question(again), 0x01)), 'no-finger', 'touched, but no finger or face was checked');
      assert.equal(await late(mine.open(await question(again), 0x05, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey)), 'signature', 'another key under his name');
      const liar = playedFinger('https://hq-example.app.evil.example.net'), beside = playedFinger('https://shop.example.app', 'example.app');
      assert.equal(await late(liar.open(await question(again))), 'other-address', 'a copied page elsewhere');
      assert.equal(await late(beside.open(await question(again))), 'other-address', 'a passkey for the whole domain');
      const q = await question(again); assert.equal((await said(await post('/door/finger', again, { passkey: mine.open(q) }))).ok, true, 'the real finger still opens');
      assert.equal(await late(mine.open(q)), 'sign-in', 'the same finger twice');

      // Time, a lost device, the end.
      const at = now; now = at + limits.idle_ms;
      assert.equal((await said(await get('/v1/design/boards', cookie))).reason, 'finger', 'left alone: the finger again');
      const back = await post('/door/finger', cookie, { passkey: mine.open(await question(cookie)) }), awake = cookieOf(back);
      assert.equal((await get('/v1/design/boards', awake)).status, 200);
      now += limits.idle_ms - 1; assert.equal((await get('/v1/design/boards/icon?since=x', awake)).status, 200); assert.equal((await post(`${DOCS}?action=versions`, awake, { paths: [] })).status, 200); now += 1;
      assert.equal((await get('/v1/design/boards', awake)).status, 401, 'a page that only looks by itself does not keep the door open');
      now = Date.parse('2027-01-01T00:00:00.000Z') + limits.session_ms;
      assert.equal((await said(await get('/v1/design/boards', awake))).reason, 'sign-in', 'after half a day account and finger again');
      const enter = async (): Promise<string> => { const c = cookieOf(await bring(ticketOf('C'))); return cookieOf(await post('/door/finger', c, { passkey: mine.open(await question(c)) })); };
      let open = await enter(); assert.equal((await get('/v1/design/boards', open)).status, 200);
      // The door is started again, as after every install: who came in with his finger is still in, with the same limits.
      const half = cookieOf(await bring(ticketOf('C'))), sheet = join(dir, HQ_DOOR_SESSIONS_FILE), written = readFileSync(sheet, 'utf8'), secret = open.split('=')[1]!;
      assert.equal(written.includes(secret), false, 'the file holds no secret that opens'); if (process.platform !== 'win32') assert.equal(statSync(sheet).mode & 0o777, 0o600);
      restart(); assert.equal((await get('/v1/design/boards', open)).status, 200, 'still in after a restart');
      assert.equal((await said(await get('/v1/design/boards', half))).reason, 'sign-in', 'a sign-in without a finger is not kept');
      const inFile = (JSON.parse(written) as { sessions: { at: string }[] }).sessions[0]!.at.slice(0, 43);
      assert.equal((await get('/v1/design/boards', `${HQ_DOOR_COOKIE}=${inFile}`)).status, 401, 'what stands in the file opens nothing');
      const last = now; now = last + limits.idle_ms; restart(); assert.equal((await said(await get('/v1/design/boards', open))).reason, 'finger', 'left alone over a restart: the finger again');
      now = last + limits.session_ms; restart(); assert.equal((await said(await get('/v1/design/boards', open))).reason, 'sign-in', 'half a day is half a day');
      for (const spoil of ['{"sessions":[{}]}', 'x']) { open = await enter(); writeFileSync(sheet, spoil, { mode: 0o600 }); restart(); assert.equal((await get('/v1/design/boards', open)).status, 401, 'a broken file brings nobody back'); }
      if (process.platform !== 'win32') { open = await enter(); chmodSync(sheet, 0o644); restart(); assert.equal((await get('/v1/design/boards', open)).status, 401, 'nor does one that others can read'); rmSync(sheet); }
      open = await enter(); assert.equal((await post('/door/leave', open, {})).status, 200); restart(); assert.equal((await get('/v1/design/boards', open)).status, 401, 'who left stays out');
      open = await enter();
      endAllSessions(dir, now); assert.equal((await get('/v1/design/boards', open)).status, 401, 'one press ends every session'); restart(); assert.equal((await get('/v1/design/boards', open)).status, 401, 'also after a restart');
      now += 1; open = await enter(); const device = readKept(dir).devices[0]!.short;
      assert.equal(endDevice(device, dir), true); restart(); assert.equal((await get('/v1/design/boards', open)).status, 401, 'a lost device is out at once, also after a restart');
      assert.equal(cookieOf(await post('/door/finger', cookieOf(await bring(ticketOf('C'))), { passkey: mine.open('x') })), '', 'and does not come back');
      if (process.platform !== 'win32') { chmodSync(join(dir, HQ_DOOR_FILE), 0o644); assert.equal((await relay('/')).status, 404, 'a file others can read keeps it shut'); chmodSync(join(dir, HQ_DOOR_FILE), 0o600); }
      shutDoor(dir, now); for (const path of ['/', '/door/state', '/v1/design/boards']) assert.equal((await get(path, open)).status, 404, `shut: ${path}`);

      // A crowd: refused, and the member server hears little of it.
      openDoor(HOST, 'ws://127.0.0.1:1/host', folder, dir); now += 60_000; const quiet = asked;
      for (let i = 0; i < limits.tries_a_minute * 2; i++) await bring(ticketOf('O'));
      assert.equal(asked - quiet, limits.tries_a_minute);
      ctx.recorder.event('nexus.hq-door', { opened: 'design', attacks: 'refused' });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
