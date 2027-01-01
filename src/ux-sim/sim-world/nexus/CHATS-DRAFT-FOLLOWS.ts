// A person writes on the phone, puts it away and sits down at the Mac. Real: the chat's store, the door that keeps the draft, and what each page does
// with its box. Made up: the two devices' own memories, the wire between them and the computer, and every word.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { DRAFT_MAX_CHARS, draftFollower, draftPath, type ChatDraft, type DeviceName, type DraftAnswer, type DraftNews, type SeenDraft } from '../../../maturity/draft-follows.js';
import { handleSessionsStoreContinuity, handleSessionsStoreGet, handleSessionsStoreList } from '../../../nexus/api/sessions-store.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { appendMessage, createSession, deleteSession, sessionRoot } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KEY = { headers: { authorization: 'Bearer scene' } }, DOOR = { bearerToken: 'scene' } as never;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHATS-DRAFT-FOLLOWS',
  title: 'Words begun on one device stand in the box of the next one, are never sent, never overwrite other words, and go with the chat',
  async run(ctx) {
    const before = getElanousConfigDirOverride(); setElanousConfigDir(ctx.universeRoot);
    try {
      const { id } = createSession({ source: 'pwa', origin: 'pwa', title: '부산 여행' });
      appendMessage(id, { role: 'user', content: '부산 가는 기차 알아봐 줘', ts: new Date().toISOString() });
      const other = createSession({ source: 'pwa', origin: 'pwa', title: '저녁' }).id; appendMessage(other, { role: 'user', content: '저녁', ts: new Date().toISOString() });

      // Use the shipped HTTP entry for the page's event, not the continuity handler directly.
      const dispatch = async (request: Request): Promise<Response> => {
        const response = await routeRequest(request, { metaApi: DOOR } as never, {} as never, null, createDevProxyRuntimeRef());
        assert(response, `expected an HTTP response for ${request.method} ${new URL(request.url).pathname}; observed no route`);
        return response;
      };

      /** One device with this chat open: a box, its own memory, and a wire that can be cut. */
      const device = (name: DeviceName, chat = id) => {
        const me = { box: '', news: null as DraftNews, wire: true, seen: null as SeenDraft | null, page: null as unknown as ReturnType<typeof draftFollower> };
        const open = () => draftFollower({
          device: name, box: { read: () => me.box, write: (text) => { me.box = text; } },
          seen: () => me.seen, remember: (seen) => { me.seen = seen; }, say: (news) => { me.news = news; },
          ask: async (init) => {
            if (!me.wire) throw new Error('no network');
            const answer = await dispatch(new Request(`http://hq${draftPath(chat)}`, { ...KEY, ...(init && { method: 'PUT', body: JSON.stringify(init.body) }) }));
            return answer.ok ? await answer.json() as DraftAnswer : null;
          },
        });
        me.page = open();
        return Object.assign(me, { reopen: () => { me.page = open(); }, line: (): DraftNews => me.news });
      };
      const phone = device('iPhone'), mac = device('Mac');
      const file = join(sessionRoot(), `${id}.jsonl`), said = readFileSync(file, 'utf8');

      // The desktop is put away before the phone opens. The page's leaving event uses the same shipped route.
      await mac.page.look(); mac.box = '내일 아침에'; await mac.page.put(true); mac.page.end();
      await phone.page.look();
      assert.equal(phone.box, '내일 아침에', 'expected the desktop sentence in the phone box');
      assert.equal(phone.line()?.kind, 'came', 'expected the phone to mark the restored draft');
      assert.equal(phone.line()?.draft.device, 'Mac', 'expected the desktop as the origin');
      assert.equal(readFileSync(file, 'utf8'), said, 'expected no new message after opening the phone');
      phone.page.clear(); await phone.page.put(); mac.reopen(); await mac.page.look();

      // Begun on the phone, there on the Mac, with whose words they are. Nothing was sent.
      await phone.page.look(); phone.box = '내일 아침 일곱 시쯤'; await phone.page.put();
      await mac.page.look();
      assert.equal(mac.box, '내일 아침 일곱 시쯤'); assert.equal(mac.line()?.kind, 'came'); assert.equal(mac.line()?.draft.device, 'iPhone');
      assert(Math.abs(Date.now() - mac.line()!.draft.at) < 60_000);
      assert.equal(readFileSync(file, 'utf8'), said, 'no message was written');

      // Gone on with on the Mac: the phone has the longer words when it is taken out again, without a word on the line that would ask something.
      mac.box += ', 창가 자리로'; await mac.page.put(); await phone.page.look();
      assert.equal(phone.box, '내일 아침 일곱 시쯤, 창가 자리로'); assert.equal(phone.line()?.kind, 'came');

      // Sent on the Mac: the phone's box is empty, not a second message waiting.
      mac.box = ''; await mac.page.put(); await phone.page.look();
      assert.equal(phone.box, ''); assert.equal(phone.line(), null);

      // Written on both, the phone without a network: neither is overwritten; the person chooses.
      phone.wire = false; phone.box = '폰에서 쓴 글'; await phone.page.put();
      mac.box = '맥에서 쓴 글'; await mac.page.put();
      phone.wire = true; await phone.page.look();
      assert.equal(phone.box, '폰에서 쓴 글'); assert.deepEqual([phone.line()?.kind, phone.line()?.draft.text], ['offered', '맥에서 쓴 글']);
      await phone.page.put(); phone.reopen(); await phone.page.look(); // the page was closed before the person said anything
      assert.equal(phone.line()?.kind, 'offered', 'asked again'); await mac.page.look(); assert.equal(mac.box, '맥에서 쓴 글', 'the other words stand until then');
      phone.page.take(); assert.equal(phone.box, '맥에서 쓴 글'); assert.equal(phone.line(), null);

      // The same once more, and this time one's own words stay: the other device gets them.
      phone.wire = false; phone.box = '폰 글이 맞아'; await phone.page.put(); mac.box = '맥 글'; await mac.page.put(); phone.wire = true;
      await phone.page.put(); assert.equal(phone.line()?.kind, 'offered', 'a late pause overwrites nothing either');
      phone.page.close(); for (let i = 0; i < 100 && phone.seen?.text !== '폰 글이 맞아'; i += 1) await new Promise((done) => setTimeout(done, 2));
      await mac.page.look(); assert.equal(mac.box, '폰 글이 맞아');

      // Two devices in the same moment: one of them is told that the other was faster.
      const body = (text: string) => handleSessionsStoreContinuity(new Request(`http://hq${draftPath(id)}`, { ...KEY, method: 'PUT', body: JSON.stringify({ text, rev: mac.seen!.rev, device: 'Mac' }) }), id, DOOR).then((answer) => answer.json() as Promise<DraftAnswer>);
      const both = await Promise.all([body('하나'), body('둘')]);
      assert.deepEqual(both.map((answer) => answer.kept).sort(), [false, true]);

      // Two pages of one device: the one with the empty box takes the words of the other and does not clear them.
      const first = device('Mac'), second = device('Mac'); await first.page.look(); await second.page.look();
      first.box = '창 하나에서 쓴 글'; await first.page.put(); second.seen = first.seen; await second.page.look();
      assert.equal(second.box, '창 하나에서 쓴 글');

      // Another chat has none of it. The list and the chat itself do not carry it, so no model reads it.
      const aside = device('iPad', other); await aside.page.look(); assert.equal(aside.box, '');
      const kept = (await (await handleSessionsStoreContinuity(new Request(`http://hq${draftPath(id)}`, KEY), id, DOOR)).json() as DraftAnswer).draft as ChatDraft;
      for (const answer of [handleSessionsStoreList(new Request('http://hq/v1/sessions/store', KEY), DOOR), handleSessionsStoreGet(new Request(`http://hq/v1/sessions/store/${id}`, KEY), id, DOOR)]) assert(!(await answer.text()).includes(kept.text));

      // Who has no key gets nothing; words that are too long, and a chat that is not here, write nothing.
      for (const method of ['GET', 'PUT']) assert.equal((await handleSessionsStoreContinuity(new Request(`http://hq${draftPath(id)}`, { method, ...(method === 'PUT' && { body: '{}' }) }), id, DOOR)).status, 401);
      const put = (chat: string, text: string) => handleSessionsStoreContinuity(new Request('http://hq/', { ...KEY, method: 'PUT', body: JSON.stringify({ text, rev: 0, device: null }) }), chat, DOOR);
      assert.equal((await put(id, 'ㄱ'.repeat(DRAFT_MAX_CHARS + 1))).status, 400);
      const shelf = join(sessionRoot(), 'continuity'), files = () => readdirSync(shelf).sort(), stood = files();
      for (const chat of ['never-begun', '../../outside', '..']) assert.deepEqual(await (await put(chat, '글')).json(), { here: false, kept: false, draft: null });
      assert.deepEqual(files(), stood); assert.equal(stood.length, 1);
      if (process.platform !== 'win32') assert.equal(statSync(join(shelf, stood[0]!)).mode & 0o077, 0, 'only this person reads the file');

      // The chat is deleted: so are the words.
      deleteSession(id); assert.deepEqual(files(), []); assert(!existsSync(file));
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }
  },
}];
