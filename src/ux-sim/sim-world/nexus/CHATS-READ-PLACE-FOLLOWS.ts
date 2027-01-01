// A person reads a chat on the phone, stops, and opens it on the Mac. Real: the chat's store, the door that keeps the place, and the rule that says
// where a chat opens. Made up: the two devices, how far each one read, and every word. How a page moves its list is in apps/pwa (use-read-place).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { draftPath, type DraftAnswer } from '../../../maturity/draft-follows.js';
import { opensAt, parsePlace, saidMark, type OpensAt, type ReadPlace, type Said } from '../../../maturity/read-place.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { appendMessage, createSession, deleteSession, sessionRoot } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KEY = { headers: { authorization: 'Bearer scene' } }, DOOR = { bearerToken: 'scene' } as never;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHATS-READ-PLACE-FOLLOWS',
  title: 'A chat opens at the first message not seen on any device, else where the person stopped, else at its end; each chat has its own place',
  async run(ctx) {
    const before = getElanousConfigDirOverride(); setElanousConfigDir(ctx.universeRoot);
    try {
      const dispatch = async (request: Request): Promise<Response> => {
        const response = await routeRequest(request, { metaApi: DOOR } as never, {} as never, null, createDevProxyRuntimeRef());
        assert(response, `expected an HTTP response for ${request.method} ${new URL(request.url).pathname}; observed no route`);
        return response;
      };
      const chat = (title: string, count: number): string => { const { id } = createSession({ source: 'pwa', origin: 'pwa', title }); for (let n = 0; n < count; n += 1) say(id, `${title} ${n}`, n); return id; };
      const say = (id: string, content: string, n: number): void => { appendMessage(id, { role: n % 2 ? 'assistant' : 'user', content, ts: new Date().toISOString() }); };
      const open = async (id: string): Promise<{ said: Said[]; place: ReadPlace | null; at: OpensAt }> => {
        const answer = await (await dispatch(new Request(`http://hq/v1/sessions/store/${id}`, KEY))).json() as { messages: Array<{ role: string; content: string }>; place?: unknown };
        const said = answer.messages.map((m) => ({ role: m.role, text: m.content })), place = parsePlace(answer.place);
        return { said, place, at: opensAt(said, place) };
      };
      const put = (id: string, body: unknown) => dispatch(new Request(`http://hq${draftPath(id)}`, { ...KEY, method: 'PUT', body: JSON.stringify(body) }));
      const read = async (id: string, last: number, at: { n: number; into: number } | null): Promise<void> => {
        const { said } = await open(id);
        assert.equal((await put(id, { place: { last: saidMark(said, last), at: at && { ...saidMark(said, at.n), into: at.into } } })).status, 200);
      };

      // The phone sees the third message; two more arrive before the desktop opens.
      const short = chat('산책', 3);
      await read(short, 2, null);
      say(short, '새 물음', 3); say(short, '새 답', 4);
      assert.deepEqual((await open(short)).at, { kind: 'new', n: 3 }, 'expected the desktop to open at the first message after the third; observed another position');

      const trip = chat('여행', 20), dinner = chat('저녁', 6);
      assert.deepEqual((await open(trip)).at, { kind: 'end' }, 'never read: the end, as always');

      // Read further up on the phone: the Mac opens there, in the middle of the same message. The other chat is where it was.
      await read(trip, 19, { n: 7, into: 0.4 });
      assert.deepEqual((await open(trip)).at, { kind: 'at', n: 7, into: 0.4 }); assert.deepEqual((await open(dinner)).at, { kind: 'end' });
      // Read to the end: it opens at the end.
      await read(trip, 19, null); assert.deepEqual((await open(trip)).at, { kind: 'end' });

      // Two messages came since: it opens at the first of them, also when the person had stopped further up.
      say(trip, '새 물음', 20); say(trip, '새 답', 21);
      assert.deepEqual((await open(trip)).at, { kind: 'new', n: 20 });
      await read(trip, 19, { n: 3, into: 0 }); assert.deepEqual((await open(trip)).at, { kind: 'new', n: 20 });
      // Seen on one device is seen: a device that saw less does not make them new again.
      await read(trip, 21, null); await read(trip, 12, { n: 12, into: 0 });
      assert.deepEqual((await open(trip)).at, { kind: 'at', n: 12, into: 0 });

      // The numbers moved (the store folded older rows): the same words are found again. A chat that lost them opens inside its bounds.
      const { said, place } = await open(trip);
      assert.deepEqual(opensAt(said.slice(4), place), { kind: 'at', n: 8, into: 0 });
      assert.deepEqual(opensAt(said.slice(0, 5).map((row) => ({ ...row, text: `${row.text}!` })), place), { kind: 'at', n: 4, into: 0 });
      assert.deepEqual(opensAt([], place), { kind: 'end' });

      // It stands beside the draft; neither takes the other away. No word of the chat is in it.
      const file = readFileSync(join(sessionRoot(), 'continuity', `${trip}.json`), 'utf8'); assert(!file.includes('여행'));
      assert.equal((await (await put(trip, { text: '쓰던 글', rev: 0, device: 'iPhone' })).json() as DraftAnswer).kept, true);
      assert.deepEqual((await open(trip)).place, place); await read(trip, 21, null);
      assert.equal((await (await dispatch(new Request(`http://hq${draftPath(trip)}`, KEY))).json() as DraftAnswer).draft?.text, '쓰던 글');

      // No key, no such chat, or something else than a place: nothing is kept.
      assert.equal((await dispatch(new Request(`http://hq${draftPath(trip)}`, { method: 'PUT', body: '{"place":{}}' }))).status, 401);
      for (const wrong of [null, {}, { last: { n: -1, key: 'u1' }, at: null }, { last: { n: 1, key: '<b>' }, at: null }, { last: { n: 1, key: 'u1' }, at: { n: 1, key: 'u1', into: 7 } }]) assert.equal((await put(trip, { place: wrong })).status, 400);
      assert.equal((await (await put('never-begun', { place })).json() as DraftAnswer).here, false);
      deleteSession(trip); assert.equal((await (await put(trip, { place })).json() as DraftAnswer).here, false);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }
  },
}];
