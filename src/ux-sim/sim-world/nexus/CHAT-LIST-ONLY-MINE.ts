// The real store, the real door of the list and the real clock turn of an Automation. Made up: every word in the conversations, and an AI that says one line.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAcpServer } from '../../../acp/server.js';
import { runScheduledTurn } from '../../../acp/scheduled-turn.js';
import type { AcpConnectionHandler } from '../../../acp/transport/types.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleSessionsStoreList, type SessionStoreCard } from '../../../nexus/api/sessions-store.js';
import { appendMessage, createSession, loadSession, sessionRoot, type CreateSessionOpts, type SerializedMessage } from '../../../session/index.js';
import { defaultSessionStore } from '../../../session/session-store.js';
import { saidWith } from '../../../share/shared-thing.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const photo = (said: string, name: string, id: string) => saidWith(said, [{ kind: 'picture', title: name, file: { id, name, type: 'image/jpeg', size: 1000 } }]);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-LIST-ONLY-MINE',
  title: 'The list of chats holds what is the person\'s under names they know; the computer\'s own work is kept apart and nothing stored changes',
  async run(ctx) {
    const before = getElanousConfigDirOverride(); setElanousConfigDir(ctx.universeRoot);
    const shutdown = new AbortController(); let connect!: AcpConnectionHandler;
    const say = (id: string, role: SerializedMessage['role'], content: string, more: Partial<SerializedMessage> = {}) => appendMessage(id, { role, content, ts: new Date().toISOString(), ...more });
    const chat = (opts: CreateSessionOpts, ...rows: readonly [SerializedMessage['role'], string][]) => { const { id } = createSession(opts); for (const [role, content] of rows) say(id, role, content); return id; };
    const list = async (query = ''): Promise<{ sessions: SessionStoreCard[]; system?: number }> => handleSessionsStoreList(new Request(`http://scene/v1/sessions/store${query}`, { headers: { authorization: 'Bearer scene' } }), { bearerToken: 'scene' } as never).json() as never;
    const server = runAcpServer({ shutdownSignal: shutdown.signal, transportFactory: async (on) => { connect = on; return { kind: 'in-process', address: 'scene', close: async () => {} }; },
      runTurn: async (turn) => { for (const [role, content] of [['user', '날씨를 알려 줘'], ['assistant', '맑습니다']] as const) defaultSessionStore.appendById(turn.sessionId, { role, content, ts: new Date().toISOString() }, { source: 'pwa', origin: 'pwa' }); await turn.push('맑습니다'); } });
    try {
      // The five rows a person saw on the phone, made up again.
      const retro = chat({ source: 'tui' }, ['user', '[retro] DIRECTOR — scheduled self-retro (every 120 minutes).'], ['assistant', 'done']);
      const putAway = chat({ source: 'tui', title: '[archive] [retro] OP — scheduled self-retro' }, ['user', 'x']);
      const telegram = chat({ source: 'telegram', title: 'tg:5550001', tgChatId: 5550001 }, ['user', '안녕']);
      const tool = chat({ title: '[tool_result] [tool_result]' }, ['user', photo('여기는 어디야', 'IMG_0001.JPG', 'p1')], ['user', '[tool_result]\n[tool_result]'], ['assistant', '바닷가입니다']);
      const { sessionId: automatic } = await runScheduledTurn(connect, { jobId: 'chat-rule-1', sessionId: null, text: '날씨를 알려 줘', quiet: true, maxMs: 60_000 });
      // What stood beside them.
      const picture = chat({ title: 'IMG_0002.JPG' }, ['user', photo('', 'IMG_0002.JPG', 'p2')]);
      const asked = chat({ title: 'IMG_0003.JPG' }, ['user', photo('', 'IMG_0003.JPG', 'p3')], ['user', '이 꽃 이름이 뭐야']);
      const seat = chat({ source: 'tui', begunBy: 'seat' }, ['user', '오늘 할 일 정리해 줘']), program = chat({ source: 'cli', begunBy: 'program' }, ['user', 'Check the folder']);
      const brief = chat({ source: 'cli' }, ['user', 'You are the verifier. Read the folder.']);
      const own = chat({ source: 'pwa', origin: 'pwa' }, ['user', 'You are the verifier. Read my essay, please.']); // the same words, said by a person in the app
      const work = chat({ source: 'cli', origin: 'harness' }, ['user', 'build it']), timed = chat({ source: 'cli', sourceKind: 'scheduled' }, ['user', 'count the disks']);
      const weekly = chat({ source: 'pwa', begunBy: 'automation', title: '[archive] of the week' }, ['user', '이번 주를 모아 줘']); // an answer of the person's own Automation, whatever its first word is
      const stored = readFileSync(join(sessionRoot(), 'index.json'), 'utf8');

      const mine = await list(), named = Object.fromEntries(mine.sessions.map((card) => [card.id, card.title]));
      assert.deepEqual(named, {
        [telegram]: 'Telegram chat', [tool]: '여기는 어디야', [automatic]: '날씨를 알려 줘', [picture]: 'IMG_0002.JPG', [asked]: '이 꽃 이름이 뭐야', [weekly]: '[archive] of the week', [own]: 'You are the verifier. Read my essay, please.',
      }, 'the page says «사진 · 19:18» for the name of a camera');
      assert.deepEqual(mine.sessions.filter((card) => card.automation).map((card) => card.id).sort(), [automatic, weekly].sort());
      assert.equal(mine.sessions.find((card) => card.id === tool)!.preview, '바닷가입니다');
      assert.equal(mine.system, 7);
      assert.deepEqual((await list('?system=only')).sessions.map((card) => card.id).sort(), [retro, putAway, seat, program, brief, work, timed].sort());
      assert.equal((await list('?system=all')).sessions.length, 14);
      for (const id of [retro, work, timed]) assert.deepEqual((await list(`?id=${id}`)).sessions.map((card) => [card.id, card.system]), [[id, true]], 'one of them still opens under its name');
      assert.equal(readFileSync(join(sessionRoot(), 'index.json'), 'utf8'), stored, 'nothing is written by reading'); assert.equal(loadSession(retro)!.messages.length, 2);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally {
      shutdown.abort(); await server.catch(() => {});
      if (before) setElanousConfigDir(before); else resetElanousConfigDir();
    }
  },
}];
