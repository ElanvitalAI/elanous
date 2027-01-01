// The real command turn of `agent --json`, the real store and the real door of the list. Made up: the words, and an AI that says «ok».
import assert from 'node:assert/strict';
import { runChatTurnCli } from '../../../cli/agent-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleSessionsStoreList, type SessionStoreCard } from '../../../nexus/api/sessions-store.js';
import { appendMessage, createSession, listSessions, updateSessionMeta } from '../../../session/index.js';
import { ONE_CALL_ENV } from '../../../session/program-chats.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROGRAM-CHATS-END',
  title: 'A day of program calls leaves nothing in the store after their days; the person\'s chats and what somebody went on with stay',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), terminals = [process.stdin, process.stdout].map((stream) => [stream, stream.isTTY] as const); setElanousConfigDir(ctx.universeRoot);
    const say = (id: string, content: string, role: 'user' | 'assistant' = 'user') => appendMessage(id, { role, content, ts: new Date().toISOString() });
    const call = async (userText: string, once: boolean) => {
      if (once) process.env[ONE_CALL_ENV] = '1';
      await runChatTurnCli({ cfg: { llm: { provider: 'auto', model: '' }, chat: { toolDeny: [] } } as never, userText, explicitSessionId: undefined, reuseActive: false, forceNew: true, json: true,
        runTurn: (async ({ sessionId }: { sessionId: string }) => { say(sessionId, userText); say(sessionId, 'ok', 'assistant'); return { text: 'ok', provider: 'made-up', model: 'made-up', meta: { id: sessionId }, usedTokens: 0, droppedMessages: 0, memoryIds: [] }; }) as never });
    };
    const list = async () => await (await handleSessionsStoreList(new Request('http://scene/v1/sessions/store', { headers: { authorization: 'Bearer scene' } }), { bearerToken: 'scene' })).json() as { sessions: SessionStoreCard[]; system?: number };
    try {
      for (const [stream] of terminals) stream.isTTY = false;
      const own = createSession({ source: 'pwa', origin: 'pwa' }).id; say(own, '주말 저녁 메뉴');
      for (let i = 0; i < 5; i++) await call(`Look at folder ${i}`, true);
      assert.equal(listSessions().length, 1, 'a call whose answer is read once keeps nothing');
      for (let i = 0; i < 5; i++) await call(`Look at folder ${i}`, false);
      assert.equal((await list()).system, 5, 'the others stand apart for their days');
      const all = listSessions().filter((meta) => meta.id !== own), continued = all[0]!.id; say(continued, '그 폴더는 왜 비었어?');
      for (const meta of listSessions()) updateSessionMeta(meta.id, (m) => { m.updatedAt = new Date(Date.now() - 31 * 86_400_000).toISOString(); }, undefined, { bubble: true });
      await call('The first call of the next month', true);
      assert.deepEqual(listSessions().map((meta) => meta.id).sort(), [own, continued].sort());
      assert.deepEqual((await list()).sessions.map((card) => card.id), [own]);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { for (const [stream, was] of terminals) stream.isTTY = was; delete process.env[ONE_CALL_ENV]; if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }
  },
}];
