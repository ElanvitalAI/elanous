// A person reads a chat on the phone and opens Elanous on the Mac from the start. Real: the chats' store, the door that keeps the place, the door that
// names the last chat, and how long ago is still «the last». the page's own rule of what is a start and which
// address wins, and the address a notice carries. Made up: the devices, the hours and the words.
import assert from 'node:assert/strict';
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { opensWithList } from '../../../../apps/pwa/src/lib/chat-first-view.js';
import { isChatStart, lastChat } from '../../../../apps/pwa/src/lib/chat-start.js';
import { loadSessionId } from '../../../../apps/pwa/src/lib/daemon-session.js';
import { chatUrl } from '../../../notices/chat-notices.js';
import lastOpens from '../../../../graphs/policies/chat-last-opens.yaml';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { draftPath } from '../../../maturity/draft-follows.js';
import { saidMark } from '../../../maturity/read-place.js';
import { handleSessionsStoreContinuity, handleSessionsStoreList } from '../../../nexus/api/sessions-store.js';
import { appendMessage, createSession, deleteSession, sessionRoot } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KEY = { headers: { authorization: 'Bearer scene' } }, DOOR = { bearerToken: 'scene' } as never;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHATS-LAST-CHAT-OPENS',
  title: 'Opened from the start, Elanous shows the chat the person looked at last on any device, if that was a short while ago; else a new one',
  async run(ctx) {
    const before = getElanousConfigDirOverride(); setElanousConfigDir(ctx.universeRoot);
    try {
      const chat = (title: string, origin: 'pwa' | 'harness' = 'pwa'): string => { const { id } = createSession({ source: 'pwa', origin, title }); appendMessage(id, { role: 'user', content: title, ts: new Date().toISOString() }); return id; };
      const door = async (id: string, body: unknown): Promise<void> => { assert.equal((await handleSessionsStoreContinuity(new Request(`http://hq${draftPath(id)}`, { ...KEY, method: 'PUT', body: JSON.stringify(body) }), id, DOOR)).status, 200); };
      const ago = (id: string, ms: number): void => { const at = new Date(Date.now() - ms); utimesSync(join(sessionRoot(), 'continuity', `${id}.json`), at, at); };
      const look = async (id: string, title: string, ms: number): Promise<void> => { await door(id, { place: { last: saidMark([{ role: 'user', text: title }], 0), at: null } }); ago(id, ms); };
      const last = async (): Promise<unknown> => (await handleSessionsStoreList(new Request('http://hq/v1/sessions/store?last=1', KEY), DOOR).json() as { last: unknown }).last;
      const MINUTE = 60_000, recent = lastOpens.recent_ms;

      const trip = chat('여행'), dinner = chat('저녁');
      assert.equal(await last(), null, 'chats nobody looked at in the app: a new one');
      await look(trip, '여행', 30 * MINUTE); await look(dinner, '저녁', 50 * MINUTE);
      assert.equal(await last(), trip);
      // A newer message alone is no look. Looking at it is, also at the very same place as before.
      appendMessage(dinner, { role: 'assistant', content: '답', ts: new Date().toISOString() });
      assert.equal(await last(), trip); await look(dinner, '저녁', 0); assert.equal(await last(), dinner);
      // Which of two counts: the chat on a page the person could see, not the newer one on a page behind a locked screen, which leaves no place.
      chat('잠긴 화면에서'); assert.equal(await last(), dinner);
      // Words begun on another device count too.
      await door(trip, { text: '쓰던 글', rev: 0, device: 'iPhone' }); ago(dinner, MINUTE); assert.equal(await last(), trip);

      // The computer's own work is never the person's last chat, and a removed chat is not either.
      const work = chat('자동 작업', 'harness'); await look(work, '자동 작업', 0); assert.equal(await last(), trip);
      deleteSession(trip); assert.equal(await last(), dinner);

      // Too long ago: a new chat. Just inside: still that one.
      ago(work, recent * 2); ago(dinner, recent + MINUTE); assert.equal(await last(), null); ago(dinner, recent - MINUTE); assert.equal(await last(), dinner);
      assert.equal(handleSessionsStoreList(new Request('http://hq/v1/sessions/store?last=1'), DOOR).status, 401);
      // The phone asks through its real startup selector, not just the store directly.
      assert.equal(await lastChat(async (path) => handleSessionsStoreList(new Request(`http://hq${path}`, KEY), DOOR)), dinner, 'startup selector should name the latest chat returned by the connected computer');

      // The app was closed. A notice, a share or a link opens its own chat, though another one was the last and he left from the list.
      const memory = (): Pick<Storage, 'getItem' | 'setItem'> => { const kept = new Map([['elanous.chat.leftInList', '1'], ['elanous.daemon.sessionId', dinner]]); return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, value); } }; };
      const page = globalThis as { window?: unknown; localStorage?: unknown }, had = { window: page.window, localStorage: page.localStorage };
      const opened = (address: string): { starts: boolean; list: boolean; chat: string | null } => {
        const location = new URL(address, 'http://hq'), starts = isChatStart(location, { getItem: () => null, setItem: () => undefined });
        Object.assign(page, { localStorage: memory(), window: { location } });
        try { return { starts, list: opensWithList(location.search, memory(), starts), chat: loadSessionId() }; } finally { for (const key of ['window', 'localStorage'] as const) if (had[key] === undefined) delete page[key]; else page[key] = had[key]; }
      };
      const asked = chat('물어본 일');
      for (const address of [chatUrl(asked), `${chatUrl(asked)}&embed=desktop`]) assert.deepEqual(opened(address), { starts: false, list: false, chat: asked });
      assert.deepEqual(opened('/app/chat/?embed=desktop&list=1'), { starts: true, list: true, chat: dinner }, 'he left from the list: the list, over his last chat');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }
  },
}];
